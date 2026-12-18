/**
 * Embedders turn text into vectors.
 *
 * MemoDB works with any embedding model: implement {@link Embedder} or wrap
 * a function with {@link CallableEmbedder}. The built-in
 * {@link HashingEmbedder} needs no model and no network, and produces the
 * very same vectors as the Python version, so databases are interchangeable.
 */

import { blake2b } from "./blake2b.js";
import { stem, tokenize } from "./text.js";

export type Vector = number[];

/** Anything with a `dim`, a stable `name` and an `embed` method (sync or async). */
export interface Embedder {
  readonly dim: number;
  readonly name: string;
  embed(texts: string[]): Vector[] | Promise<Vector[]>;
}

export function l2Normalize(vec: ArrayLike<number>): Vector {
  let sum = 0;
  for (let i = 0; i < vec.length; i++) sum += vec[i] * vec[i];
  const norm = Math.sqrt(sum);
  const out = new Array<number>(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = norm === 0 ? 0 : vec[i] / norm;
  return out;
}

const encoder = new TextEncoder();
const TWO_32 = 0x100000000;

/**
 * Deterministic feature-hashing embedder (no dependencies).
 *
 * Each text becomes word unigrams, word bigrams and character trigrams, each
 * hashed into one of `dim` buckets with a random sign. It captures lexical
 * overlap and spelling variants but not synonyms – use a neural embedder for
 * real semantic recall.
 */
export class HashingEmbedder implements Embedder {
  readonly dim: number;
  readonly charNgrams: number;
  readonly name: string;
  private readonly cache = new Map<string, [number, number]>();

  constructor(options: { dim?: number; charNgrams?: number } = {}) {
    this.dim = options.dim ?? 384;
    this.charNgrams = options.charNgrams ?? 3;
    if (this.dim < 8) throw new RangeError("dim must be >= 8");
    this.name = `hashing-v1-${this.dim}-${this.charNgrams}`;
  }

  private features(text: string): [string, number][] {
    const words = tokenize(text).map(stem);
    const feats: [string, number][] = words.map((w) => ["w:" + w, 1.0]);
    for (let i = 0; i + 1 < words.length; i++) feats.push(["b:" + words[i] + "_" + words[i + 1], 0.7]);
    const n = this.charNgrams;
    if (n > 0) {
      for (const w of words) {
        const padded = `<${w}>`;
        const count = Math.max(1, padded.length - n + 1);
        for (let i = 0; i < count; i++) feats.push(["c:" + padded.slice(i, i + n), 0.35]);
      }
    }
    return feats;
  }

  /** [bucket index, sign] for a feature, matching Python's blake2b(digest_size=8). */
  private bucket(feat: string): [number, number] {
    let hit = this.cache.get(feat);
    if (hit) return hit;
    const d = blake2b(encoder.encode(feat), 8);
    const lo = (d[0] | (d[1] << 8) | (d[2] << 16) | (d[3] << 24)) >>> 0;
    const hi = (d[4] | (d[5] << 8) | (d[6] << 16) | (d[7] << 24)) >>> 0;
    const dim = this.dim;
    const index = (((hi % dim) * (TWO_32 % dim)) % dim + (lo % dim)) % dim;
    const sign = hi >>> 31 ? 1 : -1;
    hit = [index, sign];
    if (this.cache.size > 200_000) this.cache.clear();
    this.cache.set(feat, hit);
    return hit;
  }

  embedOne(text: string): Vector {
    const vec = new Array<number>(this.dim).fill(0);
    for (const [feat, weight] of this.features(text)) {
      const [index, sign] = this.bucket(feat);
      vec[index] += sign * weight;
    }
    return l2Normalize(vec);
  }

  embed(texts: string[]): Vector[] {
    return texts.map((t) => this.embedOne(t));
  }
}

/**
 * Wrap any function `texts -> vectors` (sync or async) as an {@link Embedder}.
 *
 * @example
 * // transformers.js
 * import { pipeline } from "@huggingface/transformers";
 * const extractor = await pipeline("feature-extraction", "Xenova/paraphrase-multilingual-MiniLM-L12-v2");
 * const embedder = new CallableEmbedder(
 *   async (texts) => (await extractor(texts, { pooling: "mean", normalize: true })).tolist(),
 *   { dim: 384, name: "multilingual-MiniLM-L12-v2" },
 * );
 */
export class CallableEmbedder implements Embedder {
  readonly dim: number;
  readonly name: string;
  readonly normalize: boolean;

  constructor(
    private readonly fn: (texts: string[]) => ArrayLike<number>[] | Promise<ArrayLike<number>[]>,
    options: { dim: number; name: string; normalize?: boolean },
  ) {
    this.dim = options.dim;
    this.name = options.name;
    this.normalize = options.normalize ?? true;
  }

  async embed(texts: string[]): Promise<Vector[]> {
    const raw = await this.fn([...texts]);
    return Array.from(raw, (v) => {
      if (v.length !== this.dim) {
        throw new RangeError(`embedder ${JSON.stringify(this.name)} returned dim ${v.length}, expected ${this.dim}`);
      }
      return this.normalize ? l2Normalize(v) : Array.from(v, Number);
    });
  }
}
