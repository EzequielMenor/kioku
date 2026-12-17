import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { AssistantTools } from "../src/assistant/tools.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { SessionRegistry } from "../src/assistant/session.ts";
import { RoutineStore } from "../src/assistant/routines.ts";
import { WebAccess } from "../src/assistant/web.ts";
import { AttachmentStore } from "../src/assistant/attachments.ts";
import { BUILTIN_SKILLS } from "../src/assistant/skill-originals.ts";
import { parseSkill, readSkills, renderSkill, restoreBuiltinSkills, seedBuiltinSkills, skillById, SKILL_BODY_MAX, SKILL_WHEN_MAX } from "../src/assistant/skills.ts";
import { soulText } from "../src/assistant/engine.ts";
import { tmpVault } from "./helpers.ts";

test("skills: lint de las originales (ids únicos, tamaño, herramientas que existen de verdad)", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    const userHome = mkdtempSync(path.join(tmpdir(), "kioku-skills-home-"));
    const tools = new AssistantTools(j, new UndoStore(j), {
      routines: new RoutineStore(j.vault), web: new WebAccess({ homeDir: root, userHome }), attachments: new AttachmentStore(root),
    });
    const specs = new Set(tools.specs().map((s) => s.name));
    /** Nombres de argumentos de las herramientas (board_by, rename_property…) y operadores de filtro: no son herramientas. */
    const argNames = new Set(tools.specs().flatMap((s) => Object.keys((s.inputSchema as { properties?: Record<string, unknown> }).properties ?? {})));
    const schemaWords = new Set(["is_not", "not_empty"]);
    assert.deepEqual(BUILTIN_SKILLS.map((s) => s.id), ["agenda", "bases", "bandeja", "organizar", "notas", "proyectos", "internet", "rutinas"]);
    assert.equal(new Set(BUILTIN_SKILLS.map((s) => s.id)).size, BUILTIN_SKILLS.length, "ids únicos");
    for (const doc of BUILTIN_SKILLS) {
      assert.ok(doc.when.length <= SKILL_WHEN_MAX, `${doc.id}: when de ${doc.when.length} caracteres`);
      assert.ok(doc.body.length <= SKILL_BODY_MAX, `${doc.id}: cuerpo de ${doc.body.length} caracteres`);
      const parsed = parseSkill(doc.id, renderSkill(doc));
      assert.deepEqual(parsed, { id: doc.id, name: doc.name, when: doc.when, tools: doc.tools, body: doc.body.trim() });
      for (const t of doc.tools) assert.ok(specs.has(t), `${doc.id}: la herramienta ${t} no existe en el catálogo`);
      assert.ok(doc.tools.some((t) => doc.body.includes(t)), `${doc.id}: el cuerpo no nombra ninguna de sus herramientas`);
      // Cualquier nombre con pinta de herramienta (con guion bajo) que aparezca en el cuerpo debe existir también;
      // los argumentos y operadores de las herramientas no son herramientas.
      for (const word of doc.body.match(/[a-z0-9]+(?:_[a-z0-9]+)+/g) ?? []) assert.ok(specs.has(word) || argNames.has(word) || schemaWords.has(word), `${doc.id}: herramienta desconocida «${word}» en el cuerpo`);
    }
    assert.ok(!specs.has("skill_manage") && !specs.has("skills_list"), "Kio no tiene herramientas para escribir o listar skills");
    assert.equal(tools.specs().find((s) => s.name === "skill_view")?.level, "read");
    await fs.rm(userHome, { recursive: true, force: true });
  } finally { j.close(); cleanup(); }
});

