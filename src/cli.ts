#!/usr/bin/env node
/** Command-line interface: `memodb --db ultron.db recall "who am I?"`. Same commands as the Python CLI. */

import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { MemoDB } from "./db.js";
import { MEMORY_KINDS, memoryToRecord, type Memory } from "./types.js";
import { VERSION } from "./index.js";

// node:sqlite prints an ExperimentalWarning on some Node versions; keep CLI output clean.
const emitWarning = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: any[]) => {
  const text = typeof warning === "string" ? warning : warning?.message;
  const type = typeof rest[0] === "string" ? rest[0] : rest[0]?.type;
  if (type === "ExperimentalWarning" && /sqlite/i.test(String(text))) return;
  return (emitWarning as any)(warning, ...rest);
}) as typeof process.emitWarning;

const HELP = `memodb ${VERSION} – long-term memory database for AI agents

Usage: memodb [--db FILE] [-n NAMESPACE] [--json] <command> [options]

Commands:
  add <content>        store a memory
                         -k/--kind ${MEMORY_KINDS.join("|")}  -i/--importance N  -v/--valence N
                         -t/--tags a,b  -s/--source S  --pin
  recall <query>       search memories       -k N  --kind K  -t/--tags a,b  --no-reinforce
  list                 recent memories       -l/--limit N  --kind K
  show <id>            one memory and its links (ids may be prefixes)
  delete <id...>       delete memories
  link <src> <dst>     associate memories    -r/--relation R
  forget               drop faded memories   --threshold N  --dry-run
  consolidate          summarize similar episodes  --threshold N  --min-size N
  dedupe               merge near-duplicates --threshold N
  context [query]      prompt-ready memory block  -k N  --max-chars N
  stats                statistics
  export <file|->      export JSON Lines     --embeddings
  import <file|->      import JSON Lines

Global options:
  --db FILE            SQLite file (default: memodb.db)
  -n, --namespace NS   agent namespace (default: default)
  --json               machine-readable output
  -h, --help / --version`;

