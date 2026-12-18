/**
 * Consolidation: turning many similar episodes into durable knowledge.
 *
 * Writing a good summary is a job for an LLM, so the summarizer is a function
 * you provide (sync or async):
 *
 *     const llmSummarizer = async (memories) =>
 *       myLlm(`Extract the general lesson:\n${memories.map((m) => "- " + m.content).join("\n")}`);
 *
 * {@link simpleSummarizer} is a model-free fallback.
 */

import type { Memory } from "./types.js";
import { dot } from "./vectors.js";

export type Summarizer = (memories: Memory[]) => string | Promise<string>;

/** Pick the most representative memory and note how often it recurred. */
export const simpleSummarizer: Summarizer = (memories) => {
  let best = memories[0];
  for (const m of memories) {
    if (
      m.importance > best.importance ||
      (m.importance === best.importance &&
        (m.accessCount > best.accessCount || (m.accessCount === best.accessCount && m.createdAt > best.createdAt)))
    ) {
      best = m;
    }
  }
  return `Recurring pattern (${memories.length} memories): ${best.content}`;
};

/**
 * Greedy single-pass clustering on embedding centroids. Memories (with
 * L2-normalized `embedding`) are processed chronologically and joined to the
 * most similar cluster whose centroid similarity is `>= threshold`.
 */
export function clusterBySimilarity(memories: Memory[], threshold: number): Memory[][] {
  const clusters: Memory[][] = [];
  const sums: number[][] = [];
  const sorted = [...memories].sort((a, b) => a.createdAt - b.createdAt);
  for (const m of sorted) {
    if (!m.embedding) continue;
    let bestI = -1;
    let bestSim = threshold;
    sums.forEach((s, i) => {
      const norm = Math.sqrt(dot(s, s)) || 1;
      const sim = dot(s, m.embedding!) / norm;
      if (sim >= bestSim) {
        bestI = i;
        bestSim = sim;
      }
    });
    if (bestI < 0) {
      clusters.push([m]);
      sums.push([...m.embedding]);
    } else {
      clusters[bestI].push(m);
      sums[bestI] = sums[bestI].map((x, i) => x + m.embedding![i]);
    }
  }
  return clusters;
}
