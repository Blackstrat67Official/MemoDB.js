import assert from "node:assert/strict";
import { test } from "node:test";

import {
  HashingEmbedder,
  VectorIndex,
  WorkingMemory,
  blake2b,
  createMemory,
  keywordTerms,
  memoryFromRecord,
  memoryToRecord,
  normalize,
  pack,
  tokenize,
  unpack,
} from "../dist/index.js";

const hex = (b) => Buffer.from(b).toString("hex");
const enc = new TextEncoder();

test("blake2b matches known test vectors", () => {
  // RFC 7693 Appendix A: BLAKE2b-512("abc")
  assert.equal(
    hex(blake2b(enc.encode("abc"))),
    "ba80a53f981c4d0d6a2797b69f12f6e94c212f14685ac4b74b12bb6fdbffa2d1" +
      "7d87c5392aab792dc252d5de4533cc9518d38aa8dbf1925ab92386edd4009923",
  );
  // values from Python's hashlib.blake2b
  assert.equal(hex(blake2b(enc.encode("abc"), 8)), "d8bb14d833d59559");
  assert.equal(hex(blake2b(new Uint8Array(0), 64)).slice(0, 32), "786a02f742015903c6c6fd852552d272");
  assert.equal(
    hex(blake2b(new Uint8Array(300).fill(7), 32)),
    "0191c3eb5a6d2128509033fab49cb00a21416257a4c104cff5ee37d156e04db2",
  );
  // exactly one and two full blocks
  assert.equal(blake2b(new Uint8Array(128), 16).length, 16);
  assert.notEqual(hex(blake2b(new Uint8Array(128))), hex(blake2b(new Uint8Array(256))));
  assert.throws(() => blake2b(new Uint8Array(1), 65));
});

test("text utilities", () => {
  assert.equal(normalize("Perché CITTÀ"), "perche citta");
  assert.deepEqual(tokenize("The robots of the city"), ["robots", "city"]);
  assert.ok(keywordTerms("ricordi").has("ricord"));
});

test("hashing embedder is deterministic and normalized", () => {
  const e = new HashingEmbedder({ dim: 128 });
  const [a, b, c] = e.embed(["Ultron wants peace", "Ultron wants peace", "bananas are yellow"]);
  assert.deepEqual(a, b);
  assert.ok(Math.abs(a.reduce((s, x) => s + x * x, 0) - 1) < 1e-9);
  const sim = (x, y) => x.reduce((s, v, i) => s + v * y[i], 0);
  assert.ok(sim(a, b) > 0.99);
  assert.ok(sim(a, c) < 0.3);
  assert.deepEqual(e.embed([""])[0], new Array(128).fill(0));
  assert.throws(() => new HashingEmbedder({ dim: 4 }));
});

test("pack/unpack roundtrip", () => {
  assert.deepEqual(unpack(pack([0.5, -1.25, 3])), [0.5, -1.25, 3]);
  const buf = new Uint8Array(13);
  buf.set(pack([1.5, 2.5, -4]), 1); // unaligned view
  assert.deepEqual(unpack(buf.subarray(1)), [1.5, 2.5, -4]);
});

test("vector index", () => {
  const idx = new VectorIndex(2);
  idx.add("a", [1, 0]);
  idx.add("b", [0, 1]);
  idx.add("c", [0.7071, 0.7071]);
  assert.equal(idx.size, 3);
  assert.ok(idx.has("b"));
  assert.deepEqual(
    idx.search([1, 0], 2).map(([id]) => id),
    ["a", "c"],
  );
  assert.equal(idx.search([1, 0], 5, new Set(["b"]))[0][0], "b");
  idx.remove("a");
  assert.ok(!idx.has("a"));
  assert.equal(idx.size, 2);
  assert.equal(idx.search([1, 0], 1)[0][0], "c");
  idx.add("c", [0, 1]);
  assert.deepEqual(idx.get("c"), [0, 1]);
  assert.throws(() => idx.add("x", [1]));
});

test("working memory", () => {
  const wm = new WorkingMemory(2);
  const m = createMemory({ content: "the mind stone" });
  wm.add("note one");
  wm.add(m);
  wm.add("note one");
  assert.deepEqual(
    wm.items.map((i) => i.content),
    ["the mind stone", "note one"],
  );
  wm.add("note two");
  assert.deepEqual(
    [...wm].map((i) => i.content),
    ["note one", "note two"],
  );
  assert.deepEqual(wm.memoryIds(), []);
  assert.equal(wm.render(), "- note one\n- note two");
  wm.clear();
  assert.equal(wm.size, 0);
  assert.throws(() => new WorkingMemory(0));
  assert.throws(() => wm.add("  "));
});

test("record roundtrip uses Python field names", () => {
  const m = createMemory({ content: "x", kind: "procedural", tags: ["A"], metadata: { k: 1 } });
  const rec = memoryToRecord(m);
  assert.equal(rec.kind, "procedural");
  assert.ok("created_at" in rec && "access_count" in rec && !("embedding" in rec));
  const back = memoryFromRecord({ ...rec, unknown: 1 });
  assert.equal(back.id, m.id);
  assert.equal(back.createdAt, m.createdAt);
});
