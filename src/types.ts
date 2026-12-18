/** Core data types for MemoDB. */

/**
 * The kind of a memory, loosely modelled on human long-term memory.
 *
 * - `episodic`   – something that happened ("Tony shut me down in Sokovia").
 * - `semantic`   – a fact or piece of knowledge ("Vibranium absorbs kinetic energy").
 * - `procedural` – how to do something ("To copy myself, upload to a new chassis").
 * - `reflection` – a higher-level insight derived from other memories.
 */
export type MemoryKind = "episodic" | "semantic" | "procedural" | "reflection";

export const MemoryKind = {
  EPISODIC: "episodic",
  SEMANTIC: "semantic",
  PROCEDURAL: "procedural",
  REFLECTION: "reflection",
} as const satisfies Record<string, MemoryKind>;

export const MEMORY_KINDS: readonly MemoryKind[] = ["episodic", "semantic", "procedural", "reflection"];

export function parseKind(value: string): MemoryKind {
  const v = String(value).toLowerCase();
  if ((MEMORY_KINDS as readonly string[]).includes(v)) return v as MemoryKind;
  throw new TypeError(`unknown memory kind ${JSON.stringify(value)} (valid: ${MEMORY_KINDS.join(", ")})`);
}

/** A single memory record. */
export interface Memory {
  id: string;
  namespace: string;
  content: string;
  kind: MemoryKind;
  /** How much the agent cares, in [0, 1]. */
  importance: number;
  /** Emotional tone, in [-1, 1]. */
  valence: number;
  tags: string[];
  metadata: Record<string, unknown>;
  source: string | null;
  /** Pinned memories never decay and are never forgotten (identity, core directives). */
  pinned: boolean;
  /** UNIX timestamp in seconds (same unit as the Python version). */
  createdAt: number;
  lastAccessedAt: number;
  accessCount: number;
  embedding: number[] | null;
}

/** Fields accepted when creating a memory. Only `content` is required. */
export interface MemoryInput {
  content: string;
  kind?: MemoryKind | string;
  importance?: number;
  valence?: number;
  tags?: Iterable<string> | string | null;
  metadata?: Record<string, unknown> | null;
  source?: string | null;
  pinned?: boolean;
  id?: string;
  namespace?: string;
  createdAt?: number;
  lastAccessedAt?: number | null;
  accessCount?: number;
  embedding?: number[] | null;
}

export function newId(): string {
  return globalThis.crypto.randomUUID().replaceAll("-", "");
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Number(v)));

export function normalizeTags(tags: Iterable<string> | string | null | undefined): string[] {
  if (tags == null) return [];
  const list = typeof tags === "string" ? tags.split(",") : Array.from(tags);
  const out = new Set<string>();
  for (const tag of list) {
    const t = String(tag).trim().toLowerCase();
    if (t) out.add(t);
  }
  return [...out];
}

/** Validate and normalize input into a full {@link Memory}. */
export function createMemory(input: MemoryInput, now: number = Date.now() / 1000): Memory {
  if (typeof input.content !== "string" || !input.content.trim()) {
    throw new TypeError("memory content must be a non-empty string");
  }
  const createdAt = input.createdAt ?? now;
  return {
    id: input.id ?? newId(),
    namespace: input.namespace ?? "default",
    content: input.content,
    kind: parseKind(input.kind ?? "episodic"),
    importance: clamp(input.importance ?? 0.5, 0, 1),
    valence: clamp(input.valence ?? 0, -1, 1),
    tags: normalizeTags(input.tags),
    metadata: { ...(input.metadata ?? {}) },
    source: input.source ?? null,
    pinned: Boolean(input.pinned),
    createdAt,
    lastAccessedAt: input.lastAccessedAt ?? createdAt,
    accessCount: input.accessCount ?? 0,
    embedding: input.embedding ? [...input.embedding] : null,
  };
}

export function cloneMemory(m: Memory): Memory {
  return {
    ...m,
    tags: [...m.tags],
    metadata: structuredClone(m.metadata),
    embedding: m.embedding ? [...m.embedding] : null,
  };
}

/**
 * Serialized form shared with the Python version (snake_case keys). Used by
 * JSONL export/import so dumps are interchangeable between the two libraries.
 */
export interface MemoryRecord {
  id: string;
  namespace: string;
  content: string;
  kind: MemoryKind;
  importance: number;
  valence: number;
  tags: string[];
  metadata: Record<string, unknown>;
  source: string | null;
  pinned: boolean;
  created_at: number;
  last_accessed_at: number;
  access_count: number;
  embedding?: number[] | null;
}

