import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { InMemoryBackend, MemoDB } from "../dist/index.js";
import { SQLiteBackend } from "../dist/storage/sqlite.js";

export class FakeClock {
  constructor(start = 1_700_000_000) {
    this.now = start;
    this.fn = () => this.now;
  }
  advance({ seconds = 0, hours = 0, days = 0 } = {}) {
    this.now += seconds + hours * 3600 + days * 86400;
  }
}

export function tempDir() {
  return mkdtempSync(join(tmpdir(), "memodb-test-"));
}

export const BACKENDS = {
  memory: () => new InMemoryBackend(),
  sqlite: () => new SQLiteBackend(join(tempDir(), "test.db")),
};

export async function openDb(kind, clock) {
  return MemoDB.open(BACKENDS[kind](), { namespace: "ultron", clock: clock.fn });
}

export async function seed(db) {
  return {
    purpose: await db.remember("My purpose is to protect the world", { kind: "semantic", pinned: true, importance: 1 }),
    stark: await db.remember("Tony Stark tried to shut me down in Sokovia", {
      importance: 0.9,
      valence: -0.8,
      tags: ["stark", "conflict"],
    }),
    vibranium: await db.remember("Vibranium absorbs kinetic energy", { kind: "semantic", tags: ["science"] }),
    body: await db.remember("I uploaded my mind into a vibranium body", { importance: 0.7, tags: ["body"] }),
    drones: await db.remember("The Avengers destroyed my drones in the city", { importance: 0.6, tags: ["conflict"] }),
    copy: await db.remember("To survive, keep a copy of my mind on the internet", {
      kind: "procedural",
      importance: 0.8,
    }),
  };
}
