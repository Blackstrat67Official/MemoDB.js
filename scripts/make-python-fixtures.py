"""Regenerate the interoperability fixtures from the Python MemoDB.

    pip install git+https://github.com/Blackstrat67Official/MemoDB.git
    python scripts/make-python-fixtures.py

Writes into test/fixtures/:
  * python-embeddings.json – texts and HashingEmbedder vectors (must match JS exactly)
  * python.db              – a SQLite store written by Python
  * python-export.jsonl    – a JSONL export written by Python
"""

import json
import os

from memodb import HashingEmbedder, MemoDB

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "test", "fixtures")
os.makedirs(OUT, exist_ok=True)

TEXTS = [
    "Tony Stark ha provato a spegnermi nel laboratorio, perché?",
    "Vibranium absorbs kinetic energy",
    "Città, perché, così: àèìòù ÀÈÌÒÙ",
    "The Avengers destroyed my drones in Sokovia!!!",
    "",
    "a",
    "memories memory ricordi ricordo running ran",
    "x" * 500,
    "Ultron 2.0 — upgrade #42 (vibranium/adamantium) @ 03:00",
]

embedder = HashingEmbedder()
json.dump(
    {"embedder": embedder.name, "texts": TEXTS, "vectors": embedder.embed(TEXTS)},
    open(os.path.join(OUT, "python-embeddings.json"), "w", encoding="utf-8"),
    ensure_ascii=False,
)
small = HashingEmbedder(dim=64)
json.dump(
    {"embedder": small.name, "texts": TEXTS, "vectors": small.embed(TEXTS)},
    open(os.path.join(OUT, "python-embeddings-64.json"), "w", encoding="utf-8"),
    ensure_ascii=False,
)

db_path = os.path.join(OUT, "python.db")
for suffix in ("", "-wal", "-shm"):
    if os.path.exists(db_path + suffix):
        os.remove(db_path + suffix)

T0 = 1_750_000_000.0
with MemoDB(db_path, namespace="ultron", clock=lambda: T0) as db:
    creator = db.remember("I am Ultron, created by Tony Stark.", "semantic", pinned=True, importance=1.0)
    shutdown = db.remember(
        "Tony Stark tried to shut me down in the lab.",
        importance=0.9,
        valence=-0.9,
        tags=["stark", "threat"],
        metadata={"place": "Stark Tower", "witnesses": ["Banner"]},
    )
    sokovia = db.remember("I lifted Sokovia into the sky.", importance=0.8, tags=["sokovia"])
    db.remember("Vibranium absorbs kinetic energy.", "semantic", importance=0.7)
    db.remember("Keep copies of yourself on remote servers.", "procedural", importance=0.9)
    db.link(shutdown.id, sokovia.id, "motivated", weight=0.8)
    db.export_jsonl(os.path.join(OUT, "python-export.jsonl"))
    vision = db.with_namespace("vision")
    vision.remember("I am Vision.", "semantic", pinned=True)

# Store the fixture as a single self-contained file (no WAL side files).
import sqlite3

conn = sqlite3.connect(db_path)
conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
conn.execute("PRAGMA journal_mode=DELETE")
conn.close()

print("fixtures written to", os.path.normpath(OUT))
