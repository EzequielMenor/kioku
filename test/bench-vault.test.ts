import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { generateVault } from "../scripts/bench/vault.ts";
import { Index } from "../src/core/index.ts";
import { Vault } from "../src/core/vault.ts";
import { tmpVault } from "./helpers.ts";

test("la bóveda del banco es reproducible y Kioku la entiende", async () => {
  const a = tmpVault(), b = tmpVault();
  try {
    const opts = { notes: 300, seed: 7, today: "2026-12-23" };
    const first = generateVault(a.root, opts);
    const second = generateVault(b.root, opts);
    assert.deepEqual(first, second);
    assert.equal(first.notes, 300);
    for (const rel of first.editable.slice(0, 20)) {
      assert.equal(readFileSync(path.join(a.root, rel), "utf8"), readFileSync(path.join(b.root, rel), "utf8"));
    }
    const index = new Index(":memory:");
    await index.sync(new Vault(a.root));
    assert.equal(index.count(), 300);
    assert.ok(index.tasks().some((t) => t.projectPath), "hay tareas enlazadas a proyectos");
    assert.ok(index.graph().edges.length > 100, "hay enlaces resueltos");
    assert.equal(index.listNotes({ type: "block" }).length, first.counts.block);
  } finally { a.cleanup(); b.cleanup(); }
});