function fmtTime(ts: number | null): string {
  if (!ts) return "-";
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

class CliError extends Error {}

async function resolve(db: MemoDB, prefix: string): Promise<Memory> {
  const exact = await db.get(prefix);
  if (exact) return exact;
  const matches = (await db.all()).filter((m) => m.id.startsWith(prefix));
  if (matches.length === 1) return matches[0];
  throw new CliError(`${matches.length ? "ambiguous" : "unknown"} memory id ${JSON.stringify(prefix)}`);
}

export async function main(argv: string[] = process.argv.slice(2), out: (s: string) => void = (s) => process.stdout.write(s)): Promise<number> {
  const { values: v, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      db: { type: "string", default: "memodb.db" },
      namespace: { type: "string", short: "n", default: "default" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean" },
      kind: { type: "string", short: "k", multiple: true },
      importance: { type: "string", short: "i" },
      valence: { type: "string", short: "v" },
      tags: { type: "string", short: "t" },
      source: { type: "string", short: "s" },
      pin: { type: "boolean" },
      "no-reinforce": { type: "boolean" },
      limit: { type: "string", short: "l" },
      relation: { type: "string", short: "r" },
      threshold: { type: "string" },
      "dry-run": { type: "boolean" },
      "min-size": { type: "string" },
      "max-chars": { type: "string" },
      embeddings: { type: "boolean" },
    },
  });
  if (v.version) {
    out(`memodb ${VERSION}\n`);
    return 0;
  }
  const [command, ...args] = positionals;
  if (v.help || !command) {
    out(HELP + "\n");
    return command || v.help ? 0 : 2;
  }
  const num = (s: string | undefined, d: number) => (s === undefined ? d : Number(s));
  // `-k` is the kind for `add`, but the result count for recall/context (like the Python CLI).
  const kinds = v.kind ?? [];
  const numericK = kinds.find((k) => /^\d+$/.test(k));
  const kindList = kinds.filter((k) => !/^\d+$/.test(k));
  const emit = (obj: unknown, text: string) => out((v.json ? JSON.stringify(obj, null, 2) : text) + "\n");

  const db = await MemoDB.open(v.db!, { namespace: v.namespace });
  try {
    switch (command) {
      case "add": {
        if (!args[0]) throw new CliError("add needs the memory content");
        const m = await db.remember(args[0], {
          kind: kindList[0] ?? "episodic",
          importance: num(v.importance, 0.5),
          valence: num(v.valence, 0),
          tags: v.tags ?? null,
          source: v.source ?? null,
          pinned: Boolean(v.pin),
        });
        emit(memoryToRecord(m), m.id);
        break;
      }
      case "recall": {
        if (!args[0]) throw new CliError("recall needs a query");
        const hits = await db.recall(args[0], {
          k: num(numericK, 5),
          kinds: kindList.length ? kindList : null,
          tags: v.tags || null,
          reinforce: !v["no-reinforce"],
        });
        emit(
          hits.map((h) => ({ score: h.score, ...memoryToRecord(h.memory) })),
          hits.map((h) => `${h.score.toFixed(3)}  ${h.memory.id.slice(0, 8)}  [${h.memory.kind}] ${h.memory.content}`).join("\n") ||
            "(no memories found)",
        );
        break;
      }
      case "list": {
        const items = await db.recent(num(v.limit, 20), kindList.length ? kindList : null);
        emit(
          items.map((m) => memoryToRecord(m)),
          items
            .map((m) => `${m.id.slice(0, 8)}  ${fmtTime(m.createdAt)}  [${m.kind}]${m.pinned ? " *" : ""} ${m.content}`)
            .join("\n") || "(empty)",
        );
        break;
      }
      case "show": {
        const m = await resolve(db, args[0] ?? "");
        const data = { ...memoryToRecord(m), retention: await db.retention(m), links: await db.links(m.id) };
        emit(
          data,
          Object.entries(data)
            .map(([k, val]) => `${k.padStart(17)}: ${typeof val === "object" ? JSON.stringify(val) : val}`)
            .join("\n"),
        );
        break;
      }
      case "delete": {
        const ids: string[] = [];
        for (const a of args) ids.push((await resolve(db, a)).id);
        const n = await db.delete(ids);
        emit({ deleted: n }, `deleted ${n}`);
        break;
      }
      case "link": {
        const src = await resolve(db, args[0] ?? "");
        const dst = await resolve(db, args[1] ?? "");
        const link = await db.link(src.id, dst.id, v.relation ?? "related");
        emit(link, `${link.sourceId.slice(0, 8)} --${link.relation}--> ${link.targetId.slice(0, 8)}`);
        break;
      }
      case "forget": {
        const gone = await db.forget(num(v.threshold, 0.05), { dryRun: Boolean(v["dry-run"]) });
        emit(gone.map((m) => memoryToRecord(m)), `${v["dry-run"] ? "would forget" : "forgot"} ${gone.length} memories`);
        break;
      }
      case "consolidate": {
        const created = await db.consolidate(undefined, {
          threshold: num(v.threshold, 0.55),
          minClusterSize: num(v["min-size"], 3),
        });
        emit(created.map((m) => memoryToRecord(m)), created.map((m) => m.content).join("\n") || "nothing to consolidate");
        break;
      }
      case "dedupe": {
        const n = await db.deduplicate(num(v.threshold, 0.95));
        emit({ merged: n }, `merged ${n} duplicates`);
        break;
      }
      case "context": {
        const text = await db.context(args[0] ?? null, { k: num(numericK, 5), maxChars: num(v["max-chars"], 2000) });
        emit({ context: text }, text);
        break;
      }
      case "stats": {
        const s = await db.stats();
        const shown = { ...s, oldest: fmtTime(s.oldest), newest: fmtTime(s.newest) };
        emit(
          shown,
          Object.entries(shown)
            .map(([k, val]) => `${k.padStart(15)}: ${typeof val === "object" ? JSON.stringify(val) : val}`)
            .join("\n"),
        );
        break;
      }
      case "export": {
        if (!args[0]) throw new CliError("export needs a file path or '-'");
        if (args[0] === "-") out(await db.exportJSONL({ includeEmbeddings: Boolean(v.embeddings) }));
        else {
          const n = await db.exportToFile(args[0], { includeEmbeddings: Boolean(v.embeddings) });
          emit({ exported: n }, `exported ${n} memories to ${args[0]}`);
        }
        break;
      }
      case "import": {
        if (!args[0]) throw new CliError("import needs a file path or '-'");
        const text = args[0] === "-" ? readFileSync(0, "utf8") : readFileSync(args[0], "utf8");
        const n = await db.importJSONL(text);
        emit({ imported: n }, `imported ${n} memories`);
        break;
      }
      default:
        throw new CliError(`unknown command ${JSON.stringify(command)} (see memodb --help)`);
    }
  } finally {
    await db.close();
  }
  return 0;
}

const invokedDirectly = (() => {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`memodb: ${err instanceof CliError ? err.message : err?.stack ?? err}\n`);
      process.exit(1);
    },
  );
}
