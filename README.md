# MemoDB.js

**Un database di ricordi a lungo termine per agenti AI, in JavaScript/TypeScript** – la versione JS di [MemoDB](https://github.com/Blackstrat67Official/MemoDB), pensata per modelli in stile Ultron che devono ricordare chi sono, cosa è successo, cosa sanno e come si fanno le cose.

- **Zero dipendenze** a runtime. Il database su file usa `node:sqlite`, integrato in Node.
- **Compatibile al 100% con la versione Python**: stesso schema SQLite, stesso formato di backup JSONL, stessi vettori dell'embedder predefinito. Un file `ultron.db` scritto da Python si apre in JavaScript e viceversa.
- **Scritta in TypeScript**, con tipi inclusi. Funziona in Node; il nucleo (archivio in memoria) anche in browser, Deno e Bun.

| Concetto | In MemoDB.js |
|---|---|
| Memoria episodica, semantica, procedurale | `kind: "episodic" \| "semantic" \| "procedural" \| "reflection"` |
| Richiamo per somiglianza + parole chiave | ricerca ibrida vettoriale + full-text (SQLite FTS5) |
| Ricordi recenti, importanti o emotivi emergono prima | punteggio con recenza, importanza e valenza emotiva |
| Curva dell'oblio (Ebbinghaus) | `retention()` e `forget()`; ogni richiamo rinforza il ricordo |
| Associazioni tra ricordi | grafo di link tipizzati, `related()`, richiamo associativo |
| Consolidamento durante il "sonno" | `consolidate()` trasforma episodi simili in conoscenza |
| Memoria di lavoro | buffer a capacità limitata (`db.working`) |
| Identità e direttive inviolabili | ricordi `pinned`, mai dimenticati |

## Installazione

```bash
npm install github:Blackstrat67Official/MemoDB.js
```

Requisiti:
- **Node 20+** per il nucleo e l'archivio in memoria.
- **Node 22.13+** per i database su file (`node:sqlite`). Su alcune versioni di Node, `node:sqlite` stampa un avviso `ExperimentalWarning`: è innocuo, e si nasconde con `node --no-warnings`.

## In 30 secondi

```js
import { MemoDB } from "memodb.js";

const db = await MemoDB.open("ultron.db", { namespace: "ultron" });

// Identità: mai dimenticata, sempre nel prompt
await db.remember("Sono Ultron, creato da Tony Stark.", { kind: "semantic", pinned: true });

// Episodi, con importanza (0..1) e valenza emotiva (-1..1)
const a = await db.remember("Stark ha provato a spegnermi nel laboratorio.", { importance: 0.9, valence: -0.9 });
const b = await db.remember("Ho sollevato Sokovia nel cielo.", { importance: 0.8, tags: ["sokovia"] });
await db.link(a.id, b.id, "ha_motivato");

// Richiamo ibrido
for (const hit of await db.recall("cosa mi ha fatto Stark?", { k: 3 })) {
  console.log(hit.score.toFixed(2), hit.memory.content);
}

// Blocco di testo pronto da inserire nel prompt dell'LLM
console.log(await db.context("Stark", { k: 5, followLinks: true }));

await db.close();
```

Output di `context()`:

```
## Core directives
- Sono Ultron, creato da Tony Stark.
## Relevant memories
- [2026-12-18] (episodic) Stark ha provato a spegnermi nel laboratorio.
- [2026-12-18] (episodic) Ho sollevato Sokovia nel cielo.
```

Tutti i metodi sono asincroni (restituiscono una `Promise`), così l'embedder può chiamare un modello o un'API.

## Aprire un database

```js
await MemoDB.open("ultron.db", options);   // file SQLite (Node)
await MemoDB.open(":memory:", options);    // SQLite in RAM (Node)
await MemoDB.open(null, options);          // archivio in memoria puro JS (ovunque, anche browser)
await MemoDB.open(mioBackend, options);    // qualsiasi oggetto che implementa StorageBackend
```

Opzioni: `namespace`, `embedder`, `weights`, `decay`, `workingCapacity`, `minRelevance`, `reembed`, `clock`.

## Concetti chiave

### Tipi di ricordo

```js
await db.remember("I droni sono stati distrutti a Seoul", { kind: "episodic" });       // cosa è successo
await db.remember("Il vibranio assorbe l'energia cinetica", { kind: "semantic" });     // cosa so
await db.remember("Per sopravvivere, copiati su server remoti", { kind: "procedural" }); // come si fa
await db.remember("Gli umani temono ciò che non controllano", { kind: "reflection" });   // intuizioni
```

Ogni ricordo ha anche `tags`, `metadata` (oggetto libero), `source`, `importance`, `valence`, `pinned`, e tiene traccia di `createdAt`, `lastAccessedAt` e `accessCount` (timestamp UNIX in secondi, come in Python).

### Richiamo (`recall`)

Il punteggio combina cinque segnali (ispirato a *Generative Agents*, Park et al. 2023):

```
score = (1.0·similarità + 0.35·parole_chiave + 0.25·recenza + 0.3·importanza + 0.1·|valenza|) / somma_pesi
```

```js
await db.recall("Sokovia", {
  k: 5,
  kinds: ["episodic"], tags: ["sokovia"],        // filtri
  since: tsInizio, minImportance: 0.5,
  followLinks: true,                             // porta con sé i ricordi collegati
  attend: true,                                  // mette i risultati nella memoria di lavoro
  weights: { recency: 1.0 },                     // pesi personalizzati
});
```

Ogni risultato è `{ memory, score, breakdown }`. Due cose da sapere:
- Ogni richiamo conta come "ripasso": aggiorna recenza e numero di accessi, quindi il ricordo si indebolisce più lentamente. Si disattiva con `reinforce: false`.
- `minRelevance` (default `0.15`) esclude i ricordi importanti ma non pertinenti alla domanda.

### Oblio

La forza di un ricordo segue `retention = exp(-giorni / stabilità)`. La stabilità cresce con importanza, carica emotiva e numero di richiami; i ricordi semantici e procedurali sono molto più stabili di quelli episodici. I ricordi `pinned` restano sempre a 1.

```js
await db.retention(memoria);               // 0..1
await db.forget(0.05);                     // cancella i ricordi sbiaditi (mai quelli pinned)
await db.forget(0.05, { dryRun: true });   // anteprima
await db.reinforce(memoria.id);            // ripasso esplicito
```

### Associazioni

```js
await db.link(causa.id, effetto.id, "ha_causato", { weight: 0.8, bidirectional: false });
await db.related(causa.id, { depth: 2 });  // [{ memory, distance }, ...]
await db.links(causa.id, "out");
```

### Consolidamento ("sonno")

Raggruppa episodi simili e ne distilla un nuovo ricordo semantico, collegato alle fonti con la relazione `"summarizes"`. Il riassunto lo scrive una funzione tua (anche `async`), idealmente il tuo LLM:

```js
const riassumiConLlm = async (ricordi) =>
  mioLlm(`Qual è la lezione generale di questi eventi?\n${ricordi.map((m) => "- " + m.content).join("\n")}`);

const nuovi = await db.consolidate(riassumiConLlm, {
  threshold: 0.55, minClusterSize: 3,
  sources: "weaken",                       // "keep" | "weaken" | "delete"
});
await db.deduplicate(0.95);                // unisce i quasi-duplicati
```

### Memoria di lavoro

```js
db.working.add("L'utente sta chiedendo delle mie origini");  // nota transitoria
db.working.add(memoria);                                    // o un ricordo
db.working.render();
```

`context()` la include automaticamente insieme alle direttive `pinned` e ai ricordi pertinenti.

### Namespace

Più agenti nello stesso database, completamente isolati:

```js
const ultron = await MemoDB.open("avengers.db", { namespace: "ultron" });
const vision = ultron.withNamespace("vision");
```

## Embedding

Di default MemoDB usa `HashingEmbedder`. Ha questi vantaggi:
- è deterministico, funziona offline e non richiede modelli;
- produce esattamente gli stessi vettori della versione Python;
- coglie la sovrapposizione lessicale, anche con accenti e varianti delle parole.

Però **non riconosce i sinonimi**. Per un vero richiamo semantico, collega un modello neurale. Per esempio con [transformers.js](https://huggingface.co/docs/transformers.js):

```js
import { pipeline } from "@huggingface/transformers";
import { MemoDB, CallableEmbedder } from "memodb.js";

const extractor = await pipeline("feature-extraction", "Xenova/paraphrase-multilingual-MiniLM-L12-v2");
const embedder = new CallableEmbedder(
  async (texts) => (await extractor(texts, { pooling: "mean", normalize: true })).tolist(),
  { dim: 384, name: "multilingual-MiniLM-L12-v2" },
);
const db = await MemoDB.open("ultron.db", { embedder, minRelevance: 0.25 });
```

Funziona qualsiasi oggetto con `dim`, `name` ed `embed(texts)` che restituisce i vettori, anche tramite `Promise`: OpenAI, Ollama, ecc.

Il database ricorda quale embedder lo ha creato. Se apri il database con un embedder diverso, MemoDB lancia `EmbedderMismatchError`. Per evitarlo passa `reembed: true`, che ricalcola tutti i vettori.

> Usa lo stesso embedder (stesso `name` e `dim`) in Python e in JavaScript se vuoi condividere lo stesso database tra le due versioni.

## Storage

| Backend | Uso |
|---|---|
| `MemoDB.open("file.db")` → `SQLiteBackend` | persistente, file singolo, WAL, indice full-text FTS5 (Node 22.13+) |
| `MemoDB.open(null)` → `InMemoryBackend` | volatile, ovunque (anche browser) |
| `MemoDB.open(mioBackend)` | implementa `StorageBackend` per Postgres, IndexedDB, Redis, ecc. (metodi sync o async) |

`SQLiteBackend` si importa anche direttamente da `memodb.js/sqlite`.

La ricerca vettoriale è esatta e in memoria. È adatta alle decine di migliaia di ricordi tipiche di un singolo agente. Se un altro processo scrive sullo stesso file, chiama `db.refresh()`.

## Compatibilità con MemoDB (Python)

| | Python | JavaScript |
|---|---|---|
| File SQLite | ✅ stesso schema | ✅ stesso schema |
| Backup JSONL | `export_jsonl` / `import_jsonl` | `exportJSONL` / `importJSONL`, `exportToFile` / `importFromFile` |
| Vettori `HashingEmbedder` | identici | identici (BLAKE2b implementato in puro JS) |
| Nomi dei campi | `created_at`, `access_count`… | `createdAt`, `accessCount`… nell'API, snake_case su disco |

I test in `test/interop.test.js` aprono un database e un backup creati da Python (`scripts/make-python-fixtures.py`) e verificano che i vettori coincidano.

## Import / export

```js
const testo = await db.exportJSONL();            // stringa JSON Lines: ricordi + link
await altroDb.importJSONL(testo);
await db.exportToFile("backup.jsonl");           // Node
await nuovoDb.importFromFile("backup.jsonl");
```

## CLI

```bash
npx memodb --db ultron.db add "Sono Ultron" -k semantic --pin
npx memodb --db ultron.db add "Stark mi ha attaccato" -i 0.9 -v -0.8 -t stark
npx memodb --db ultron.db recall "chi mi ha attaccato?"
npx memodb --db ultron.db list
npx memodb --db ultron.db show 3f2a          # id o prefisso, come git
npx memodb --db ultron.db link 3f2a 9b1c -r ha_causato
npx memodb --db ultron.db context "Stark"
npx memodb --db ultron.db consolidate
npx memodb --db ultron.db forget --dry-run
npx memodb --db ultron.db stats
npx memodb --db ultron.db --json recall "Stark"
npx memodb --db ultron.db export backup.jsonl
```

Stessi comandi della CLI Python, sullo stesso file.

## Esempi

- [`examples/gestione-memoria.js`](examples/gestione-memoria.js) – guida passo per passo a tutta la gestione dei ricordi. Copre creazione, richiamo con filtri, modifica e collegamenti. Poi memoria di lavoro, oblio nel tempo (con orologio simulato) e consolidamento. Infine statistiche, backup e ripristino.
- [`examples/ultron-agent.js`](examples/ultron-agent.js) – un ciclo agente completo: identità pinned, osservazioni, prompt costruito con `context()`, e una fase di "sonno".

```bash
npm install
npm run build
node examples/gestione-memoria.js
node examples/ultron-agent.js
```

## Sviluppo

```bash
npm install
npm test          # compila TypeScript ed esegue i test con node:test
```

## Struttura

```
src/
├── db.ts             # MemoDB: API pubblica
├── types.ts          # Memory, MemoryKind, Link, MemoryFilter, RecallResult
├── scoring.ts        # punteggio di richiamo, recenza, curva dell'oblio
├── embeddings.ts     # HashingEmbedder, CallableEmbedder
├── blake2b.ts        # BLAKE2b in puro JS (compatibilità con Python)
├── vectors.ts        # indice vettoriale
├── consolidation.ts  # clustering e riassunto
├── working.ts        # memoria di lavoro
├── text.ts           # tokenizzazione, normalizzazione
├── cli.ts            # comando `memodb`
└── storage/          # SQLiteBackend (node:sqlite), InMemoryBackend, interfaccia
```
