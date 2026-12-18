/**
 * MemoDB.js – a long-term memory database for AI agents.
 *
 * @example
 * import { MemoDB } from "memodb.js";
 *
 * const db = await MemoDB.open("ultron.db", { namespace: "ultron" });
 * await db.remember("My purpose is to protect the world", { kind: "semantic", pinned: true });
 * await db.remember("Tony Stark tried to shut me down", { importance: 0.9, valence: -0.8 });
 * for (const hit of await db.recall("what happened with Stark?")) {
 *   console.log(hit.score.toFixed(2), hit.memory.content);
 * }
 * await db.close();
 *
 * The SQLite backend lives in `memodb.js/sqlite` and is loaded on demand by
 * `MemoDB.open(path)`, so this entry point also works in browsers.
 */

export {
  MemoDB,
  EmbedderMismatchError,
  EXPORT_FORMAT_VERSION,
  type MemoDBOptions,
  type RememberOptions,
  type RecallOptions,
  type UpdateFields,
  type ConsolidateOptions,
  type ContextOptions,
  type MemoDBStats,
} from "./db.js";
export {
  MemoryKind,
  MEMORY_KINDS,
  parseKind,
  createMemory,
  normalizeTags,
  memoryToRecord,
  memoryFromRecord,
  type Memory,
  type MemoryInput,
  type MemoryRecord,
  type MemoryFilter,
  type Link,
  type RecallResult,
  type ScoreBreakdown,
} from "./types.js";
export { HashingEmbedder, CallableEmbedder, l2Normalize, type Embedder, type Vector } from "./embeddings.js";
export {
  DEFAULT_WEIGHTS,
  defaultDecay,
  retention,
  recency,
  stabilityDays,
  type RecallWeights,
  type DecayConfig,
} from "./scoring.js";
export { InMemoryBackend } from "./storage/memory.js";
export type { StorageBackend, Direction } from "./storage/base.js";
export { WorkingMemory, type WorkingItem } from "./working.js";
export { simpleSummarizer, clusterBySimilarity, type Summarizer } from "./consolidation.js";
export { VectorIndex, pack, unpack } from "./vectors.js";
export { blake2b } from "./blake2b.js";
export { normalize, tokenize, stem, keywordTerms } from "./text.js";

export const VERSION = "0.1.0";
