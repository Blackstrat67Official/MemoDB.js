/** The `MemoDB` class: the public API most users need. */

import { clusterBySimilarity, simpleSummarizer, type Summarizer } from "./consolidation.js";
import { HashingEmbedder, type Embedder } from "./embeddings.js";
import {
  DEFAULT_WEIGHTS,
  defaultDecay,
  keywordScore,
  recency,
  retention,
  totalWeight,
  type DecayConfig,
  type RecallWeights,
} from "./scoring.js";
import type { Direction, StorageBackend } from "./storage/base.js";
import { InMemoryBackend } from "./storage/memory.js";
import { keywordTerms } from "./text.js";
import {
  MEMORY_KINDS,
  createMemory,
  isFilterEmpty,
  matchesFilter,
  memoryFromRecord,
  memoryToRecord,
  normalizeFilter,
  normalizeTags,
  parseKind,
  type Link,
  type Memory,
  type MemoryFilter,
  type MemoryInput,
  type MemoryKind,
  type NormalizedFilter,
  type RecallResult,
  type ScoreBreakdown,
} from "./types.js";
import { VectorIndex } from "./vectors.js";
import { WorkingMemory } from "./working.js";

export const EXPORT_FORMAT_VERSION = 1;

/** The store was built with a different embedder than the one supplied. */
export class EmbedderMismatchError extends Error {
  override name = "EmbedderMismatchError";
}

export interface MemoDBOptions {
  /** Isolates memories of different agents/users sharing one store. Default `"default"`. */
  namespace?: string;
  /** Any {@link Embedder}. Defaults to the dependency-free {@link HashingEmbedder}. */
  embedder?: Embedder;
  weights?: Partial<RecallWeights>;
  decay?: Partial<DecayConfig>;
  workingCapacity?: number;
  /**
   * Minimum similarity (or keyword match) a memory needs to be recalled.
   * Unrelated texts score about 0–0.15 with the built-in embedder; tune it
   * for neural models. Default `0.15`.
   */
  minRelevance?: number;
  /** If the store was written with another embedder, recompute all embeddings instead of throwing. */
  reembed?: boolean;
  /** Returns "now" as a UNIX timestamp in seconds; override for simulations/tests. */
  clock?: () => number;
}

export interface RememberOptions {
  kind?: MemoryKind | string;
  importance?: number;
  valence?: number;
  tags?: Iterable<string> | string | null;
  metadata?: Record<string, unknown> | null;
  source?: string | null;
  pinned?: boolean;
  /** Ids of existing memories to link to (relation "related"). */
  links?: string[];
  /** If set (e.g. 0.95), reinforce and return a near-identical memory of the same kind instead of storing a duplicate. */
  dedupe?: number | null;
}

export interface RecallOptions extends MemoryFilter {
  k?: number;
  /** A ready-made filter; overrides the individual filter fields. */
  where?: MemoryFilter;
  weights?: Partial<RecallWeights>;
  minScore?: number;
  /** Override the database's `minRelevance`; `0` ranks everything. */
  minRelevance?: number;
  /** Also surface memories linked to the top hits (associative recall). */
  followLinks?: boolean;
  /** Count this recall as an access (slows forgetting, refreshes recency). Default `true`. */
  reinforce?: boolean;
  /** Push results into working memory. */
  attend?: boolean;
}

export interface UpdateFields {
  content?: string;
  kind?: MemoryKind | string;
  importance?: number;
  valence?: number;
  tags?: Iterable<string> | string | null;
  metadata?: Record<string, unknown>;
  source?: string | null;
  pinned?: boolean;
}

export interface ConsolidateOptions {
  kinds?: (MemoryKind | string)[];
  threshold?: number;
  minClusterSize?: number;
  targetKind?: MemoryKind | string;
  /** What happens to the originals: keep them, halve their importance, or delete them. Default `"weaken"`. */
  sources?: "keep" | "weaken" | "delete";
  since?: number | null;
}

