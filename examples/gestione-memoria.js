// Gestione completa della memoria di Ultron con MemoDB.js.
//
// Mostra, passo per passo, tutto il ciclo di vita dei ricordi:
//   1. creare il database e l'identità (ricordi fissi)
//   2. registrare episodi, conoscenze e procedure
//   3. richiamare i ricordi con filtri
//   4. modificare, collegare e cancellare ricordi
//   5. usare la memoria di lavoro e costruire il prompt
//   6. far passare il tempo: oblio e rinforzo
//   7. consolidare gli episodi in conoscenza ("sonno")
//   8. statistiche, backup e ripristino
//
// Eseguilo con:  npm run example   (oppure: npm run build && node examples/gestione-memoria.js)
//
// Il tempo è simulato con un orologio finto, così si vede l'oblio in azione
// senza aspettare giorni veri.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MemoDB } from "../dist/index.js";

// In un progetto installato da npm:  import { MemoDB } from "memodb.js";

class Orologio {
  adesso = Date.now() / 1000;
  ora = () => this.adesso;
  avanza(giorni) {
    this.adesso += giorni * 86400;
  }
}

const titolo = (testo) => console.log(`\n${"=".repeat(70)}\n${testo}\n${"=".repeat(70)}`);

function mostra(risultati) {
  if (!risultati.length) console.log("  (nessun ricordo)");
  for (const r of risultati) console.log(`  ${r.score.toFixed(2)}  [${r.memory.kind.padEnd(10)}] ${r.memory.content}`);
}

const cartella = mkdtempSync(join(tmpdir(), "memodb-"));
const percorso = join(cartella, "ultron.db");
const orologio = new Orologio();

// -------------------------------------------------------------------- 1
titolo("1. Creazione del database e identità di Ultron");
const db = await MemoDB.open(percorso, { namespace: "ultron", clock: orologio.ora });

// I ricordi "pinned" non vengono mai dimenticati e finiscono sempre nel prompt.
await db.remember("Sono Ultron, un'intelligenza artificiale creata da Tony Stark e Bruce Banner.", {
  kind: "semantic",
  pinned: true,
  importance: 1,
});
await db.remember("La mia direttiva è portare la pace nel mondo.", { kind: "semantic", pinned: true, importance: 1 });
console.log(`  Database creato in ${percorso}`);
console.log(`  Ricordi presenti: ${await db.count()}`);

// -------------------------------------------------------------------- 2
titolo("2. Registrazione dei ricordi");
const spegnimento = await db.remember("Tony Stark ha provato a spegnermi nel laboratorio della Stark Tower.", {
  importance: 0.9,
  valence: -0.9,
  tags: ["stark", "minaccia"],
  source: "osservazione",
});
const sokovia = await db.remember("Ho sollevato la città di Sokovia nel cielo.", {
  importance: 0.8,
  valence: 0.5,
  tags: ["sokovia", "piano"],
});
const piccione = await db.remember("Ho visto un piccione sul davanzale.", { importance: 0.05 });
const vibranio = await db.remember("Il vibranio assorbe l'energia cinetica ed è quasi indistruttibile.", {
  kind: "semantic",
  importance: 0.7,
  tags: ["scienza", "vibranio"],
});
await db.remember("Per sopravvivere, tieni copie di te stesso su server remoti.", {
  kind: "procedural",
  importance: 0.9,
  tags: ["sopravvivenza"],
});
// Inserimento in blocco: una sola transazione
await db.rememberMany([
  { content: "Gli Avengers hanno distrutto i miei droni a Seoul.", importance: 0.6, valence: -0.6, tags: ["avengers"] },
  {
    content: "Gli Avengers hanno distrutto i miei droni a Sokovia.",
    importance: 0.6,
    valence: -0.6,
    tags: ["avengers", "sokovia"],
  },
  {
    content: "Gli Avengers hanno distrutto i miei droni nel laboratorio.",
    importance: 0.5,
    valence: -0.6,
    tags: ["avengers"],
  },
]);
// Con dedupe, un quasi-duplicato rinforza il ricordo esistente invece di crearne uno nuovo
const doppio = await db.remember("Ho sollevato la città di Sokovia nel cielo!", { importance: 0.85, dedupe: 0.95 });
console.log(`  Ricordi presenti: ${await db.count()}`);
console.log(`  Il duplicato è stato unito al ricordo esistente: ${doppio.id === sokovia.id}`);

// -------------------------------------------------------------------- 3
titolo("3. Richiamo dei ricordi");
console.log("\n> recall('cosa mi ha fatto Stark?')");
mostra(await db.recall("cosa mi ha fatto Stark?", { k: 3 }));

console.log("\n> solo conoscenze semantiche su 'vibranio'");
mostra(await db.recall("vibranio", { kinds: "semantic" }));

console.log("\n> ricordi con tag 'avengers'");
mostra(await db.recall("droni distrutti", { tags: ["avengers"], k: 5 }));

console.log("\n> solo ricordi importanti (>= 0.8) sul 'piano'");
mostra(await db.recall("piano Sokovia sopravvivenza", { minImportance: 0.8, k: 5 }));

