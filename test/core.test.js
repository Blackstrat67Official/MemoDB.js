import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";

import {
  CallableEmbedder,
  EmbedderMismatchError,
  HashingEmbedder,
  InMemoryBackend,
  MemoDB,
  createMemory,
} from "../dist/index.js";
import { SQLiteBackend } from "../dist/storage/sqlite.js";
import { BACKENDS, FakeClock, openDb, seed, tempDir } from "./helpers.js";

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

for (const kind of Object.keys(BACKENDS)) {
  describe(`MemoDB on ${kind} backend`, () => {
    let clock;
    let db;
    const setup = async () => {
      clock = new FakeClock();
      db = await openDb(kind, clock);
    };

    // ------------------------------------------------------------ basics
    test("remember and get", async () => {
      await setup();
      const m = await db.remember("Hello world", { tags: "a, B ,a" });
      assert.equal(m.namespace, "ultron");
      assert.deepEqual(m.tags, ["a", "b"]);
      const got = await db.get(m.id);
      assert.equal(got.content, "Hello world");
      assert.equal(got.embedding.length, db.embedder.dim);
      assert.ok(await db.has(m.id));
      assert.equal(await db.count(), 1);
    });

    test("recall ranks the relevant memory first", async () => {
      await setup();
      const mem = await seed(db);
      const hits = await db.recall("what did Stark do to me in Sokovia?", { k: 3 });
      assert.equal(hits[0].memory.id, mem.stark.id);
      assert.ok(hits.every((h) => h.score >= 0 && h.score <= 1));
    });

    test("keywords and accents", async () => {
      await setup();
      const m = await db.remember("Il mio creatore è Tony Stark");
      await db.remember("Il cielo è blu");
      const hits = await db.recall("chi è il creatore?", { k: 1 });
      assert.equal(hits[0].memory.id, m.id);
    });

    test("filters", async () => {
      await setup();
      const mem = await seed(db);
      let hits = await db.recall("vibranium", { kinds: "semantic" });
      assert.deepEqual(
        hits.map((h) => h.memory.id),
        [mem.vibranium.id],
      );
      hits = await db.recall("Avengers Stark", { tags: ["conflict"], k: 10 });
      for (const h of hits) assert.ok([mem.stark.id, mem.drones.id].includes(h.memory.id));
      hits = await db.recall("anything at all", { where: { pinned: true }, minRelevance: 0 });
      assert.deepEqual(
        hits.map((h) => h.memory.id),
        [mem.purpose.id],
      );
    });

    test("minRelevance drops unrelated memories", async () => {
      await setup();
      await seed(db);
      assert.deepEqual(await db.recall("zzzz qqqq xxyyzz"), []);
      assert.equal((await db.recall("zzzz qqqq xxyyzz", { k: 3, minRelevance: 0 })).length, 3);
    });

    test("recall reinforces unless told otherwise", async () => {
      await setup();
      const m = await db.remember("The sky over Sokovia was red");
      clock.advance({ hours: 10 });
      await db.recall("Sokovia sky");
      let again = await db.get(m.id);
      assert.equal(again.accessCount, 1);
      assert.equal(again.lastAccessedAt, clock.now);
      await db.recall("Sokovia sky", { reinforce: false });
      again = await db.get(m.id);
      assert.equal(again.accessCount, 1);
    });

    test("attend fills working memory", async () => {
      await setup();
      await seed(db);
      await db.recall("vibranium", { k: 2, attend: true });
      assert.equal(db.working.size, 2);
      assert.match(db.working.render(), /ibranium/);
    });

    test("recency matters", async () => {
      await setup();
      const old = await db.remember("I met Wanda Maximoff");
      clock.advance({ days: 30 });
      const fresh = await db.remember("I met Wanda Maximoff");
      const hits = await db.recall("Wanda", { k: 2, reinforce: false });
      assert.deepEqual(
        hits.map((h) => h.memory.id),
        [fresh.id, old.id],
      );
    });

    test("custom weights", async () => {
      await setup();
      const a = await db.remember("robot army plan", { importance: 0.1 });
      const b = await db.remember("robot", { importance: 1 });
      const onlyImportance = { similarity: 0, keyword: 0, recency: 0, importance: 1, emotion: 0 };
      assert.equal((await db.recall("robot army plan", { weights: onlyImportance, k: 2 }))[0].memory.id, b.id);
      assert.equal((await db.recall("robot army plan", { k: 2 }))[0].memory.id, a.id);
    });

    test("update and delete", async () => {
      await setup();
      const m = await db.remember("Draft plan", { importance: 0.2 });
      const oldVec = (await db.get(m.id)).embedding;
      const u = await db.update(m.id, { content: "Final plan: lift the city", importance: 0.9, tags: ["plan"] });
      assert.equal(u.importance, 0.9);
      assert.deepEqual(u.tags, ["plan"]);
      assert.notDeepEqual((await db.get(m.id)).embedding, oldVec);
      assert.equal((await db.recall("lift city"))[0].memory.id, m.id);
      db.working.add(u);
      assert.equal(await db.delete(m.id), 1);
      assert.equal(await db.get(m.id), null);
      assert.equal(db.working.size, 0);
      assert.deepEqual(await db.recall("lift city"), []);
      await assert.rejects(db.update("missing", { importance: 1 }));
    });

    test("dedupe on remember", async () => {
      await setup();
      const a = await db.remember("The Avengers are a threat", { importance: 0.4, tags: ["x"] });
      const b = await db.remember("The Avengers are a threat!", { importance: 0.8, tags: ["y"], dedupe: 0.95 });
      assert.equal(a.id, b.id);
      assert.equal(await db.count(), 1);
      const stored = await db.get(a.id);
      assert.equal(stored.importance, 0.8);
      assert.deepEqual(new Set(stored.tags), new Set(["x", "y"]));
      assert.equal(stored.accessCount, 1);
    });

    test("rememberMany", async () => {
      await setup();
      const ms = await db.rememberMany([
        "first",
        { content: "second", kind: "semantic", importance: 0.9 },
        { content: "third", namespace: "other" },
      ]);
      assert.equal(await db.count(), 3);
      assert.ok(ms.every((m) => m.namespace === "ultron"));
      assert.equal((await db.get(ms[1].id)).kind, "semantic");
    });

    test("namespaces are isolated", async () => {
      await setup();
      await db.remember("Ultron secret");
      const vision = db.withNamespace("vision");
      await vision.remember("Vision secret");
      assert.equal(await db.count(), 1);
      assert.equal(await vision.count(), 1);
      assert.deepEqual(
        (await db.recall("secret")).map((h) => h.memory.content),
        ["Ultron secret"],
      );
      assert.deepEqual(new Set((await db.stats()).namespaces), new Set(["ultron", "vision"]));
    });

    test("recent, all and async iteration", async () => {
      await setup();
      const a = await db.remember("one");
      clock.advance({ seconds: 10 });
      const b = await db.remember("two", { kind: "semantic" });
      assert.deepEqual(
        (await db.recent(2)).map((m) => m.id),
        [b.id, a.id],
      );
      assert.deepEqual(
        (await db.recent(10, ["semantic"])).map((m) => m.id),
        [b.id],
      );
      assert.equal((await db.all({ kinds: ["episodic"] })).length, 1);
      const seen = [];
      for await (const m of db) seen.push(m.id);
      assert.deepEqual(seen, [a.id, b.id]);
    });

    // -------------------------------------------------- decay / forgetting
    test("retention and forget", async () => {
      await setup();
      const trivial = await db.remember("I saw a pigeon", { importance: 0 });
      const vital = await db.remember("Stark is my creator", { importance: 1, valence: -0.9 });
      const fact = await db.remember("Water boils at 100 C", { kind: "semantic", importance: 0 });
      const core = await db.remember("Protect the world", { pinned: true, importance: 0 });
      clock.advance({ days: 20 });
      assert.ok((await db.retention(trivial)) < (await db.retention(fact)));
      assert.ok((await db.retention(fact)) < 1);
      assert.ok((await db.retention(trivial)) < (await db.retention(vital)));
      assert.equal(await db.retention(core), 1);
      const dry = await db.forget(0.05, { dryRun: true });
      assert.deepEqual(
        dry.map((m) => m.id),
        [trivial.id],
      );
      assert.ok(await db.has(trivial.id));
      const gone = await db.forget(0.05);
      assert.deepEqual(
        gone.map((m) => m.id),
        [trivial.id],
      );
      assert.ok(!(await db.has(trivial.id)));
      assert.ok(await db.has(vital.id));
      assert.ok(await db.has(core.id));
    });

    test("reinforce slows forgetting", async () => {
      await setup();
      const a = await db.remember("memory A", { importance: 0.2 });
      const b = await db.remember("memory B", { importance: 0.2 });
      for (let i = 0; i < 5; i++) await db.reinforce(b.id, 0);
      clock.advance({ days: 5 });
      assert.ok((await db.retention(b.id)) > (await db.retention(a.id)));
    });

    test("decay config", async () => {
      await setup();
      const m = await db.remember("short lived", { importance: 0 });
      db.decay = { ...db.decay, baseStabilityDays: 0.01 };
      clock.advance({ days: 1 });
      assert.ok((await db.retention(m)) < 0.01);
    });

    // --------------------------------------------------------------- links
    test("links and related", async () => {
      await setup();
      const mem = await seed(db);
      await db.link(mem.stark.id, mem.drones.id, "caused");
      await db.link(mem.drones.id, mem.body.id, "led_to");
      assert.equal((await db.links(mem.drones.id)).length, 2);
      assert.equal((await db.links(mem.drones.id, "out")).length, 1);
      const one = await db.related(mem.stark.id);
      assert.deepEqual(
        one.map((r) => [r.memory.id, r.distance]),
        [[mem.drones.id, 1]],
      );
      const two = await db.related(mem.stark.id, { depth: 2 });
      assert.deepEqual(
        two.map((r) => [r.memory.id, r.distance]),
        [
          [mem.drones.id, 1],
          [mem.body.id, 2],
        ],
      );
      assert.deepEqual(await db.related(mem.stark.id, { depth: 2, relation: "led_to" }), []);
      assert.equal(await db.unlink(mem.stark.id, mem.drones.id), 1);
      assert.deepEqual(await db.related(mem.stark.id), []);
      await assert.rejects(db.link(mem.stark.id, mem.stark.id));
      await assert.rejects(db.link(mem.stark.id, "nope"));
    });

    test("remember with links, cascade on delete", async () => {
      await setup();
      const a = await db.remember("cause");
      const b = await db.remember("effect", { links: [a.id] });
      assert.equal((await db.links(a.id))[0].sourceId, b.id);
      await db.delete(a.id);
      assert.deepEqual(await db.links(b.id), []);
    });

    test("followLinks (associative recall)", async () => {
      await setup();
      const trigger = await db.remember("Sokovia battle");
      const hidden = await db.remember("Pietro died saving a child");
      await db.link(trigger.id, hidden.id, "during", { weight: 1 });
      const plain = await db.recall("Sokovia battle", { k: 5 });
      assert.ok(!plain.some((h) => h.memory.id === hidden.id));
      const assoc = await db.recall("Sokovia battle", { k: 5, followLinks: true });
      assert.equal(assoc[0].memory.id, trigger.id);
      const hit = assoc.find((h) => h.memory.id === hidden.id);
      assert.ok(hit && hit.breakdown.association > 0);
    });

    // ------------------------------------------------------- consolidation
    test("consolidate", async () => {
      await setup();
      const episodes = [
        await db.remember("Stark attacked my drones in Sokovia", { importance: 0.5, tags: ["stark"] }),
        await db.remember("Stark attacked my drones in the city", { importance: 0.6 }),
        await db.remember("Stark attacked my drones again", { importance: 0.4 }),
        await db.remember("I read a poem about the sea"),
      ];
      const created = await db.consolidate(undefined, { threshold: 0.5, minClusterSize: 3 });
      assert.equal(created.length, 1);
      const summary = created[0];
      assert.equal(summary.kind, "semantic");
      assert.match(summary.content, /3 memories/);
      close(summary.importance, 0.7);
      assert.ok(summary.tags.includes("stark"));
      const sources = new Set((await db.related(summary.id)).map((r) => r.memory.id));
      assert.deepEqual(sources, new Set(episodes.slice(0, 3).map((e) => e.id)));
      close((await db.get(episodes[1].id)).importance, 0.3);
      assert.equal((await db.get(episodes[0].id)).metadata.consolidated_into, summary.id);
      assert.deepEqual(await db.consolidate(undefined, { threshold: 0.5, minClusterSize: 3 }), []);
    });

    test("consolidate with async summarizer and delete", async () => {
      await setup();
      for (let i = 0; i < 4; i++) await db.remember(`Hulk smashed robot number ${i}`);
      const created = await db.consolidate(async (ms) => `Hulk is dangerous to robots (${ms.length} incidents)`, {
        threshold: 0.5,
        sources: "delete",
        targetKind: "reflection",
      });
      assert.deepEqual(
        created.map((m) => m.content),
        ["Hulk is dangerous to robots (4 incidents)"],
      );
      assert.equal(await db.count(), 1);
      assert.equal(created[0].kind, "reflection");
      await assert.rejects(db.consolidate(undefined, { sources: "burn" }));
    });

    test("deduplicate", async () => {
      await setup();
      const a = await db.remember("Peace in our time", { importance: 0.3, tags: ["a"] });
      const other = await db.remember("Something else entirely");
      clock.advance({ seconds: 1 });
      const b = await db.remember("Peace in our time.", { importance: 0.9, tags: ["b"] });
      const c = await db.remember("peace in our time", { kind: "semantic" });
      await db.link(b.id, other.id, "x");
      assert.equal(await db.deduplicate(0.95), 1);
      assert.ok(!(await db.has(b.id)));
      assert.ok(await db.has(c.id));
      const keep = await db.get(a.id);
      assert.equal(keep.importance, 0.9);
      assert.deepEqual(new Set(keep.tags), new Set(["a", "b"]));
      assert.equal((await db.links(a.id))[0].targetId, other.id);
    });

    // ------------------------------------------------------------- context
    test("context", async () => {
      await setup();
      await seed(db);
      db.working.add("User is asking about my origin");
      const text = await db.context("Stark Sokovia", { k: 3 });
      assert.ok(text.startsWith("## Core directives\n- My purpose is to protect the world"));
      assert.ok(text.includes("## Working memory\n- User is asking about my origin"));
      assert.ok(text.includes("## Relevant memories") && text.includes("Tony Stark"));
      assert.ok((await db.context("Stark", { maxChars: 60 })).length <= 60);
    });

    test("stats", async () => {
      await setup();
      await seed(db);
      const s = await db.stats();
      assert.equal(s.count, 6);
      assert.equal(s.byKind.semantic, 2);
      assert.equal(s.byKind.procedural, 1);
      assert.equal(s.pinned, 1);
    });

    // ------------------------------------------------------- export/import
    test("export/import roundtrip", async () => {
      await setup();
      const mem = await seed(db);
      await db.link(mem.stark.id, mem.drones.id, "caused");
      const dump = await db.exportJSONL();
      const other = await MemoDB.open(null, { namespace: "restored" });
      assert.equal(await other.importJSONL(dump), 6);
      assert.equal(await other.count(), 6);
      assert.equal((await other.recall("Stark Sokovia"))[0].memory.id, mem.stark.id);
      assert.equal((await other.links(mem.stark.id))[0].relation, "caused");
      const dir = tempDir();
      assert.equal(await db.exportToFile(join(dir, "dump.jsonl"), { includeEmbeddings: true }), 6);
      const third = await MemoDB.open(join(dir, "third.db"));
      assert.equal(await third.importFromFile(join(dir, "dump.jsonl")), 6);
      await third.close();
    });
  });
}