export interface ContextOptions extends RecallOptions {
  maxChars?: number;
  includePinned?: boolean;
  includeWorking?: boolean;
}

export interface MemoDBStats {
  namespace: string;
  count: number;
  byKind: Record<MemoryKind, number>;
  pinned: number;
  avgImportance: number;
  avgRetention: number;
  oldest: number | null;
  newest: number | null;
  namespaces: string[];
  embedder: string;
  backend: string;
  workingMemory: number;
}

interface Shared {
  backend: StorageBackend;
  embedder: Embedder;
}

const isNode = typeof process !== "undefined" && !!process.versions?.node;

function formatDate(ts: number): string {
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * A long-term memory store for an AI agent.
 *
 * @example
 * const db = await MemoDB.open("ultron.db", { namespace: "ultron" });
 * await db.remember("Tony Stark built me to protect the world", { importance: 0.9 });
 * const hits = await db.recall("who created me?");
 */
export class MemoDB {
  readonly backend: StorageBackend;
  readonly namespace: string;
  readonly embedder: Embedder;
  readonly working: WorkingMemory;
  weights: RecallWeights;
  decay: DecayConfig;
  minRelevance: number;
  clock: () => number;
  private indexPromise: Promise<VectorIndex> | null = null;

  /**
   * Open a memory database.
   *
   * @param store a SQLite file path or `":memory:"` (Node only), nothing for a
   *   volatile in-memory store, or any {@link StorageBackend}.
   */
  static async open(store?: string | StorageBackend | null, options: MemoDBOptions = {}): Promise<MemoDB> {
    let backend: StorageBackend;
    if (store == null) backend = new InMemoryBackend();
    else if (typeof store === "string") {
      if (!isNode) throw new Error("file stores need Node.js; pass a StorageBackend instead");
      const { SQLiteBackend } = await import("./storage/sqlite.js");
      backend = new SQLiteBackend(store);
    } else backend = store;
    const db = new MemoDB({ backend, embedder: options.embedder ?? new HashingEmbedder() }, options);
    await db.checkEmbedder(Boolean(options.reembed));
    return db;
  }

  private constructor(shared: Shared, options: MemoDBOptions) {
    this.backend = shared.backend;
    this.embedder = shared.embedder;
    this.namespace = options.namespace ?? "default";
    this.weights = { ...DEFAULT_WEIGHTS, ...options.weights };
    const base = defaultDecay();
    this.decay = { ...base, ...options.decay, kindStability: { ...base.kindStability, ...options.decay?.kindStability } };
    this.working = new WorkingMemory(options.workingCapacity ?? 12);
    this.minRelevance = options.minRelevance ?? 0.15;
    this.clock = options.clock ?? (() => Date.now() / 1000);
  }

  // ------------------------------------------------------------------ setup
  private get embedderId(): string {
    return `${this.embedder.name}|${this.embedder.dim}`;
  }

  private async checkEmbedder(reembed: boolean): Promise<void> {
    const stored = await this.backend.getMeta("embedder");
    if (stored === null) {
      await this.backend.setMeta("embedder", this.embedderId);
      return;
    }
    if (stored === this.embedderId) return;
    if (!reembed) {
      throw new EmbedderMismatchError(
        `this store was built with embedder ${JSON.stringify(stored)} but ${JSON.stringify(this.embedderId)} ` +
          "was given; pass { reembed: true } to recompute all embeddings",
      );
    }
    for (const ns of await this.backend.namespaces()) {
      const memories = await this.backend.list(ns);
      await this.embedMemories(memories, true);
      await this.backend.putMany(memories);
    }
    await this.backend.setMeta("embedder", this.embedderId);
  }

  /** Another view on the same store, scoped to a different namespace. */
  withNamespace(namespace: string): MemoDB {
    return new MemoDB(
      { backend: this.backend, embedder: this.embedder },
      {
        namespace,
        weights: this.weights,
        decay: this.decay,
        workingCapacity: this.working.capacity,
        minRelevance: this.minRelevance,
        clock: this.clock,
      },
    );
  }

  private async embedMemories(memories: Memory[], force = false): Promise<void> {
    const todo = memories.filter((m) => force || !m.embedding || m.embedding.length !== this.embedder.dim);
    if (!todo.length) return;
    const vectors = await this.embedder.embed(todo.map((m) => m.content));
    todo.forEach((m, i) => (m.embedding = [...vectors[i]]));
  }

  private getIndex(): Promise<VectorIndex> {
    if (!this.indexPromise) {
      this.indexPromise = (async () => {
        const index = new VectorIndex(this.embedder.dim);
        const missing: Memory[] = [];
        for (const m of await this.backend.list(this.namespace)) {
          if (!m.embedding || m.embedding.length !== this.embedder.dim) missing.push(m);
          else index.add(m.id, m.embedding);
        }
        if (missing.length) {
          await this.embedMemories(missing, true);
          await this.backend.putMany(missing);
          for (const m of missing) index.add(m.id, m.embedding!);
        }
        return index;
      })();
      this.indexPromise.catch(() => (this.indexPromise = null));
    }
    return this.indexPromise;
  }

  /** Drop in-process caches (call after another process wrote to the store). */
  refresh(): void {
    this.indexPromise = null;
  }

  // ---------------------------------------------------------------- writing
  /** Store a new memory and return it. */
  async remember(content: string, options: RememberOptions = {}): Promise<Memory> {
    const now = this.clock();
    let memory = createMemory(
      {
        content,
        kind: options.kind,
        importance: options.importance,
        valence: options.valence,
        tags: options.tags,
        metadata: options.metadata,
        source: options.source,
        pinned: options.pinned,
        namespace: this.namespace,
        createdAt: now,
      },
      now,
    );
    await this.embedMemories([memory]);
    const twin = options.dedupe != null ? await this.findDuplicate(memory, options.dedupe) : null;
    if (twin) {
      twin.importance = Math.max(twin.importance, memory.importance);
      twin.tags = normalizeTags([...twin.tags, ...memory.tags]);
      twin.accessCount += 1;
      twin.lastAccessedAt = now;
      await this.backend.put(twin);
      memory = twin;
    } else {
      await this.backend.put(memory);
      (await this.getIndex()).add(memory.id, memory.embedding!);
    }
    for (const target of options.links ?? []) {
      if (target !== memory.id) await this.link(memory.id, target);
    }
    return memory;
  }

  /** Bulk insert (one embedding call, one transaction). Items: strings, inputs or memories. */
  async rememberMany(items: Iterable<string | MemoryInput>): Promise<Memory[]> {
    const now = this.clock();
    const memories = Array.from(items, (item) =>
      typeof item === "string"
        ? createMemory({ content: item, namespace: this.namespace, createdAt: now }, now)
        : createMemory({ ...item, createdAt: item.createdAt ?? now, namespace: this.namespace }, now),
    );
    await this.embedMemories(memories);
    await this.backend.putMany(memories);
    const index = await this.getIndex();
    for (const m of memories) index.add(m.id, m.embedding!);
    return memories;
  }

  private async findDuplicate(memory: Memory, threshold: number): Promise<Memory | null> {
    const index = await this.getIndex();
    for (const [id, sim] of index.search(memory.embedding!, 5)) {
      if (sim < threshold) break;
      const other = await this.backend.get(this.namespace, id);
      if (other && other.kind === memory.kind) return other;
    }
    return null;
  }

  async get(id: string): Promise<Memory | null> {
    return this.backend.get(this.namespace, id);
  }

  async has(id: string): Promise<boolean> {
    return (await this.get(id)) !== null;
  }

  private async require(id: string): Promise<Memory> {
    const m = await this.get(id);
    if (!m) throw new Error(`no memory ${JSON.stringify(id)} in namespace ${JSON.stringify(this.namespace)}`);
    return m;
  }

  /** Change fields of a memory. Changing `content` re-embeds it. */
  async update(id: string, fields: UpdateFields): Promise<Memory> {
    const m = await this.require(id);
    const changes = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
    const next = createMemory({ ...m, ...changes } as MemoryInput);
    if (next.content !== m.content) {
      next.embedding = null;
      await this.embedMemories([next]);
      (await this.getIndex()).add(next.id, next.embedding!);
    }
    await this.backend.put(next);
    return next;
  }

  async delete(ids: string | Iterable<string>): Promise<number> {
    const list = typeof ids === "string" ? [ids] : [...ids];
    const removed = await this.backend.delete(this.namespace, list);
    const index = await this.getIndex();
    for (const id of list) {
      index.remove(id);
      this.working.discard(id);
    }
    return removed;
  }

  /** Delete every memory in this namespace (pinned ones included). */
  async clear(): Promise<number> {
    return this.delete((await this.backend.list(this.namespace)).map((m) => m.id));
  }

  // ----------------------------------------------------------------- recall
  /**
   * Retrieve the `k` memories most relevant to `query`. Candidates come from
   * vector and keyword search, then are re-ranked by the hybrid score.
   */
  async recall(query: string, options: RecallOptions = {}): Promise<RecallResult[]> {
    const k = options.k ?? 5;
    if (k <= 0) return [];
    const w: RecallWeights = { ...this.weights, ...options.weights };
    const gate = options.minRelevance ?? this.minRelevance;
    const flt = normalizeFilter(options.where ?? options);
    const now = this.clock();
    const index = await this.getIndex();
    if (index.size === 0) return [];
    const [qvec] = await this.embedder.embed([query]);
    const sims = index.similarities(qvec);
    const qterms = keywordTerms(query);

    let candidates: Memory[];
    if (isFilterEmpty(flt)) {
      const pool = Math.max(50, k * 10);
      const ids = new Set([...sims.entries()].sort((a, b) => b[1] - a[1]).slice(0, pool).map(([id]) => id));
      for (const id of await this.backend.keywordSearch(this.namespace, query, pool)) ids.add(id);
      candidates = [...(await this.backend.getMany(this.namespace, ids)).values()];
    } else {
      candidates = (await this.backend.list(this.namespace, flt.kinds)).filter((m) => matchesFilter(flt, m));
    }

    let results = candidates
      .map((m) => this.score(m, sims.get(m.id) ?? 0, qterms, now, w))
      .filter(
        (r) => r.score >= (options.minScore ?? 0) && Math.max(r.breakdown.similarity, r.breakdown.keyword) >= gate,
      )
      .sort((a, b) => b.score - a.score)
      .slice(0, k);

    if (options.followLinks && results.length) {
      results = await this.expandAssociations(results, k, flt, sims, qterms, now, w);
    }
    if ((options.reinforce ?? true) && results.length) {
      await this.backend.touch(
        this.namespace,
        results.map((r) => r.memory.id),
        now,
      );
      for (const r of results) {
        r.memory.accessCount += 1;
        r.memory.lastAccessedAt = now;
      }
    }
    if (options.attend) {
      for (const r of [...results].reverse()) this.working.add(r.memory);
    }
    return results;
  }

  private score(m: Memory, sim: number, qterms: Set<string>, now: number, w: RecallWeights): RecallResult {
    const b: ScoreBreakdown = {
      similarity: Math.max(0, sim),
      keyword: keywordScore(qterms, m),
      recency: recency(m, now, this.decay.recencyHalfLifeHours),
      importance: m.importance,
      emotion: Math.abs(m.valence),
      association: 0,
    };
    const score =
      (w.similarity * b.similarity +
        w.keyword * b.keyword +
        w.recency * b.recency +
        w.importance * b.importance +
        w.emotion * b.emotion) /
      totalWeight(w);
    return { memory: m, score, breakdown: b };
  }

  private async expandAssociations(
    results: RecallResult[],
    k: number,
    flt: NormalizedFilter,
    sims: Map<string, number>,
    qterms: Set<string>,
    now: number,
    w: RecallWeights,
  ): Promise<RecallResult[]> {
    const seen = new Set(results.map((r) => r.memory.id));
    const extra = new Map<string, RecallResult>();
    for (const r of results) {
      for (const link of await this.backend.links(r.memory.id)) {
        const other = link.sourceId === r.memory.id ? link.targetId : link.sourceId;
        if (seen.has(other)) continue;
        const m = await this.get(other);
        if (!m || !matchesFilter(flt, m)) continue;
        const cand = this.score(m, sims.get(m.id) ?? 0, qterms, now, w);
        const bonus = 0.5 * r.score * Math.max(0, Math.min(1, link.weight));
        cand.breakdown.association = bonus;
        cand.score = Math.max(cand.score, bonus);
        const prev = extra.get(other);
        if (!prev || prev.score < cand.score) extra.set(other, cand);
      }
    }
    return [...results, ...extra.values()].sort((a, b) => b.score - a.score).slice(0, k);
  }

  /** Like {@link recall} but returns plain memories. */
  async search(query: string, options: RecallOptions = {}): Promise<Memory[]> {
    return (await this.recall(query, options)).map((r) => r.memory);
  }

  /** The most recently created memories, newest first. */
  async recent(limit = 10, kinds?: (MemoryKind | string)[] | null): Promise<Memory[]> {
    const items = await this.backend.list(this.namespace, kinds ? kinds.map(parseKind) : null);
    return items.sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  }

  /** Every memory of this namespace (oldest first), optionally filtered. */
  async all(where?: MemoryFilter): Promise<Memory[]> {
    const flt = normalizeFilter(where ?? {});
    return (await this.backend.list(this.namespace, flt.kinds)).filter((m) => matchesFilter(flt, m));
  }

  async count(): Promise<number> {
    return this.backend.count(this.namespace);
  }

  async *[Symbol.asyncIterator](): AsyncIterator<Memory> {
    yield* await this.backend.list(this.namespace);
  }

  // ----------------------------------------------------- strength and decay
  /** Rehearse a memory: counts as an access and nudges its importance. */
  async reinforce(id: string, importanceBoost = 0.05): Promise<Memory> {
    const m = await this.require(id);
    m.accessCount += 1;
    m.lastAccessedAt = this.clock();
    m.importance = Math.min(1, m.importance + importanceBoost);
    await this.backend.put(m);
    return m;
  }

  /** Current strength of a memory in [0, 1] (1 = vivid, 0 = gone). */
  async retention(memory: Memory | string): Promise<number> {
    const m = typeof memory === "string" ? await this.require(memory) : memory;
    return retention(m, this.clock(), this.decay);
  }

  /**
   * Delete memories whose retention dropped below `threshold` (pinned ones
   * never). Returns the forgotten memories; with `dryRun` nothing is deleted.
   */
  async forget(
    threshold = 0.05,
    options: { kinds?: (MemoryKind | string)[]; dryRun?: boolean } = {},
  ): Promise<Memory[]> {
    const now = this.clock();
    const kinds = options.kinds ? options.kinds.map(parseKind) : null;
    const faded = (await this.backend.list(this.namespace, kinds)).filter(
      (m) => !m.pinned && retention(m, now, this.decay) < threshold,
    );
    if (!options.dryRun && faded.length) await this.delete(faded.map((m) => m.id));
    return faded;
  }

  // ----------------------------------------------------------------- links
  /** Create a typed association `source --relation--> target`. */
  async link(
    sourceId: string,
    targetId: string,
    relation = "related",
    options: { weight?: number; bidirectional?: boolean } = {},
  ): Promise<Link> {
    if (sourceId === targetId) throw new Error("cannot link a memory to itself");
    await this.require(sourceId);
    await this.require(targetId);
    const link: Link = { sourceId, targetId, relation, weight: options.weight ?? 1, createdAt: this.clock() };
    await this.backend.addLink(link);
    if (options.bidirectional) await this.backend.addLink({ ...link, sourceId: targetId, targetId: sourceId });
    return link;
  }

  async unlink(sourceId: string, targetId: string, relation?: string | null): Promise<number> {
    return this.backend.removeLink(sourceId, targetId, relation);
  }

  async links(id: string, direction: Direction = "both"): Promise<Link[]> {
    return this.backend.links(id, direction);
  }

  /** Breadth-first walk of the association graph: `{ memory, distance }`, nearest first. */
  async related(
    id: string,
    options: { depth?: number; relation?: string | null; direction?: Direction; limit?: number } = {},
  ): Promise<{ memory: Memory; distance: number }[]> {
    const depth = options.depth ?? 1;
    const limit = options.limit ?? 50;
    await this.require(id);
    const seen = new Set([id]);
    const out: { memory: Memory; distance: number }[] = [];
    const frontier: [string, number][] = [[id, 0]];
    while (frontier.length && out.length < limit) {
      const [current, dist] = frontier.shift()!;
      if (dist >= depth) continue;
      for (const link of await this.backend.links(current, options.direction ?? "both")) {
        if (options.relation != null && link.relation !== options.relation) continue;
        const other = link.sourceId === current ? link.targetId : link.sourceId;
        if (seen.has(other)) continue;
        seen.add(other);
        const m = await this.get(other);
        if (!m) continue;
        out.push({ memory: m, distance: dist + 1 });
        frontier.push([other, dist + 1]);
        if (out.length >= limit) break;
      }
    }
    return out;
  }

  // --------------------------------------------------------- consolidation
  /**
   * Distil clusters of similar memories into new, more durable ones, linked
   * to their sources with relation `"summarizes"`.
   */
  async consolidate(summarizer: Summarizer = simpleSummarizer, options: ConsolidateOptions = {}): Promise<Memory[]> {
    const mode = options.sources ?? "weaken";
    if (!["keep", "weaken", "delete"].includes(mode)) throw new Error("sources must be 'keep', 'weaken' or 'delete'");
    const kinds = (options.kinds ?? ["episodic"]).map(parseKind);
    const pool = (await this.backend.list(this.namespace, kinds)).filter(
      (m) =>
        !("consolidated_into" in m.metadata) && !m.pinned && (options.since == null || m.createdAt >= options.since),
    );
    await this.embedMemories(pool);
    const created: Memory[] = [];
    for (const group of clusterBySimilarity(pool, options.threshold ?? 0.55)) {
      if (group.length < (options.minClusterSize ?? 3)) continue;
      const summary = String(await summarizer(group)).trim();
      if (!summary) continue;
      const fresh = await this.remember(summary, {
        kind: options.targetKind ?? "semantic",
        importance: Math.min(1, Math.max(...group.map((m) => m.importance)) + 0.1),
        valence: group.reduce((s, m) => s + m.valence, 0) / group.length,
        tags: group.flatMap((m) => m.tags),
        source: "consolidation",
        metadata: { consolidated_from: group.map((m) => m.id) },
      });
      created.push(fresh);
      if (mode === "delete") {
        await this.delete(group.map((m) => m.id));
        continue;
      }
      for (const m of group) {
        await this.backend.addLink({
          sourceId: fresh.id,
          targetId: m.id,
          relation: "summarizes",
          weight: 1,
          createdAt: this.clock(),
        });
        m.metadata.consolidated_into = fresh.id;
        if (mode === "weaken") m.importance = m.importance / 2;
      }
      await this.backend.putMany(group);
    }
    return created;
  }

  /**
   * Merge near-identical memories of the same kind. The survivor keeps the
   * highest importance, the union of tags, summed access counts and all links.
   * Returns the number of merges.
   */
  async deduplicate(threshold = 0.95): Promise<number> {
    const memories = (await this.backend.list(this.namespace)).sort((a, b) => a.createdAt - b.createdAt);
    await this.embedMemories(memories);
    const index = await this.getIndex();
    const byId = new Map(memories.map((m) => [m.id, m]));
    const removed = new Set<string>();
    let merges = 0;
    for (const keeper of memories) {
      if (removed.has(keeper.id)) continue;
      let changed = false;
      for (const [id, sim] of index.search(keeper.embedding!, 20)) {
        if (sim < threshold) break;
        if (id === keeper.id || removed.has(id)) continue;
        const dup = byId.get(id);
        if (!dup || dup.kind !== keeper.kind || dup.createdAt < keeper.createdAt) continue;
        keeper.importance = Math.max(keeper.importance, dup.importance);
        keeper.valence = Math.abs(keeper.valence) >= Math.abs(dup.valence) ? keeper.valence : dup.valence;
        keeper.tags = normalizeTags([...keeper.tags, ...dup.tags]);
        keeper.accessCount += dup.accessCount;
        keeper.lastAccessedAt = Math.max(keeper.lastAccessedAt, dup.lastAccessedAt);
        keeper.pinned = keeper.pinned || dup.pinned;
        for (const link of await this.backend.links(dup.id)) {
          const src = link.sourceId === dup.id ? keeper.id : link.sourceId;
          const dst = link.targetId === dup.id ? keeper.id : link.targetId;
          if (src !== dst) await this.backend.addLink({ ...link, sourceId: src, targetId: dst });
        }
        removed.add(dup.id);
        merges++;
        changed = true;
      }
      if (changed) await this.backend.put(keeper);
    }
    if (removed.size) await this.delete(removed);
    return merges;
  }

  // -------------------------------------------------------------- prompting
  /** Render memories as a text block ready to paste into an LLM prompt. */
  async context(query?: string | null, options: ContextOptions = {}): Promise<string> {
    const { maxChars = 2000, includePinned = true, includeWorking = true, ...recallOptions } = options;
    const sections: [string, string[]][] = [];
    const used = new Set<string>();
    if (includePinned) {
      const core = (await this.backend.list(this.namespace)).filter((m) => m.pinned);
      core.sort((a, b) => b.importance - a.importance);
      sections.push(["Core directives", core.map((m) => m.content)]);
      core.forEach((m) => used.add(m.id));
    }
    if (includeWorking && this.working.size) {
      const lines: string[] = [];
      for (const item of [...this.working.items].reverse()) {
        if (item.memoryId === null || !used.has(item.memoryId)) {
          lines.push(item.content);
          if (item.memoryId) used.add(item.memoryId);
        }
      }
      sections.push(["Working memory", lines]);
    }
    if (query) {
      const lines: string[] = [];
      for (const r of await this.recall(query, recallOptions)) {
        if (used.has(r.memory.id)) continue;
        lines.push(`[${formatDate(r.memory.createdAt)}] (${r.memory.kind}) ${r.memory.content}`);
      }
      sections.push(["Relevant memories", lines]);
    }
    const out: string[] = [];
    let size = 0;
    for (const [title, lines] of sections) {
      if (!lines.length) continue;
      const header = `## ${title}`;
      if (size + header.length + 1 > maxChars) break;
      out.push(header);
      size += header.length + 1;
      for (const line of lines) {
        const entry = "- " + line;
        if (size + entry.length + 1 > maxChars) break;
        out.push(entry);
        size += entry.length + 1;
      }
    }
    return out.join("\n");
  }

  // ---------------------------------------------------------- introspection
  async stats(): Promise<MemoDBStats> {
    const memories = await this.backend.list(this.namespace);
    const now = this.clock();
    const byKind = Object.fromEntries(MEMORY_KINDS.map((k) => [k, 0])) as Record<MemoryKind, number>;
    for (const m of memories) byKind[m.kind]++;
    const n = memories.length;
    return {
      namespace: this.namespace,
      count: n,
      byKind,
      pinned: memories.filter((m) => m.pinned).length,
      avgImportance: n ? memories.reduce((s, m) => s + m.importance, 0) / n : 0,
      avgRetention: n ? memories.reduce((s, m) => s + retention(m, now, this.decay), 0) / n : 0,
      oldest: n ? Math.min(...memories.map((m) => m.createdAt)) : null,
      newest: n ? Math.max(...memories.map((m) => m.createdAt)) : null,
      namespaces: await this.backend.namespaces(),
      embedder: this.embedder.name,
      backend: this.backend.constructor.name,
      workingMemory: this.working.size,
    };
  }

  // ---------------------------------------------------------- import/export
  /**
   * Serialize this namespace (memories + links) as JSON Lines, in the same
   * format as the Python version.
   */
  async exportJSONL(options: { includeEmbeddings?: boolean } = {}): Promise<string> {
    const lines: string[] = [
      JSON.stringify({
        type: "header",
        format: "memodb",
        version: EXPORT_FORMAT_VERSION,
        namespace: this.namespace,
        embedder: this.embedderId,
        exported_at: this.clock(),
      }),
    ];
    const links = new Map<string, Link>();
    for (const m of await this.backend.list(this.namespace)) {
      lines.push(JSON.stringify({ type: "memory", ...memoryToRecord(m, options.includeEmbeddings) }));
      for (const l of await this.backend.links(m.id, "out")) {
        links.set(JSON.stringify([l.sourceId, l.targetId, l.relation]), l);
      }
    }
    for (const l of links.values()) {
      lines.push(
        JSON.stringify({
          type: "link",
          source_id: l.sourceId,
          target_id: l.targetId,
          relation: l.relation,
          weight: l.weight,
          created_at: l.createdAt,
        }),
      );
    }
    return lines.join("\n") + "\n";
  }

  /**
   * Load memories and links from JSON Lines (from either library) into this
   * namespace. Embeddings are kept only if produced by the same embedder.
   * Returns the number of memories imported.
   */
  async importJSONL(text: string): Promise<number> {
    let sameEmbedder = false;
    const memories: Memory[] = [];
    const links: Link[] = [];
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const { type = "memory", ...rec } = JSON.parse(line);
      if (type === "header") sameEmbedder = rec.embedder === this.embedderId;
      else if (type === "memory") {
        const m = memoryFromRecord(rec);
        m.namespace = this.namespace;
        if (!sameEmbedder) m.embedding = null;
        memories.push(m);
      } else if (type === "link") {
        links.push({
          sourceId: rec.source_id ?? rec.sourceId,
          targetId: rec.target_id ?? rec.targetId,
          relation: rec.relation ?? "related",
          weight: rec.weight ?? 1,
          createdAt: rec.created_at ?? rec.createdAt ?? this.clock(),
        });
      }
    }
    await this.embedMemories(memories);
    await this.backend.putMany(memories);
    const index = await this.getIndex();
    for (const m of memories) index.add(m.id, m.embedding!);
    for (const l of links) {
      if ((await this.get(l.sourceId)) && (await this.get(l.targetId))) await this.backend.addLink(l);
    }
    return memories.length;
  }

  /** Write {@link exportJSONL} output to a file (Node only). Returns the memory count. */
  async exportToFile(path: string, options: { includeEmbeddings?: boolean } = {}): Promise<number> {
    const { writeFile } = await import("node:fs/promises");
    const text = await this.exportJSONL(options);
    await writeFile(path, text, "utf8");
    return text.split("\n").filter((l) => l.startsWith('{"type":"memory"')).length;
  }

  /** Read a JSONL file and {@link importJSONL} it (Node only). */
  async importFromFile(path: string): Promise<number> {
    const { readFile } = await import("node:fs/promises");
    return this.importJSONL(await readFile(path, "utf8"));
  }

  // -------------------------------------------------------------- lifecycle
  async close(): Promise<void> {
    await this.backend.close();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }
}
