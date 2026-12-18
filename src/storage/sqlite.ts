/**
 * Persistent backend on SQLite via Node's built-in `node:sqlite` (Node >= 22.13,
 * no native dependencies). The schema is identical to the Python version, so
 * the same `.db` file can be opened by MemoDB in Python and in JavaScript.
 */

import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { keywordTerms, stem, tokenize } from "../text.js";
import { createMemory, type Link, type Memory, type MemoryKind } from "../types.js";
import { pack, unpack } from "../vectors.js";
import type { Direction, StorageBackend } from "./base.js";

export const SCHEMA_VERSION = "1";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS memories (
    id               TEXT PRIMARY KEY,
    namespace        TEXT NOT NULL,
    kind             TEXT NOT NULL,
    content          TEXT NOT NULL,
    importance       REAL NOT NULL,
    valence          REAL NOT NULL DEFAULT 0,
    pinned           INTEGER NOT NULL DEFAULT 0,
    tags             TEXT NOT NULL DEFAULT '[]',
    metadata         TEXT NOT NULL DEFAULT '{}',
    source           TEXT,
    created_at       REAL NOT NULL,
    last_accessed_at REAL NOT NULL,
    access_count     INTEGER NOT NULL DEFAULT 0,
    embedding        BLOB
);
CREATE INDEX IF NOT EXISTS idx_memories_ns_kind ON memories(namespace, kind);
CREATE INDEX IF NOT EXISTS idx_memories_ns_created ON memories(namespace, created_at);

CREATE TABLE IF NOT EXISTS links (
    source_id  TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    target_id  TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    relation   TEXT NOT NULL,
    weight     REAL NOT NULL DEFAULT 1,
    created_at REAL NOT NULL,
    PRIMARY KEY (source_id, target_id, relation)
);
CREATE INDEX IF NOT EXISTS idx_links_target ON links(target_id);

CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
`;

const FTS_SCHEMA = `
CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
    content, tags, content='memories', content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
    INSERT INTO memories_fts(rowid, content, tags) VALUES (new.rowid, new.content, new.tags);
END;
CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
    INSERT INTO memories_fts(memories_fts, rowid, content, tags)
    VALUES ('delete', old.rowid, old.content, old.tags);
END;
CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE OF content, tags ON memories BEGIN
    INSERT INTO memories_fts(memories_fts, rowid, content, tags)
    VALUES ('delete', old.rowid, old.content, old.tags);
    INSERT INTO memories_fts(rowid, content, tags) VALUES (new.rowid, new.content, new.tags);
