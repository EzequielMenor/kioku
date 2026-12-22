// Decisiones: lo que se ha decidido hablando con Kio (y lo anotado a mano en los proyectos), para leerlo todo junto.
import { useState } from "preact/hooks";
import { useApi } from "./hooks.ts";
import { companion } from "./companion.tsx";
import type { DecisionItem } from "../../src/core/decisions.ts";

type Go = (route: string) => void;
const enc = (p: string) => encodeURI(p);
const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

function dayLabel(date: string | null): string {
  if (!date) return "Sin fecha";
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(y!, m! - 1, d!);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (diff === 0) return "Hoy";
  if (diff === 1) return "Ayer";
  return day.toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long", ...(y !== today.getFullYear() ? { year: "numeric" } : {}) });
}

export function DecisionsView({ rev, go }: { rev: number; go: Go }) {
  const { data } = useApi<DecisionItem[]>("/api/decisions", rev);
  const { data: convs } = useApi<{ id: string; title?: string }[]>("/api/assistant/conversations", rev);
  const [q, setQ] = useState("");
  const [scope, setScope] = useState<string>("all"); // all · general · ruta de un proyecto
  const all = Array.isArray(data) ? data : [];
  const titles = new Map((Array.isArray(convs) ? convs : []).map((c) => [c.id, c.title || "Conversación"]));
  const projects = [...new Map(all.filter((d) => d.project).map((d) => [d.path, d.project!])).entries()].sort((a, b) => a[1].localeCompare(b[1], "es"));
  const query = fold(q.trim());
  const list = all.filter((d) => (scope === "all" || (scope === "general" ? !d.project : d.path === scope)) && (!query || fold(d.text).includes(query) || fold(d.project ?? "").includes(query)));
  const days: [string, DecisionItem[]][] = [];
  for (const d of list) {
    const label = dayLabel(d.date);
    const last = days[days.length - 1];
    if (last && last[0] === label) last[1].push(d); else days.push([label, [d]]);
  }
  const openConversation = (id: string) => { void companion.selectConversation(id).then(() => go("/asistente")); };
  return (
    <div class="page decisions-page">
      <header class="page-head">
        <h1>Decisiones</h1>
        <div class="row"><input class="search" placeholder="Buscar decisiones…" value={q} onInput={(e) => setQ(e.currentTarget.value)} /></div>
      </header>
      <p class="muted">Lo que has decidido hablando con Kio. Las de un proyecto quedan también en su nota; las demás, en {all.some((d) => !d.project) ? <a href={`#/nota/${enc("Kio/Decisiones.md")}`}>Kio/Decisiones.md</a> : <code>Kio/Decisiones.md</code>}. Si quieres que Kio anote algo, díselo: «apunta que hemos decidido…».</p>
      {(projects.length > 0) && (
        <div class="chips decision-filter" aria-label="Filtrar decisiones">
          <button type="button" class={`chip btn ${scope === "all" ? "on" : ""}`} onClick={() => setScope("all")}>Todas · {all.length}</button>
          <button type="button" class={`chip btn ${scope === "general" ? "on" : ""}`} onClick={() => setScope("general")}>Generales</button>
          {projects.map(([path, title]) => <button key={path} type="button" class={`chip btn ${scope === path ? "on" : ""}`} onClick={() => setScope(path)}>{title}</button>)}
        </div>
      )}
      {days.map(([label, items]) => (
        <section key={label}>
          <h2 class="sec">{label}</h2>
          <ul class="decisions">
            {items.map((d, i) => (
              <li key={`${d.path}:${i}:${d.text}`} class="decision">
                <span class="decision-time">{d.time ?? ""}</span>
                <div class="decision-main">
                  <p class="decision-text">{d.text}</p>
                  <div class="decision-meta">
                    {d.project ? <a class="chip link" href={`#/proyecto/${enc(d.path)}`}>{d.project}</a> : <span class="chip">General</span>}
                    {d.sessionId && (titles.has(d.sessionId)
                      ? <button type="button" class="link small" onClick={() => openConversation(d.sessionId!)}>Ver conversación: {titles.get(d.sessionId)}</button>
                      : <span class="muted small">Anotada por Kio</span>)}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {data && all.length === 0 && <div class="empty">Aún no hay decisiones. Cuando decidas algo hablando con Kio, pídele que lo apunte y aparecerá aquí.</div>}
      {data && all.length > 0 && list.length === 0 && <div class="empty">Ninguna decisión coincide. <button class="ghost" onClick={() => { setQ(""); setScope("all"); }}>Ver todas</button></div>}
    </div>
  );
}
