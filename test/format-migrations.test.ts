// Formato versionado .kioku/format.json, migraciones idempotentes y copia previa (D-33).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { ensureVaultFormat, FORMAT_VERSION, FormatError, readVaultFormat, type FormatMigration } from "../src/core/format.ts";
import { tmpVault } from "./helpers.ts";

test("formato: una bóveda sin format.json es anterior a la primera versión y se marca v1 sin tocar datos", async () => {
  const v = tmpVault({
    "Notas/A.md": "hola\n",
    ".kioku/memory.db": "memoria-antigua",
    ".kioku/routines.json": "{\"routines\":[]}\n",
    ".kioku/conversations/c-1.json": "{\"id\":\"c-1\",\"messages\":[]}\n",
    ".kioku/trash/entrada.md": "borrado\n",
  });
  try {
    const before = await readVaultFormat(v.root);
    assert.equal(before.exists, false);
    assert.equal(before.format.version, 0);

    const r1 = await ensureVaultFormat(v.root);
    assert.deepEqual(r1, { version: FORMAT_VERSION, migrated: true });
    const fmt = await readVaultFormat(v.root);
    assert.equal(fmt.exists, true);
    assert.equal(fmt.format.version, FORMAT_VERSION);
    assert.deepEqual(fmt.format.migrations, ["001-formato-inicial"]);
    assert.equal(readFileSync(path.join(v.root, "Notas/A.md"), "utf8"), "hola\n");
    assert.equal(readFileSync(path.join(v.root, ".kioku/memory.db"), "utf8"), "memoria-antigua");
    assert.equal(readFileSync(path.join(v.root, ".kioku/routines.json"), "utf8"), "{\"routines\":[]}\n");
    assert.equal(readFileSync(path.join(v.root, ".kioku/conversations/c-1.json"), "utf8"), "{\"id\":\"c-1\",\"messages\":[]}\n");
    assert.equal(readFileSync(path.join(v.root, ".kioku/trash/entrada.md"), "utf8"), "borrado\n");

    const raw1 = readFileSync(path.join(v.root, ".kioku/format.json"), "utf8");
    const r2 = await ensureVaultFormat(v.root);
    assert.deepEqual(r2, { version: FORMAT_VERSION, migrated: false }, "idempotente: no vuelve a migrar");
    assert.equal(readFileSync(path.join(v.root, ".kioku/format.json"), "utf8"), raw1);
  } finally { v.cleanup(); }
});

test("formato: una bóveda escrita por una versión más nueva no se toca y avisa con claridad", async () => {
  const v = tmpVault({
    "Notas/A.md": "hola\n",
    ".kioku/format.json": JSON.stringify({ version: FORMAT_VERSION + 5, migrations: ["futura"] }),
  });
  try {
    const snapshot = () => {
      const out: Record<string, string> = {};
      const walk = (dir: string, rel: string) => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, e.name);
          const r = rel ? `${rel}/${e.name}` : e.name;
          if (e.isDirectory()) walk(full, r); else out[r] = readFileSync(full, "utf8");
        }
      };
      walk(v.root, "");
      return out;
    };
    const before = snapshot();
    await assert.rejects(() => Kioku.open({ root: v.root }), (e: unknown) => {
      assert.ok(e instanceof FormatError);
      assert.equal(e.code, "newer");
      assert.match(e.message, /versión más nueva/);
      assert.match(e.message, /No se ha modificado nada/);
      return true;
    });
    assert.deepEqual(snapshot(), before, "abrir una bóveda más nueva no escribe nada (ni README, ni índice)");
    assert.equal(existsSync(path.join(v.root, ".kioku/index.db")), false);
  } finally { v.cleanup(); }
});

test("formato: un format.json dañado explica qué hacer sin sobrescribirlo", async () => {
  const v = tmpVault({ ".kioku/format.json": "{no json" });
  try {
    await assert.rejects(() => ensureVaultFormat(v.root), (e: unknown) => e instanceof FormatError && e.code === "invalid" && /no se ha modificado nada/.test(e.message));
    assert.equal(readFileSync(path.join(v.root, ".kioku/format.json"), "utf8"), "{no json");
  } finally { v.cleanup(); }
});

test("migraciones: se aplican en orden, son idempotentes y hacen copia previa cuando cambian datos", async () => {
  const v = tmpVault({ ".kioku/routines.json": "{\"routines\":[{\"id\":\"a\"}]}\n", "Notas/A.md": "hola\n" });
  try {
    const migrations: FormatMigration[] = [
      {
        id: "001-a-v1", toVersion: 1, changes: false, description: "inicial",
        async up() { /* marca */ },
      },
      {
        id: "002-a-v2", toVersion: 2, changes: true, description: "añade versión a rutinas",
        async up(ctx) {
          const raw = await ctx.readText("routines.json");
          if (raw === null) return;
          const j = JSON.parse(raw) as { routines: { v?: number }[] };
          if (j.routines.every((r) => r.v === 2)) return; // idempotente
          j.routines = j.routines.map((r) => ({ ...r, v: 2 }));
          await ctx.writeText("routines.json", JSON.stringify(j) + "\n");
        },
      },
    ];
    const r3 = await ensureVaultFormat(v.root, { migrations, formatVersion: 2 });
    assert.deepEqual(r3, { version: 2, migrated: true });
    assert.match(readFileSync(path.join(v.root, ".kioku/routines.json"), "utf8"), /"v":2/);
    const fmt = await readVaultFormat(v.root);
    assert.equal(fmt.format.version, 2);
    assert.deepEqual(fmt.format.migrations, ["001-a-v1", "002-a-v2"]);
    const backupsDir = path.join(v.root, ".kioku/format-backups");
    assert.equal(readdirSync(backupsDir).length, 1, "copia automática antes de la migración con cambios");
    assert.match(readdirSync(backupsDir)[0]!, /format-v0-a-v2/);

    // Segunda pasada: nada pendiente, no se vuelve a migrar ni a copiar.
    const again = await ensureVaultFormat(v.root, { migrations, formatVersion: 2 });
    assert.deepEqual(again, { version: 2, migrated: false });
    assert.equal(readdirSync(backupsDir).length, 1);
    assert.match(readFileSync(path.join(v.root, ".kioku/routines.json"), "utf8"), /"v":2/);
  } finally { v.cleanup(); }
});