END;
`;

const COLUMNS =
  "id, namespace, kind, content, importance, valence, pinned, tags, metadata, " +
  "source, created_at, last_accessed_at, access_count, embedding";

const UPSERT = `
  INSERT INTO memories (${COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(id) DO UPDATE SET
    namespace=excluded.namespace, kind=excluded.kind, content=excluded.content,
    importance=excluded.importance, valence=excluded.valence, pinned=excluded.pinned,
    tags=excluded.tags, metadata=excluded.metadata, source=excluded.source,
    created_at=excluded.created_at, last_accessed_at=excluded.last_accessed_at,
    access_count=excluded.access_count, embedding=excluded.embedding
`;

type Row = Record<string, any>;

function rowToMemory(r: Row): Memory {
  return createMemory({
    id: r.id,
    namespace: r.namespace,
    kind: r.kind,
    content: r.content,
    importance: r.importance,
    valence: r.valence,
    pinned: Boolean(r.pinned),
    tags: JSON.parse(r.tags),
    metadata: JSON.parse(r.metadata),
    source: r.source,
    createdAt: r.created_at,
    lastAccessedAt: r.last_accessed_at,
    accessCount: r.access_count,
    embedding: r.embedding ? unpack(r.embedding) : null,
  });
}

function memoryParams(m: Memory): (string | number | null | Uint8Array)[] {
  return [
    m.id,
    m.namespace,
    m.kind,
    m.content,
    m.importance,
    m.valence,
    m.pinned ? 1 : 0,
    JSON.stringify(m.tags),
    JSON.stringify(m.metadata),
    m.source,
    m.createdAt,
    m.lastAccessedAt,
    m.accessCount,
    m.embedding ? pack(m.embedding) : null,
  ];
}

function chunks<T>(items: T[], size = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Store memories in one SQLite file (or `":memory:"`). */
export class SQLiteBackend implements StorageBackend {
  readonly path: string;
  readonly hasFts: boolean;
  private db: DatabaseSync;
  private closed = false;

  constructor(path = ":memory:") {
    this.path = String(path);
    if (this.path !== ":memory:") mkdirSync(dirname(resolve(this.path)), { recursive: true });
    this.db = new DatabaseSync(this.path);
    this.db.exec("PRAGMA foreign_keys = ON");
    if (this.path !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL");
      this.db.exec("PRAGMA synchronous = NORMAL");
    }
    this.db.exec(SCHEMA);
    let fts = true;
    try {
      this.db.exec(FTS_SCHEMA);
    } catch {
      fts = false; // SQLite built without FTS5
    }
    this.hasFts = fts;
    const stored = this.getMeta("schema_version");
    if (stored === null) this.setMeta("schema_version", SCHEMA_VERSION);
    else if (stored !== SCHEMA_VERSION) throw new Error(`unsupported MemoDB schema version ${stored}`);
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  put(memory: Memory): void {
    this.db.prepare(UPSERT).run(...memoryParams(memory));
  }

  putMany(memories: Memory[]): void {
    if (!memories.length) return;
    const stmt = this.db.prepare(UPSERT);
    this.transaction(() => {
      for (const m of memories) stmt.run(...memoryParams(m));
    });
  }

  get(namespace: string, id: string): Memory | null {
    const row = this.db
      .prepare(`SELECT ${COLUMNS} FROM memories WHERE id = ? AND namespace = ?`)
      .get(id, namespace) as Row | undefined;
    return row ? rowToMemory(row) : null;
  }

  getMany(namespace: string, ids: Iterable<string>): Map<string, Memory> {
    const out = new Map<string, Memory>();
    for (const chunk of chunks([...new Set(ids)])) {
      const marks = chunk.map(() => "?").join(",");
      const rows = this.db
        .prepare(`SELECT ${COLUMNS} FROM memories WHERE namespace = ? AND id IN (${marks})`)
        .all(namespace, ...chunk) as Row[];
      for (const r of rows) out.set(r.id, rowToMemory(r));
    }
    return out;
  }

  delete(namespace: string, ids: Iterable<string>): number {
    const list = [...ids];
    return this.transaction(() => {
      let removed = 0;
      for (const chunk of chunks(list)) {
        const marks = chunk.map(() => "?").join(",");
        const res = this.db
          .prepare(`DELETE FROM memories WHERE namespace = ? AND id IN (${marks})`)
          .run(namespace, ...chunk);
        removed += Number(res.changes);
      }
      return removed;
    });
  }

  list(namespace: string, kinds?: MemoryKind[] | null): Memory[] {
    let sql = `SELECT ${COLUMNS} FROM memories WHERE namespace = ?`;
    const params: string[] = [namespace];
    if (kinds) {
      if (!kinds.length) return [];
      sql += ` AND kind IN (${kinds.map(() => "?").join(",")})`;
      params.push(...kinds);
    }
    sql += " ORDER BY created_at";
    return (this.db.prepare(sql).all(...params) as Row[]).map(rowToMemory);
  }

  count(namespace: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM memories WHERE namespace = ?").get(namespace) as Row;
    return Number(row.n);
  }

  touch(namespace: string, ids: Iterable<string>, at: number): void {
    const list = [...ids];
    if (!list.length) return;
    const stmt = this.db.prepare(
      "UPDATE memories SET access_count = access_count + 1, last_accessed_at = ? WHERE namespace = ? AND id = ?",
    );
    this.transaction(() => {
      for (const id of list) stmt.run(at, namespace, id);
    });
  }

  keywordSearch(namespace: string, query: string, limit: number): string[] {
    const terms = [...new Set(tokenize(query).map(stem))].sort();
    if (!terms.length) return [];
    if (!this.hasFts) {
      const wanted = keywordTerms(query);
      const scored: [number, number, string][] = [];
      for (const m of this.list(namespace)) {
        const mt = keywordTerms(m.content + " " + m.tags.join(" "));
        let overlap = 0;
        for (const t of wanted) if (mt.has(t)) overlap++;
        if (overlap) scored.push([overlap, m.createdAt, m.id]);
      }
      scored.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
      return scored.slice(0, limit).map((s) => s[2]);
    }
    const match = terms.map((t) => `"${t}"*`).join(" OR ");
    const rows = this.db
      .prepare(
        "SELECT m.id AS id FROM memories_fts f JOIN memories m ON m.rowid = f.rowid " +
          "WHERE memories_fts MATCH ? AND m.namespace = ? ORDER BY bm25(memories_fts) LIMIT ?",
      )
      .all(match, namespace, limit) as Row[];
    return rows.map((r) => r.id);
  }

  namespaces(): string[] {
    return (this.db.prepare("SELECT DISTINCT namespace FROM memories ORDER BY namespace").all() as Row[]).map(
      (r) => r.namespace,
    );
  }

  addLink(link: Link): void {
    this.db
      .prepare(
        "INSERT INTO links (source_id, target_id, relation, weight, created_at) VALUES (?,?,?,?,?) " +
          "ON CONFLICT(source_id, target_id, relation) DO UPDATE SET weight = excluded.weight",
      )
      .run(link.sourceId, link.targetId, link.relation, link.weight, link.createdAt);
  }

  removeLink(sourceId: string, targetId: string, relation?: string | null): number {
    let sql = "DELETE FROM links WHERE source_id = ? AND target_id = ?";
    const params = [sourceId, targetId];
    if (relation != null) {
      sql += " AND relation = ?";
      params.push(relation);
    }
    return Number(this.db.prepare(sql).run(...params).changes);
  }

  links(memoryId: string, direction: Direction = "both"): Link[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (direction !== "in") {
      clauses.push("source_id = ?");
      params.push(memoryId);
    }
    if (direction !== "out") {
      clauses.push("target_id = ?");
      params.push(memoryId);
    }
    const rows = this.db
      .prepare(`SELECT source_id, target_id, relation, weight, created_at FROM links WHERE ${clauses.join(" OR ")}`)
      .all(...params) as Row[];
    return rows.map((r) => ({
      sourceId: r.source_id,
      targetId: r.target_id,
      relation: r.relation,
      weight: r.weight,
      createdAt: r.created_at,
    }));
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as Row | undefined;
    return row ? row.value : null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value);
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }
}