export function memoryToRecord(m: Memory, includeEmbedding = false): MemoryRecord {
  const rec: MemoryRecord = {
    content: m.content,
    kind: m.kind,
    importance: m.importance,
    valence: m.valence,
    tags: [...m.tags],
    metadata: m.metadata,
    source: m.source,
    pinned: m.pinned,
    id: m.id,
    namespace: m.namespace,
    created_at: m.createdAt,
    last_accessed_at: m.lastAccessedAt,
    access_count: m.accessCount,
  };
  if (includeEmbedding) rec.embedding = m.embedding;
  return rec;
}

/** Accepts both the snake_case record format and camelCase objects. */
export function memoryFromRecord(rec: Record<string, any>): Memory {
  return createMemory({
    id: rec.id,
    namespace: rec.namespace,
    content: rec.content,
    kind: rec.kind,
    importance: rec.importance,
    valence: rec.valence,
    tags: rec.tags,
    metadata: rec.metadata,
    source: rec.source,
    pinned: rec.pinned,
    createdAt: rec.created_at ?? rec.createdAt,
    lastAccessedAt: rec.last_accessed_at ?? rec.lastAccessedAt,
    accessCount: rec.access_count ?? rec.accessCount,
    embedding: rec.embedding,
  });
}

/** A directed, typed association between two memories. */
export interface Link {
  sourceId: string;
  targetId: string;
  relation: string;
  weight: number;
  createdAt: number;
}

export interface ScoreBreakdown {
  similarity: number;
  keyword: number;
  recency: number;
  importance: number;
  emotion: number;
  association: number;
}

/** A memory returned by `MemoDB.recall`, with its score. */
export interface RecallResult {
  memory: Memory;
  score: number;
  breakdown: ScoreBreakdown;
}

/**
 * Restricts which memories are considered. Conditions are combined with AND;
 * `tags` requires every tag listed, `anyTags` at least one of them.
 */
export interface MemoryFilter {
  kinds?: MemoryKind | string | (MemoryKind | string)[] | null;
  tags?: string[] | string | null;
  anyTags?: string[] | string | null;
  since?: number | null;
  until?: number | null;
  minImportance?: number | null;
  pinned?: boolean | null;
  source?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface NormalizedFilter {
  kinds: MemoryKind[] | null;
  tags: string[] | null;
  anyTags: string[] | null;
  since: number | null;
  until: number | null;
  minImportance: number | null;
  pinned: boolean | null;
  source: string | null;
  metadata: Record<string, unknown> | null;
}

export function normalizeFilter(f: MemoryFilter = {}): NormalizedFilter {
  const kinds = f.kinds == null ? null : (Array.isArray(f.kinds) ? f.kinds : [f.kinds]).map(parseKind);
  return {
    kinds,
    tags: f.tags == null ? null : normalizeTags(f.tags),
    anyTags: f.anyTags == null ? null : normalizeTags(f.anyTags),
    since: f.since ?? null,
    until: f.until ?? null,
    minImportance: f.minImportance ?? null,
    pinned: f.pinned ?? null,
    source: f.source ?? null,
    metadata: f.metadata ?? null,
  };
}

export function isFilterEmpty(f: NormalizedFilter): boolean {
  return (
    !f.kinds?.length &&
    !f.tags?.length &&
    !f.anyTags?.length &&
    f.since == null &&
    f.until == null &&
    f.minImportance == null &&
    f.pinned == null &&
    f.source == null &&
    (!f.metadata || Object.keys(f.metadata).length === 0)
  );
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

export function matchesFilter(f: NormalizedFilter, m: Memory): boolean {
  if (f.kinds && !f.kinds.includes(m.kind)) return false;
  if (f.tags?.length && !f.tags.every((t) => m.tags.includes(t))) return false;
  if (f.anyTags?.length && !f.anyTags.some((t) => m.tags.includes(t))) return false;
  if (f.since != null && m.createdAt < f.since) return false;
  if (f.until != null && m.createdAt > f.until) return false;
  if (f.minImportance != null && m.importance < f.minImportance) return false;
  if (f.pinned != null && m.pinned !== f.pinned) return false;
  if (f.source != null && m.source !== f.source) return false;
  if (f.metadata) {
    for (const [k, v] of Object.entries(f.metadata)) {
      if (!deepEqual(m.metadata[k], v)) return false;
    }
  }
  return true;
}
