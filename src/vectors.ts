/** In-process exact vector index (cosine over unit vectors). */

/** Serialize a vector as little-endian float32 bytes (same format as Python). */
export function pack(vec: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(vec.length * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < vec.length; i++) view.setFloat32(i * 4, vec[i], true);
  return out;
}

export function unpack(blob: Uint8Array): number[] {
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const n = blob.byteLength / 4;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}

/**
 * Exact nearest-neighbour search. Vectors must be L2-normalized so the dot
 * product equals cosine similarity. Plenty fast for the tens of thousands of
 * memories a single agent accumulates.
 */
export class VectorIndex {
  private ids: string[] = [];
  private vecs: Float32Array[] = [];
  private pos = new Map<string, number>();

  constructor(readonly dim: number) {}

  get size(): number {
    return this.ids.length;
  }

  has(id: string): boolean {
    return this.pos.has(id);
  }

  add(id: string, vec: ArrayLike<number>): void {
    if (vec.length !== this.dim) throw new RangeError(`vector has dim ${vec.length}, index expects ${this.dim}`);
    const f = Float32Array.from(vec);
    const p = this.pos.get(id);
    if (p !== undefined) {
      this.vecs[p] = f;
    } else {
      this.pos.set(id, this.ids.length);
      this.ids.push(id);
      this.vecs.push(f);
    }
  }

  remove(id: string): void {
    const p = this.pos.get(id);
    if (p === undefined) return;
    this.pos.delete(id);
    const last = this.ids.length - 1;
    if (p !== last) {
      this.ids[p] = this.ids[last];
      this.vecs[p] = this.vecs[last];
      this.pos.set(this.ids[p], p);
    }
    this.ids.pop();
    this.vecs.pop();
  }

  get(id: string): number[] | null {
    const p = this.pos.get(id);
    return p === undefined ? null : Array.from(this.vecs[p]);
  }

  clear(): void {
    this.ids = [];
    this.vecs = [];
    this.pos.clear();
  }

  /** Cosine similarity of `query` against every indexed vector. */
  similarities(query: ArrayLike<number>): Map<string, number> {
    const out = new Map<string, number>();
    for (let i = 0; i < this.ids.length; i++) out.set(this.ids[i], dot(this.vecs[i], query));
    return out;
  }

  search(query: ArrayLike<number>, k: number, allowed?: Set<string>): [string, number][] {
    const items: [string, number][] = [];
    for (const [id, s] of this.similarities(query)) {
      if (!allowed || allowed.has(id)) items.push([id, s]);
    }
    items.sort((a, b) => b[1] - a[1]);
    return items.slice(0, k);
  }
}
