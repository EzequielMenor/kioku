import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync, truncateSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { exportVault, restoreVault, compressTarFile } from "../src/core/portability.ts";
import { tmpVault } from "./helpers.ts";

test("export: incluye la memoria de Hermes pero no credenciales, cachés ni logs", async () => {
  const v = tmpVault({
    "Notas/A.md": "hola\n",
    ".kioku/hermes/memories/USER.md": "Prefiere respuestas breves.",
    ".kioku/hermes/SOUL.md": "# soul",
    ".kioku/hermes/auth.json": "{\"token\":\"SECRETO\"}",
    ".kioku/hermes/auth.lock": "",
    ".kioku/hermes/logs/agent.log": "ruido",
    ".kioku/hermes/cache/x.bin": "ruido",
    ".kioku/hermes-mobile/abc/memories/USER.md": "Preferencia móvil",
    ".kioku/hermes-mobile/abc/auth.json": "{\"token\":\"SECRETO\"}",
    ".kioku/hermes-mobile/abc/.env": "OPENAI_API_KEY=SECRETO",
    ".kioku/hermes-mobile/abc/config.yaml": "KIOKU_TOKEN: SECRETO",
    ".kioku/hermes-mobile/abc/logs/agent.log": "ruido",
    ".kioku/hermes/.env": "OPENAI_API_KEY=SECRETO",
    ".kioku/hermes/config.yaml": "KIOKU_TOKEN: SECRETO",
  });
  const out = mkdtempSync(path.join(tmpdir(), "kioku-exp-"));
  try {
    const archive = path.join(out, "b.tar.gz");
    exportVault(v.root, archive);
    const dest = path.join(out, "restaurado");
    await restoreVault(archive, dest);
    const root = path.join(dest, path.basename(v.root));
    const at = (rel: string) => existsSync(path.join(existsSync(path.join(dest, "Notas")) ? dest : root, rel));
    assert.ok(at("Notas/A.md"));
    assert.ok(at(".kioku/hermes/memories/USER.md"));
    assert.ok(at(".kioku/hermes-mobile/abc/memories/USER.md"));
    for (const rel of [".kioku/hermes/.env", ".kioku/hermes/config.yaml", ".kioku/hermes-mobile/abc/auth.json", ".kioku/hermes-mobile/abc/.env", ".kioku/hermes-mobile/abc/config.yaml", ".kioku/hermes-mobile/abc/logs/agent.log"]) assert.ok(!at(rel), rel);
    assert.ok(!at(".kioku/hermes/auth.json"), "las credenciales no viajan en backups");
    assert.ok(!at(".kioku/hermes/auth.lock"));
    assert.ok(!at(".kioku/hermes/logs/agent.log"));
    assert.ok(!at(".kioku/hermes/cache/x.bin"));
    assert.equal(readFileSync(path.join(existsSync(path.join(dest, "Notas")) ? dest : root, ".kioku/hermes/memories/USER.md"), "utf8"), "Prefiere respuestas breves.");
  } finally { v.cleanup(); rmSync(out, { recursive: true, force: true }); }
});

test("export: incluye una instantánea consistente de memory.db hecha con VACUUM INTO y restaura sus recuerdos", async () => {
  const { Kioku } = await import("../src/core/kioku.ts");
  const { statSync } = await import("node:fs");
  const v = tmpVault({ "Notas/A.md": "hola\n" });
  const out = mkdtempSync(path.join(tmpdir(), "kioku-exp-mem-"));
  const j = await Kioku.open({ root: v.root });
  try {
    j.memory.remember({ section: "Sobre ti", text: "Es celíaco", essential: true });
    j.memory.remember({ section: "Contexto", text: "Tiene un perro llamado Otto" });
    const archive = path.join(out, "backup.tar.gz");
    // Exportamos con el vault/memory.db abierto en el daemon.
    exportVault(v.root, archive);
    j.close();

    const dest = path.join(out, "restaurado");
    await restoreVault(archive, dest);
    assert.equal(statSync(path.join(dest, ".kioku", "memory.db")).mode & 0o777, 0o600);
    const j2 = await Kioku.open({ root: dest });
    try {
      const items = j2.memory.list().items;
      assert.equal(items.length, 2);
      assert.ok(items.some((x) => x.text === "Es celíaco" && x.essential));
      assert.ok(items.some((x) => x.text === "Tiene un perro llamado Otto" && !x.essential));
      assert.equal(j2.memory.recall({ query: "Otto" }).length, 1);
    } finally { j2.close(); }
  } finally {
    try { j.close(); } catch { /* ya cerrada */ }
    v.cleanup();
    rmSync(out, { recursive: true, force: true });
  }
});

test("TDD punto 3b: exportVault con memory.db dañado no rompe ni lo omite y avisa", async () => {
  const v = tmpVault({ "Notas/A.md": "hola\n" });
  const out = mkdtempSync(path.join(tmpdir(), "kioku-exp-badmem-"));
  try {
    mkdirSync(path.join(v.root, ".kioku"), { recursive: true });
    const bad = Buffer.from("memory db dañado");
    writeFileSync(path.join(v.root, ".kioku", "memory.db"), bad, { mode: 0o600 });

    const archive = path.join(out, "backup.tar.gz");
    const res = exportVault(v.root, archive) as { bytes: number; warnings?: string[] };
    assert.ok(Array.isArray(res.warnings) && res.warnings.length > 0, "devuelve aviso claro");
    assert.match(res.warnings.join("\n"), /memory\.db/i);

    const dest = path.join(out, "restaurado");
    await restoreVault(archive, dest);
    assert.deepEqual(readFileSync(path.join(dest, ".kioku", "memory.db")), bad, "conserva el memory.db dañado en la copia");
    assert.equal(readFileSync(path.join(dest, "Notas/A.md"), "utf8"), "hola\n");
  } finally {
    v.cleanup();
    rmSync(out, { recursive: true, force: true });
  }
});

test("TDD punto 4: compressTarFile comprime ficheros > 2 GiB sin cargarlos enteros en memoria", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kioku-big-tar-"));
  try {
    const bigTar = path.join(dir, "huge.tar");
    const outGz = path.join(dir, "huge.tar.gz");
    // Archivo disperso > 2 GiB (0 bytes reales en disco, supera buffer.constants.MAX_LENGTH de readFileSync).
    writeFileSync(bigTar, "");
    truncateSync(bigTar, 2 * 1024 ** 3 + 4096);

    compressTarFile(bigTar, outGz);
    assert.ok(statSync(outGz).size > 0);
    const chk = spawnSync("gzip", ["-t", outGz], { encoding: "utf8" });
    assert.equal(chk.status, 0, chk.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
