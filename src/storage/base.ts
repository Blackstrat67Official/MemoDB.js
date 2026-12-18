/**
 * Storage interface. A backend only persists memories, links and metadata;
 * ranking, decay and consolidation live in `MemoDB`, so a new backend
 * (Postgres, IndexedDB, Redis, a remote API...) only needs these methods.
 * Every method may be sync or async: MemoDB always awaits.
 */

import type { Link, Memory, MemoryKind } from "../types.js";

export type Direction = "out" | "in" | "both";
type MaybePromise<T> = T | Promise<T>;

export interface StorageBackend {
  /** Insert or replace a memory (including its embedding). */
  put(memory: Memory): MaybePromise<void>;
  putMany(memories: Memory[]): MaybePromise<void>;
  get(namespace: string, id: string): MaybePromise<Memory | null>;
  getMany(namespace: string, ids: Iterable<string>): MaybePromise<Map<string, Memory>>;
  /** Delete memories and their links. Returns how many were removed. */
  delete(namespace: string, ids: Iterable<string>): MaybePromise<number>;
  /** All memories of a namespace, oldest first, optionally restricted by kind. */
  list(namespace: string, kinds?: MemoryKind[] | null): MaybePromise<Memory[]>;
  count(namespace: string): MaybePromise<number>;
  /** Mark memories as accessed: bump accessCount and lastAccessedAt. */
  touch(namespace: string, ids: Iterable<string>, at: number): MaybePromise<void>;
  /** Ids of memories matching the query's keywords, best first. */
  keywordSearch(namespace: string, query: string, limit: number): MaybePromise<string[]>;
  namespaces(): MaybePromise<string[]>;

  addLink(link: Link): MaybePromise<void>;
  removeLink(sourceId: string, targetId: string, relation?: string | null): MaybePromise<number>;
  links(memoryId: string, direction?: Direction): MaybePromise<Link[]>;

  getMeta(key: string): MaybePromise<string | null>;
  setMeta(key: string, value: string): MaybePromise<void>;
  close(): MaybePromise<void>;
}
