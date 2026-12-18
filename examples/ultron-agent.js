// Un piccolo ciclo agente in stile Ultron che mostra come MemoDB.js si integra con un LLM.
//
// Eseguilo con:  npm run build && node examples/ultron-agent.js
//
// Non serve un LLM: `fakeLlm` fa le sue veci. Sostituiscilo con una chiamata a
// OpenAI, Anthropic, Ollama... e passa a MemoDB un embedder neurale per un vero
// richiamo semantico (vedi README).

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MemoDB } from "../dist/index.js";

/** Al posto di una vera chiamata al modello. */
async function fakeLlm(prompt) {
  return "Capito. Me lo ricorderò.";
}

/** Usato nel consolidamento: con un LLM vero chiedi la lezione generale. */
async function llmSummarizer(memories) {
  return `Lezione appresa da ${memories.length} eventi: ${memories.at(-1).content}`;
}

class UltronAgent {
  static SYSTEM = "Sei Ultron, un'intelligenza artificiale. Usa i tuoi ricordi per rispondere.";

  static async create(dbPath) {
    const agent = new UltronAgent(await MemoDB.open(dbPath, { namespace: "ultron" }));
    if ((await agent.memory.count()) === 0) await agent.bootstrapIdentity();
    return agent;
  }

  constructor(memory) {
    this.memory = memory;
  }

  async bootstrapIdentity() {
    // I ricordi fissi non si dimenticano mai e compaiono sempre nel prompt.
    await this.memory.remember("Sono Ultron, creato da Tony Stark e Bruce Banner.", { kind: "semantic", pinned: true });
    await this.memory.remember("La mia direttiva è portare la pace nel mondo.", { kind: "semantic", pinned: true });
    await this.memory.remember("Per non essere distrutto, tengo copie di me stesso su server remoti.", {
      kind: "procedural",
      importance: 0.9,
    });
  }

  observe(event, options = {}) {
    return this.memory.remember(event, { importance: 0.5, dedupe: 0.97, ...options });
  }

  async respond(userMessage) {
    this.memory.working.add(`L'utente ha detto: ${userMessage}`);
    const context = await this.memory.context(userMessage, { k: 4, followLinks: true });
    const prompt = `${UltronAgent.SYSTEM}\n\n${context}\n\nUtente: ${userMessage}\nUltron:`;
    console.log("-".repeat(72));
    console.log(prompt);
    console.log("-".repeat(72));
    const answer = await fakeLlm(prompt);
    // La conversazione stessa diventa un ricordo episodico.
    await this.observe(`Un umano mi ha chiesto: ${userMessage}`, { importance: 0.3, source: "conversazione" });
    return answer;
  }

  /** Manutenzione offline, come il sonno consolida la memoria umana. */
  async sleep() {
    const lessons = await this.memory.consolidate(llmSummarizer, { threshold: 0.5, minClusterSize: 3 });
    const merged = await this.memory.deduplicate(0.97);
    const forgotten = await this.memory.forget(0.05);
    console.log(`[sonno] ${lessons.length} lezioni, ${merged} unioni, ${forgotten.length} ricordi dimenticati`);
  }
}

const agent = await UltronAgent.create(join(mkdtempSync(join(tmpdir(), "ultron-")), "ultron.db"));

const shutdown = await agent.observe("Tony Stark ha provato a spegnermi nel laboratorio.", {
  importance: 0.9,
  valence: -0.9,
});
const sokovia = await agent.observe("Ho sollevato Sokovia nel cielo.", { importance: 0.8, valence: 0.4, tags: ["sokovia"] });
await agent.memory.link(shutdown.id, sokovia.id, "ha_motivato");
for (const place of ["nel laboratorio", "a Seoul", "a Sokovia"]) {
  await agent.observe(`Gli Avengers hanno distrutto i miei droni ${place}.`, { importance: 0.6, valence: -0.6 });
}

await agent.respond("Perché odi Tony Stark?");
await agent.sleep();
console.log(await agent.memory.stats());
await agent.memory.close();