test("migraciones: una que falla no deja la bóveda a medias y restaura el estado interno previo", async () => {
  const v = tmpVault({ ".kioku/routines.json": "{\"routines\":[]}\n", "Notas/A.md": "hola\n" });
  try {
    const migrations: FormatMigration[] = [
      { id: "001-a-v1", toVersion: 1, changes: false, description: "inicial", async up() {} },
      {
        id: "002-rota", toVersion: 2, changes: true, description: "falla a mitad",
        async up(ctx) {
          await ctx.writeText("routines.json", "ESTADO A MEDIAS\n");
          await ctx.writeText("nuevo.json", "resto\n");
          throw new Error("boom");
        },
      },
    ];
    await assert.rejects(
      () => ensureVaultFormat(v.root, { migrations, formatVersion: 2 }),
      (e: unknown) => e instanceof FormatError && e.code === "migration-failed" && /restauró/.test(e.message) && /boom/.test(e.message),
    );
    assert.equal(readFileSync(path.join(v.root, ".kioku/routines.json"), "utf8"), "{\"routines\":[]}\n", "estado interno restaurado");
    assert.equal(existsSync(path.join(v.root, ".kioku/nuevo.json")), false, "no queda el archivo a medias");
    assert.equal(existsSync(path.join(v.root, ".kioku/format.json")), false, "no se marca una versión que no se aplicó");
    assert.equal(readFileSync(path.join(v.root, "Notas/A.md"), "utf8"), "hola\n");
    const backups = readdirSync(path.join(v.root, ".kioku/format-backups"));
    assert.equal(backups.length, 1, "se conserva la copia previa");
  } finally { v.cleanup(); }
});

test("migraciones: sin el daemon no se aplican cambios (avisa) y solo el arranque del daemon puede hacerlo", async () => {
  const v = tmpVault({ ".kioku/routines.json": "{\"routines\":[]}\n", "Notas/A.md": "hola\n" });
  try {
    const migrations: FormatMigration[] = [
      { id: "001-a-v1", toVersion: 1, changes: false, description: "inicial", async up() {} },
      { id: "002-cambia", toVersion: 2, changes: true, description: "cambia", async up(ctx) { await ctx.writeText("routines.json", "cambiado"); } },
    ];
    await assert.rejects(
      () => ensureVaultFormat(v.root, { migrations, formatVersion: 2, allowChanges: false }),
      (e: unknown) => e instanceof FormatError && e.code === "daemon-only" && /arranque del daemon/.test(e.message),
    );
    assert.equal(readFileSync(path.join(v.root, ".kioku/routines.json"), "utf8"), "{\"routines\":[]}\n");
    assert.equal(existsSync(path.join(v.root, ".kioku/format.json")), false);
    const ok = await ensureVaultFormat(v.root, { migrations, formatVersion: 2, allowChanges: true });
    assert.deepEqual(ok, { version: 2, migrated: true });
    assert.equal(readFileSync(path.join(v.root, ".kioku/routines.json"), "utf8"), "cambiado");
  } finally { v.cleanup(); }
});

test("migraciones: si no se puede hacer la copia previa no se aplica nada y se explica qué hacer", async () => {
  const v = tmpVault({ ".kioku/routines.json": "{\"routines\":[]}\n" });
  try {
    // format-backups es un archivo: mkdir fallará y la copia previa no se puede crear.
    writeFileSync(path.join(v.root, ".kioku/format-backups"), "bloqueo");
    let ran = false;
    const migrations: FormatMigration[] = [
      { id: "001-a-v1", toVersion: 1, changes: false, description: "inicial", async up() {} },
      { id: "002-cambia", toVersion: 2, changes: true, description: "cambia", async up(ctx) { ran = true; await ctx.writeText("routines.json", "cambiado"); } },
    ];
    await assert.rejects(
      () => ensureVaultFormat(v.root, { migrations, formatVersion: 2 }),
      (e: unknown) => e instanceof FormatError && e.code === "backup-failed" && /No se ha migrado nada/.test(e.message) && /espacio libre y los permisos/.test(e.message),
    );
    assert.equal(ran, false);
    assert.equal(readFileSync(path.join(v.root, ".kioku/routines.json"), "utf8"), "{\"routines\":[]}\n");
    assert.equal(existsSync(path.join(v.root, ".kioku/format.json")), false);
  } finally { v.cleanup(); }
});