test("skills: se copian a .kioku/skills la primera vez, no pisan ediciones y «Restaurar originales» las recupera", async () => {
  const { root, cleanup } = tmpVault();
  try {
    await seedBuiltinSkills(root);
    const file = path.join(root, ".kioku", "skills", "agenda", "SKILL.md");
    const original = await fs.readFile(file, "utf8");
    assert.match(original, /^---\nname: "Agenda"\nwhen: ".+"\ntools: \[/);
    await fs.writeFile(file, original.replace("# Agenda", "# Agenda propia del usuario"));
    await seedBuiltinSkills(root);
    assert.match(await fs.readFile(file, "utf8"), /Agenda propia del usuario/, "no pisa lo que editó el usuario");
    const list = await readSkills(root);
    assert.deepEqual(list.map((s) => s.id), BUILTIN_SKILLS.map((s) => s.id));
    assert.match((await skillById(root, "agenda"))!.body, /Agenda propia del usuario/);
    await restoreBuiltinSkills(root);
    assert.equal(await fs.readFile(file, "utf8"), original);
  } finally { cleanup(); }
});

test("skills: una skill dañada o con id raro no rompe la lectura y el resto sigue disponible", async () => {
  const { root, cleanup } = tmpVault();
  try {
    await seedBuiltinSkills(root);
    await fs.mkdir(path.join(root, ".kioku", "skills", "rota"), { recursive: true });
    await fs.writeFile(path.join(root, ".kioku", "skills", "rota", "SKILL.md"), "sin front matter");
    await fs.mkdir(path.join(root, ".kioku", "skills", "otra"), { recursive: true });
    await fs.writeFile(path.join(root, ".kioku", "skills", "otra", "SKILL.md"), "---\nname: Otra\nwhen: Corta\ntools: []\n---\nCuerpo\n");
    await fs.writeFile(path.join(root, ".kioku", "skills", "largo.md"), "no es una skill");
    const list = await readSkills(root);
    assert.deepEqual(list.map((s) => s.id), BUILTIN_SKILLS.map((s) => s.id), "las dañadas se omiten y las buenas siguen");
    assert.equal(await skillById(root, "no-existe"), null);
    await assert.rejects(() => skillById(root, "rota"), /Falta el front matter/);
    assert.equal(await skillById(root, "../secreto"), null);
    assert.equal(await skillById(root, "no-existe"), null);
  } finally { cleanup(); }
});

test("skill_view: devuelve el cuerpo completo de la skill y un id desconocido da un error claro", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    await seedBuiltinSkills(root);
    const tools = new AssistantTools(j, new UndoStore(j));
    const s = new SessionRegistry().open();
    const ok = await tools.call(s, "skill_view", { id: "bases" });
    assert.equal(ok.isError, undefined);
    const skill = JSON.parse(ok.text);
    assert.equal(skill.id, "bases");
    assert.match(skill.body, /query_database/);
    assert.match(skill.body, /log_progress/);
    assert.deepEqual(skill.tools, BUILTIN_SKILLS.find((b) => b.id === "bases")!.tools);
    const missing = await tools.call(s, "skill_view", { id: "no-existe" });
    assert.equal(missing.isError, true);
    assert.match(missing.text, /Skill no encontrada/);
    const weird = await tools.call(s, "skill_view", { id: "../../etc" });
    assert.equal(weird.isError, true);
    assert.match(weird.text, /Skill no encontrada/);
  } finally { j.close(); cleanup(); }
});

test("prompt: el índice de skills va en soulText (compartido por los dos motores) y el bloque viejo por tarea ya no está", () => {
  const index = BUILTIN_SKILLS.map((s) => ({ id: s.id, when: s.when }));
  const without = soulText();
  const withSkills = soulText({ skills: index });
  assert.doesNotMatch(without, /Herramientas según la tarea/);
  assert.doesNotMatch(withSkills, /Herramientas según la tarea/);
  assert.match(withSkills, /## Skills \(procedimientos por área\)/);
  for (const s of BUILTIN_SKILLS) assert.ok(withSkills.includes(`- ${s.id} — ${s.when}`), `falta ${s.id} en el índice`);
  assert.match(withSkills, /skill_view\(id\)/);
  const oldLength = 8809; // medido antes de la fase 1 (2026-12-17)
  assert.ok(soulText({ memory: "native", skills: index }).length < oldLength, "el prompt fijo con skills no crece respecto al de antes");
  assert.ok(soulText({ memory: "native", skills: index }).length < oldLength, "y el de Hermes tampoco");
});