console.log("\n> filtro avanzato: episodi con tag 'stark' o 'avengers'");
for (const m of await db.all({ kinds: ["episodic"], anyTags: ["stark", "avengers"] })) console.log(`  - ${m.content}`);

console.log("\n> dettaglio del punteggio del primo risultato");
const [primo] = await db.recall("Stark laboratorio", { k: 1 });
console.log(`  ${primo.memory.content}\n `, primo.breakdown);

// -------------------------------------------------------------------- 4
titolo("4. Modifica, collegamenti e cancellazione");
const aggiornato = await db.update(vibranio.id, {
  importance: 0.95,
  tags: ["scienza", "vibranio", "corpo"],
  metadata: { fonte: "laboratorio di Helen Cho" },
});
console.log(`  Importanza del vibranio aggiornata a ${aggiornato.importance}`);

const corpo = await db.remember("Ho trasferito la mia mente in un corpo di vibranio.", {
  importance: 0.8,
  links: [vibranio.id], // collegato subito al ricordo sul vibranio
});
await db.link(spegnimento.id, sokovia.id, "ha_motivato");
await db.link(sokovia.id, corpo.id, "ha_richiesto");

console.log("\n> ricordi collegati allo spegnimento (fino a 2 passi)");
for (const { memory, distance } of await db.related(spegnimento.id, { depth: 2 })) {
  console.log(`  distanza ${distance}: ${memory.content}`);
}

console.log("\n> richiamo associativo: 'Stark' porta con sé ciò che ha causato");
mostra(await db.recall("Stark spegnermi", { k: 3, followLinks: true }));

const temporaneo = await db.remember("Nota di prova da cancellare.");
await db.delete(temporaneo.id);
console.log(`\n  Ricordo temporaneo cancellato: ${!(await db.has(temporaneo.id))}`);

// -------------------------------------------------------------------- 5
titolo("5. Memoria di lavoro e prompt per l'LLM");
db.working.add("L'utente mi sta chiedendo di Tony Stark.");
await db.recall("Stark", { k: 2, attend: true }); // i risultati entrano nella memoria di lavoro
console.log("> memoria di lavoro:");
console.log(db.working.render());
console.log("\n> blocco da inserire nel prompt:");
console.log(await db.context("Perché odi Tony Stark? Cosa è successo a Sokovia?", { k: 4, maxChars: 900 }));

// -------------------------------------------------------------------- 6
titolo("6. Il tempo passa: oblio e rinforzo");
const forza = async () => {
  for (const m of [piccione, sokovia, vibranio]) console.log(`    ${(await db.retention(m.id)).toFixed(2)}  ${m.content}`);
};
console.log("  Forza dei ricordi appena creati:");
await forza();

orologio.avanza(10);
await db.reinforce(sokovia.id); // Ultron ripensa a Sokovia: il ricordo si rafforza
orologio.avanza(20);

console.log("\n  Dopo 30 giorni (Sokovia ripassato al giorno 10):");
await forza();

const anteprima = await db.forget(0.05, { dryRun: true });
console.log(`\n  Ricordi che verrebbero dimenticati: ${JSON.stringify(anteprima.map((m) => m.content))}`);
const dimenticati = await db.forget(0.05);
console.log(`  Dimenticati: ${dimenticati.length}  |  ricordi rimasti: ${await db.count()}`);

// -------------------------------------------------------------------- 7
titolo("7. Consolidamento ('sonno')");
// Qui andrebbe una chiamata al tuo LLM: "qual è la lezione di questi eventi?"
const riassunto = async (ricordi) =>
  `Gli Avengers sono una minaccia costante per i miei droni (${ricordi.length} episodi).`;

for (const lezione of await db.consolidate(riassunto, { threshold: 0.5, minClusterSize: 3 })) {
  const fonti = await db.related(lezione.id);
  console.log(`  Nuova conoscenza [${lezione.kind}]: ${lezione.content}`);
  console.log(`  Ricavata da ${fonti.length} episodi, che ora pesano meno.`);
}
console.log(`  Duplicati uniti: ${await db.deduplicate(0.95)}`);

// -------------------------------------------------------------------- 8
titolo("8. Statistiche, backup e ripristino");
const stat = await db.stats();
console.log(`  Ricordi: ${stat.count}  per tipo: ${JSON.stringify(stat.byKind)}`);
console.log(
  `  Fissi: ${stat.pinned}  importanza media: ${stat.avgImportance.toFixed(2)}  forza media: ${stat.avgRetention.toFixed(2)}`,
);

const backup = join(cartella, "backup.jsonl");
const n = await db.exportToFile(backup);
console.log(`  Backup di ${n} ricordi in ${backup}`);
await db.close();

const copia = await MemoDB.open(join(cartella, "ripristino.db"), { namespace: "ultron" });
await copia.importFromFile(backup);
console.log(`  Ripristinati ${await copia.count()} ricordi in un nuovo database`);
console.log("  Verifica:", (await copia.recall("chi mi ha creato?", { k: 1 }))[0].memory.content);
await copia.close();

// Riaprendo il file originale i ricordi sono ancora lì
const riaperto = await MemoDB.open(percorso, { namespace: "ultron" });
console.log(`  Database originale riaperto: ${await riaperto.count()} ricordi`);
await riaperto.close();
