/**
 * Recall scoring and forgetting curves (identical to the Python version).
 *
 *     score = ( w.similarity · similarity     // semantic closeness to the query
 *             + w.keyword    · keyword        // share of query keywords present
 *             + w.recency    · recency        // exponential decay since last access
 *             + w.importance · importance
 *             + w.emotion    · |valence| ) / Σw
 *
 * Forgetting follows `retention = exp(-days / stability)`; stability grows with
 * importance, emotional charge and recall count, and is much higher for
 * semantic/procedural memories. Pinned memories never fade.
 */

import { keywordTerms } from "./text.js";
import type { Memory, MemoryKind } from "./types.js";

export const HOUR = 3600;
export const DAY = 24 * HOUR;

export interface RecallWeights {
  similarity: number;
  keyword: number;
  recency: number;
  importance: number;
  emotion: number;
}

export const DEFAULT_WEIGHTS: Readonly<RecallWeights> = Object.freeze({
  similarity: 1.0,
  keyword: 0.35,
  recency: 0.25,
  importance: 0.3,
  emotion: 0.1,
});

export function totalWeight(w: RecallWeights): number {
  const t = w.similarity + w.keyword + w.recency + w.importance + w.emotion;
  return t > 0 ? t : 1;
}

export interface DecayConfig {
  recencyHalfLifeHours: number;
  baseStabilityDays: number;
  kindStability: Record<MemoryKind, number>;
}

export function defaultDecay(): DecayConfig {
  return {
    recencyHalfLifeHours: 72,
    baseStabilityDays: 3,
    kindStability: { episodic: 1, semantic: 8, procedural: 12, reflection: 5 },
  };
}

export function recency(m: Memory, now: number, halfLifeHours: number): number {
  if (m.pinned) return 1;
  const dt = Math.max(0, now - (m.lastAccessedAt || m.createdAt));
  return Math.exp((-Math.LN2 * dt) / (halfLifeHours * HOUR));
}

export function stabilityDays(m: Memory, cfg: DecayConfig): number {
  const kindFactor = cfg.kindStability[m.kind] ?? 1;
  return (
    cfg.baseStabilityDays *
    kindFactor *
    (1 + 4 * m.importance) *
    (1 + Math.abs(m.valence)) *
    Math.sqrt(1 + m.accessCount)
  );
}

/** Strength of a memory in [0, 1]. */
export function retention(m: Memory, now: number, cfg: DecayConfig): number {
  if (m.pinned) return 1;
  const dtDays = Math.max(0, now - (m.lastAccessedAt || m.createdAt)) / DAY;
  return Math.exp(-dtDays / stabilityDays(m, cfg));
}

export function keywordScore(queryTerms: Set<string>, m: Memory): number {
  if (queryTerms.size === 0) return 0;
  const terms = keywordTerms(m.content + " " + m.tags.join(" "));
  let hit = 0;
  for (const t of queryTerms) if (terms.has(t)) hit++;
  return hit / queryTerms.size;
}
