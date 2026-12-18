/** Volatile, in-process backend. Works everywhere (Node, Deno, Bun, browsers). */

import { keywordTerms } from "../text.js";
import { cloneMemory, type Link, type Memory, type MemoryKind } from "../types.js";
import type { Direction, StorageBackend } from "./base.js";

const linkKey = (s: string, t: string, r: string) => JSON.stringify([s, t, r]);

export class InMemoryBackend implements StorageBackend {
  private data = new Map<string, Map<string, Memory>>();
  private linkMap = new Map<string, Link>();
  private meta = new Map<string, string>();

  private bucket(ns: string): Map<string, Memory> {
    let b = this.data.get(ns);
    if (!b) {
      b = new Map();
      this.data.set(ns, b);
    }
    return b;
  }

  put(memory: Memory): void {
    this.bucket(memory.namespace).set(memory.id, cloneMemory(memory));
  }

  putMany(memories: Memory[]): void {
    for (const m of memories) this.put(m);
  }

  get(namespace: string, id: string): Memory | null {
    const m = this.data.get(namespace)?.get(id);
    return m ? cloneMemory(m) : null;
  }

  getMany(namespace: string, ids: Iterable<string>): Map<string, Memory> {
    const out = new Map<string, Memory>();
    for (const id of ids) {
      const m = this.get(namespace, id);
      if (m) out.set(id, m);
    }
    return out;
  }

  delete(namespace: string, ids: Iterable<string>): number {
    const b = this.data.get(namespace);
    if (!b) return 0;
    let removed = 0;
    for (const id of [...ids]) {
      if (b.delete(id)) {
        removed++;
        for (const [key, link] of this.linkMap) {
          if (link.sourceId === id || link.targetId === id) this.linkMap.delete(key);
        }
      }
    }
    return removed;
  }

  list(namespace: string, kinds?: MemoryKind[] | null): Memory[] {
    const items = [...(this.data.get(namespace)?.values() ?? [])];
    return items
      .filter((m) => !kinds || kinds.includes(m.kind))
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(cloneMemory);
  }

  count(namespace: string): number {
    return this.data.get(namespace)?.size ?? 0;
  }

  touch(namespace: string, ids: Iterable<string>, at: number): void {
    const b = this.data.get(namespace);
    if (!b) return;
    for (const id of ids) {
      const m = b.get(id);
      if (m) {
        m.accessCount += 1;
        m.lastAccessedAt = at;
      }
    }
  }

  keywordSearch(namespace: string, query: string, limit: number): string[] {
    const terms = keywordTerms(query);
    if (terms.size === 0) return [];
    const scored: [number, number, string][] = [];
    for (const m of this.data.get(namespace)?.values() ?? []) {
      const mt = keywordTerms(m.content + " " + m.tags.join(" "));
      let overlap = 0;
      for (const t of terms) if (mt.has(t)) overlap++;
      if (overlap) scored.push([overlap, m.createdAt, m.id]);
    }
    scored.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
    return scored.slice(0, limit).map((s) => s[2]);
  }

  namespaces(): string[] {
    return [...this.data.entries()].filter(([, b]) => b.size > 0).map(([ns]) => ns).sort();
  }

  addLink(link: Link): void {
    this.linkMap.set(linkKey(link.sourceId, link.targetId, link.relation), { ...link });
  }

  removeLink(sourceId: string, targetId: string, relation?: string | null): number {
    let n = 0;
    for (const [key, l] of this.linkMap) {
      if (l.sourceId === sourceId && l.targetId === targetId && (relation == null || l.relation === relation)) {
        this.linkMap.delete(key);
        n++;
      }
    }
    return n;
  }

  links(memoryId: string, direction: Direction = "both"): Link[] {
    const out: Link[] = [];
    for (const l of this.linkMap.values()) {
      if ((direction !== "in" && l.sourceId === memoryId) || (direction !== "out" && l.targetId === memoryId)) {
        out.push({ ...l });
      }
    }
    return out;
  }

  getMeta(key: string): string | null {
    return this.meta.get(key) ?? null;
  }

  setMeta(key: string, value: string): void {
    this.meta.set(key, value);
  }

  close(): void {}
}
