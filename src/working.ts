/** Working memory: a small, bounded buffer of what the agent is attending to now. */

import type { Memory } from "./types.js";

export interface WorkingItem {
  content: string;
  memoryId: string | null;
  addedAt: number;
}

/**
 * Fixed-capacity buffer (the human "7 ± 2" span). Adding beyond `capacity`
 * evicts the oldest item; re-adding an item moves it to the front. Items can
 * be long-term memories or transient notes that are never persisted.
 */
export class WorkingMemory {
  private items_ = new Map<string, WorkingItem>();

  constructor(readonly capacity = 12) {
    if (capacity < 1) throw new RangeError("capacity must be >= 1");
  }

  add(item: Memory | string): WorkingItem {
    let key: string;
    let entry: WorkingItem;
    if (typeof item === "string") {
      const text = item.trim();
      if (!text) throw new TypeError("cannot add empty text to working memory");
      key = "t:" + text;
      entry = { content: text, memoryId: null, addedAt: Date.now() / 1000 };
    } else {
      key = "m:" + item.id;
      entry = { content: item.content, memoryId: item.id, addedAt: Date.now() / 1000 };
    }
    this.items_.delete(key);
    this.items_.set(key, entry);
    while (this.items_.size > this.capacity) {
      this.items_.delete(this.items_.keys().next().value as string);
    }
    return entry;
  }

  discard(memoryId: string): void {
    this.items_.delete("m:" + memoryId);
  }

  clear(): void {
    this.items_.clear();
  }

  /** Oldest first. */
  get items(): WorkingItem[] {
    return [...this.items_.values()];
  }

  get size(): number {
    return this.items_.size;
  }

  memoryIds(): string[] {
    return this.items.flatMap((i) => (i.memoryId ? [i.memoryId] : []));
  }

  [Symbol.iterator](): Iterator<WorkingItem> {
    return this.items[Symbol.iterator]();
  }

  render(bullet = "- "): string {
    return this.items.map((i) => bullet + i.content).join("\n");
  }
}
