// Bóveda sintética del banco de rendimiento (JARV-20). Misma semilla y mismo día → mismos ficheros.
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface SyntheticVault {
  notes: number;
  links: number;
  events: number;
  counts: Record<"project" | "task" | "block" | "journal" | "capture" | "database" | "resource" | "note", number>;
  /** Notas de texto, para editar y guardar durante las mediciones. */
  editable: string[];
}

const COMMON = ("reunión equipo diseño índice búsqueda cliente informe lectura estudio viaje cocina salud presupuesto casa jardín " +
  "idea plan revisión entrega versión prueba datos servidor móvil pantalla calendario tarea proyecto objetivo decisión riesgo " +
  "mejora error cambio nota resumen guía manual curso libro artículo receta compra factura contrato seguro médico gimnasio " +
  "música película fotografía historia ciencia economía escritura correo llamada agenda semana mañana tarde noche canción").split(" ");
const SYLLABLES = "ba ce di fo gu la me ni po ru sa te vi zo cha lle ño tra ple bri".split(" ");

/** Generador pseudoaleatorio con semilla (mulberry32). */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export function generateVault(root: string, opts: { notes?: number; seed?: number; today: string }): SyntheticVault {
  const total = opts.notes ?? 10_000;
  const rnd = random(opts.seed ?? 20);
  const int = (n: number) => Math.floor(rnd() * n);
  const pick = <T>(list: readonly T[]): T => list[int(list.length)]!;
  const rare = Array.from({ length: 3000 }, () => Array.from({ length: 2 + int(3) }, () => pick(SYLLABLES)).join(""));
  // Las primeras palabras de la lista salen mucho más, como en un texto real.
  const word = () => (rnd() < 0.55 ? COMMON[Math.floor(rnd() * rnd() * COMMON.length)]! : rare[Math.floor(rnd() * rnd() * rare.length)]!);
  const words = (n: number) => Array.from({ length: n }, word).join(" ");
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const base = Date.parse(`${opts.today}T12:00:00Z`);
  const day = (offset: number) => isoDay(new Date(base + offset * DAY));

  const counts = {
    project: Math.round(total * 0.02), task: Math.round(total * 0.3), block: Math.round(total * 0.06),
    journal: Math.min(365, Math.round(total * 0.04)), capture: Math.round(total * 0.01), database: 3,
    resource: Math.round(total * 0.1), note: 0,
  };
  counts.note = total - Object.values(counts).reduce((a, b) => a + b, 0);

  // Primero los nombres: así cada nota puede enlazar a cualquier otra.
  const named = (folder: string, label: string, n: number) =>
    Array.from({ length: n }, (_, i) => `${folder}/${cap(label || word())} ${words(1 + int(2))} ${i + 1}.md`);
  const projects = named("Proyectos", "Proyecto", counts.project);
  const tasks = named("Tareas", "", counts.task);
  const resources = named("Recursos", "", counts.resource);
  const notes = Array.from({ length: counts.note }, (_, i) => `Notas/Área ${(i % 25) + 1}/${cap(word())} ${words(1 + int(2))} ${i + 1}.md`);
  const linkable = [...projects, ...notes, ...resources];
  const nameOf = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1, -3);

  let links = 0;
  const link = () => {
    links++;
    const r = rnd();
    if (r < 0.02) return `[[No existe ${int(500)}]]`;
    const target = pick(linkable);
    return r < 0.2 ? `[[${target.slice(0, -3)}]]` : `[[${nameOf(target)}]]`;
  };
  const relation = (rel: string) => { links++; return `"[[${rel.slice(0, -3)}]]"`; };
  const paragraph = (n: number) => `${cap(words(n))}.`;
  const body = (rel: string) => {
    const out = [`# ${nameOf(rel)}`, ""];
    for (let i = 0, n = 1 + int(4); i < n; i++) out.push(paragraph(15 + int(45)), "");
    for (let i = 0, n = int(6); i < n; i++) out.push(`- ${cap(words(3 + int(6)))} ${link()}`);
    if (rnd() < 0.25) out.push("", `#${pick(COMMON)}`);
    return out.join("\n") + "\n";
  };

  const folders = new Set<string>();
  let written = 0;
  const write = (rel: string, fm: string[], text: string) => {
    const full = path.join(root, rel);
    const dir = path.dirname(full);
    if (!folders.has(dir)) { mkdirSync(dir, { recursive: true }); folders.add(dir); }
    const id = `01BENCH${String(++written).padStart(19, "0")}`;
    writeFileSync(full, `---\nid: ${id}\n${fm.join("\n")}\ncreated: ${day(-int(700))}T09:00:00.000Z\n---\n${text}`);
    const when = new Date(base - int(400) * DAY);
    utimesSync(full, when, when);
  };

  for (const rel of projects) {
    write(rel, ["type: project", `status: ${rnd() < 0.7 ? "active" : pick(["paused", "done"])}`],
      `# ${nameOf(rel)}\n\n## Objetivo\n${paragraph(20)} ${link()}\n\n## Decisiones\n- ${day(-int(90))} — ${cap(words(6))}\n\n## Bitácora\n- ${day(-int(30))} 10:00 — ${cap(words(8))}\n`);
  }
  for (const rel of tasks) {
    const fm = ["type: task", `status: ${rnd() < 0.55 ? "done" : pick(["todo", "todo", "doing", "dropped"])}`];
    if (rnd() < 0.7) fm.push(`project: ${relation(pick(projects))}`);
    if (rnd() < 0.5) fm.push(`due: ${day(int(120) - 60)}`);
    if (rnd() < 0.2) fm.push(`priority: ${1 + int(3)}`);
    write(rel, fm, rnd() < 0.5 ? `${paragraph(5 + int(20))}\n` : "");
  }
  for (let i = 0; i < counts.block; i++) {
    const date = day(int(180) - 90), hour = 7 + int(13), id = `bench-bloque-${String(i).padStart(6, "0")}`;
    const fm = ["type: block", `title: ${cap(words(3))}`, `kind: ${rnd() < 0.5 ? "event" : "block"}`, `start: ${date}T${String(hour).padStart(2, "0")}:00`, `end: ${date}T${String(hour + 1).padStart(2, "0")}:00`];
    if (rnd() < 0.3) fm.push(`task: ${relation(pick(tasks))}`);
    write(`Calendario/${id}.md`, fm, "");
  }
  for (let i = 0; i < counts.journal; i++) write(`Diario/${day(-i)}.md`, ["type: journal"], `# ${day(-i)}\n\n- ${cap(words(10))} ${link()}\n`);
  for (let i = 0; i < counts.capture; i++) write(`Bandeja/${cap(words(3))} ${i + 1}.md`, ["type: capture"], `${paragraph(8)}\n`);
  const databases: [string, string][] = [["Tareas", "  type: task"], ["Proyectos", "  type: project"], ["Lecturas", "  folder: Recursos/"]];
  for (const [name, source] of databases) {
    write(`Bases/${name}.md`, ["type: database", "source:", source, "views:", "  - name: Tabla", "    kind: table", "    columns: [title]"], `# ${name}\n`);
  }
  for (const rel of resources) write(rel, ["type: resource", `tags: [${pick(COMMON)}]`], body(rel));
  for (const [i, rel] of notes.entries()) {
    const fm = ["type: note"];
    if (i % 50 === 0) fm.push(`aliases: [Alias ${i}]`);
    write(rel, fm, body(rel));
  }

  // Actividad: lo que lee «Hoy» para saber qué proyectos se han movido.
  const events = total / 2;
  const rows = new Map<string, string[]>();
  for (let i = 0; i < events; i++) {
    const offset = int(180);
    const kind = pick(["note.open", "note.edit", "task.status", "capture"]);
    const project = rnd() < 0.6 ? pick(projects) : null;
    const ts = `${day(-offset)}T${String(int(12)).padStart(2, "0")}:${String(int(60)).padStart(2, "0")}:00.000Z`;
    const month = ts.slice(0, 7);
    if (!rows.has(month)) rows.set(month, []);
    rows.get(month)!.push(JSON.stringify({ ts, kind, path: pick(linkable), data: project ? { project } : {} }));
  }
  mkdirSync(path.join(root, ".kioku", "log"), { recursive: true });
  for (const [month, lines] of rows) writeFileSync(path.join(root, ".kioku", "log", `${month}.jsonl`), lines.sort().join("\n") + "\n");
  // Sin avisos de escritorio mientras se mide.
  writeFileSync(path.join(root, ".kioku", "notifications.json"), JSON.stringify({ desktop: false }));

  return { notes: written, links, events, counts, editable: notes };
}