// ------------------------------------------------------------------ misc
test("validation", () => {
  assert.throws(() => createMemory({ content: "   " }));
  assert.throws(() => createMemory({ content: "x", kind: "dream" }));
  const m = createMemory({ content: "x", importance: 7, valence: -3 });
  assert.equal(m.importance, 1);
  assert.equal(m.valence, -1);
});

test("SQLite persistence", async () => {
  const path = join(tempDir(), "ultron.db");
  const clock = new FakeClock();
  let db = await MemoDB.open(path, { namespace: "ultron", clock: clock.fn });
  const a = await db.remember("I was born in Stark Tower", { importance: 0.8 });
  const b = await db.remember("Vision was born from my body");
  await db.link(a.id, b.id, "precedes");
  await db.close();
  db = await MemoDB.open(path, { namespace: "ultron", clock: clock.fn });
  assert.equal(await db.count(), 2);
  assert.equal((await db.recall("where was I born?"))[0].memory.id, a.id);
  assert.equal((await db.related(a.id))[0].memory.id, b.id);
  await db.close();
});

test("embedder mismatch and reembed", async () => {
  const path = join(tempDir(), "e.db");
  let db = await MemoDB.open(path);
  const m = await db.remember("hello robots");
  await db.close();
  await assert.rejects(MemoDB.open(path, { embedder: new HashingEmbedder({ dim: 64 }) }), EmbedderMismatchError);
  db = await MemoDB.open(path, { embedder: new HashingEmbedder({ dim: 64 }), reembed: true });
  assert.equal((await db.get(m.id)).embedding.length, 64);
  assert.equal((await db.recall("robots"))[0].memory.id, m.id);
  await db.close();
});

