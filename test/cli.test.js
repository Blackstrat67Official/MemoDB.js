import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { main } from "../dist/cli.js";
import { tempDir } from "./helpers.js";

async function run(...args) {
  let out = "";
  const code = await main(args, (s) => (out += s));
  assert.equal(code, 0);
  return out;
}

test("CLI flow", async () => {
  const dir = tempDir();
  const db = join(dir, "cli.db");
  const id = (await run("--db", db, "add", "I am Ultron, built by Stark", "-i", "0.9", "-t", "origin")).trim();
  await run("--db", db, "add", "Protect the world", "-k", "semantic", "--pin");
  const other = (await run("--db", db, "add", "Stark made the Iron Legion")).trim();

  assert.match(await run("--db", db, "recall", "who built me?"), /I am Ultron/);
  const data = JSON.parse(await run("--db", db, "--json", "recall", "Stark", "-k", "1"));
  assert.equal(data.length, 1);
  assert.ok("score" in data[0]);

  assert.match(await run("--db", db, "list"), /Protect the world/);
  await run("--db", db, "link", id.slice(0, 8), other.slice(0, 8), "-r", "related");
  const shown = JSON.parse(await run("--db", db, "--json", "show", id.slice(0, 10)));
  assert.equal(shown.links[0].relation, "related");

  assert.match(await run("--db", db, "context", "Stark"), /Core directives/);
  assert.equal(JSON.parse(await run("--db", db, "--json", "stats")).count, 3);

  const dump = join(dir, "dump.jsonl");
  await run("--db", db, "export", dump);
  await run("--db", join(dir, "copy.db"), "import", dump);
  assert.equal(JSON.parse(await run("--db", join(dir, "copy.db"), "--json", "stats")).count, 3);

  assert.match(await run("--db", db, "forget", "--dry-run"), /would forget 0/);
  assert.match(await run("--db", db, "dedupe"), /merged 0/);
  assert.match(await run("--db", db, "consolidate"), /nothing to consolidate/);
  assert.match(await run("--db", db, "delete", other), /deleted 1/);
  assert.match(await run("--help"), /Usage: memodb/);
});

test("CLI binary runs as a process and reports errors", () => {
  const bin = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const db = join(tempDir(), "p.db");
  const out = execFileSync(process.execPath, [bin, "--db", db, "add", "hello from the shell"], { encoding: "utf8" });
  assert.match(out.trim(), /^[0-9a-f]{32}$/);
  assert.throws(
    () => execFileSync(process.execPath, [bin, "--db", db, "show", "zzzz"], { encoding: "utf8", stdio: "pipe" }),
    /unknown memory id/,
  );
});
