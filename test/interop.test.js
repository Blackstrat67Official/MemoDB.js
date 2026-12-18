// Compatibility with the Python MemoDB: same vectors, same SQLite files, same JSONL dumps.
// Fixtures are produced by scripts/make-python-fixtures.py.

import assert from "node:assert/strict";
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { HashingEmbedder, MemoDB } from "../dist/index.js";
import { tempDir } from "./helpers.js";

const fixture = (name) => new URL(`./fixtures/${name}`, import.meta.url);

for (const file of ["python-embeddings.json", "python-embeddings-64.json"]) {
  test(`HashingEmbedder reproduces Python vectors (${file})`, () => {
    const data = JSON.parse(readFileSync(fixture(file), "utf8"));
    const dim = data.vectors[0].length;
    const e = new HashingEmbedder({ dim });
    assert.equal(e.name, data.embedder);
    const ours = e.embed(data.texts);
    data.texts.forEach((text, i) => {
      for (let j = 0; j < dim; j++) {
        assert.ok(
          Math.abs(ours[i][j] - data.vectors[i][j]) < 1e-12,
          `text ${JSON.stringify(text.slice(0, 30))} differs at ${j}: ${ours[i][j]} vs ${data.vectors[i][j]}`,
        );
      }
    });
  });
}

test("opens a SQLite database written by Python", async () => {
  const path = join(tempDir(), "python.db");
  copyFileSync(fixture("python.db"), path);
  const db = await MemoDB.open(path, { namespace: "ultron", clock: () => 1_750_000_000 });
  assert.equal(await db.count(), 5);
  const hits = await db.recall("who tried to shut me down?", { k: 2, reinforce: false });
  assert.equal(hits[0].memory.content, "Tony Stark tried to shut me down in the lab.");
  const m = hits[0].memory;
  assert.deepEqual(m.tags, ["stark", "threat"]);
  assert.deepEqual(m.metadata, { place: "Stark Tower", witnesses: ["Banner"] });
  assert.equal(m.importance, 0.9);
  assert.equal(m.valence, -0.9);
  const related = await db.related(m.id);
  assert.equal(related[0].memory.content, "I lifted Sokovia into the sky.");
  assert.equal((await db.links(m.id))[0].weight, 0.8);
  const pinned = await db.all({ pinned: true });
  assert.deepEqual(
    pinned.map((p) => p.content),
    ["I am Ultron, created by Tony Stark."],
  );
  assert.deepEqual(await db.backend.namespaces(), ["ultron", "vision"]);
  // and JS can keep writing to it
  await db.remember("Written from JavaScript", { tags: ["js"] });
  assert.equal(await db.count(), 6);
  await db.close();
});

test("imports a JSONL dump written by Python", async () => {
  const db = await MemoDB.open(null, { namespace: "copy" });
  assert.equal(await db.importJSONL(readFileSync(fixture("python-export.jsonl"), "utf8")), 5);
  const hit = (await db.recall("Sokovia sky", { k: 1 }))[0];
  assert.equal(hit.memory.content, "I lifted Sokovia into the sky.");
  assert.equal((await db.related(hit.memory.id))[0].memory.content, "Tony Stark tried to shut me down in the lab.");
  assert.equal(hit.memory.createdAt, 1_750_000_000);
});

test("JSONL written by JS has the Python layout", async () => {
  const db = await MemoDB.open(null, { namespace: "ultron", clock: () => 1 });
  const a = await db.remember("one", { tags: ["t"] });
  const b = await db.remember("two");
  await db.link(a.id, b.id, "next");
  const lines = (await db.exportJSONL()).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(Object.keys(lines[0]), ["type", "format", "version", "namespace", "embedder", "exported_at"]);
  assert.deepEqual(Object.keys(lines[1]).sort(), [
    "access_count",
    "content",
    "created_at",
    "id",
    "importance",
    "kind",
    "last_accessed_at",
    "metadata",
    "namespace",
    "pinned",
    "source",
    "tags",
    "type",
    "valence",
  ]);
  assert.deepEqual(lines[3], { type: "link", source_id: a.id, target_id: b.id, relation: "next", weight: 1, created_at: 1 });
});