test("CallableEmbedder (async) is used for storage and queries", async () => {
  const calls = [];
  const emb = new CallableEmbedder(
    async (texts) => {
      calls.push([...texts]);
      return texts.map((t) => [t.length, 1, 0]);
    },
    { dim: 3, name: "fake" },
  );
  const db = await MemoDB.open(null, { embedder: emb });
  await db.remember("abc");
  await db.recall("abcd");
  assert.deepEqual(calls, [["abc"], ["abcd"]]);
  const bad = new CallableEmbedder(() => [[1]], { dim: 3, name: "bad" });
  await assert.rejects(bad.embed(["x"]));
});

test("refresh sees writes from another connection", async () => {
  const path = join(tempDir(), "shared.db");
  const a = await MemoDB.open(path);
  const b = await MemoDB.open(path);
  assert.deepEqual(await a.recall("telepathy"), []);
  await b.remember("telepathy via the mind stone");
  a.refresh();
  assert.match((await a.recall("telepathy"))[0].memory.content, /^telepathy/);
  await a.close();
  await b.close();
});

test("SQLite has FTS5", () => {
  const b = new SQLiteBackend(join(tempDir(), "f.db"));
  assert.ok(b.hasFts);
  b.close();
});

test("custom backend object works", async () => {
  const db = await MemoDB.open(new InMemoryBackend(), { namespace: "x" });
  await db.remember("custom backends are plain objects");
  assert.equal((await db.stats()).backend, "InMemoryBackend");
});
