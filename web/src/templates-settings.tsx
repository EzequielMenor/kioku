// Ajustes · Plantillas (D-30): activar/desactivar la carpeta de plantillas, valores por defecto y lista para abrirlas
// y editarlas. La activación es explícita y reversible para no esconder notas que ya vivieran en Plantillas/ o Templates/.
import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { askText } from "./dialogs.tsx";
import { encodeRoute, useApi } from "./hooks.ts";
import type { TemplatesInfo } from "./types.ts";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function TemplatesSettings() {
  const { data: info, error: loadErr, reload } = useApi<TemplatesInfo>("/api/templates", 0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [folder, setFolder] = useState("Plantillas");
  const [kind, setKind] = useState("");
  const [kindTpl, setKindTpl] = useState("");
  useEffect(() => { if (info?.folder) setFolder(info.folder); }, [info?.folder]);

  const run = async (fn: () => Promise<unknown>, message = "") => {
    setBusy(true); setErr(""); setOk("");
    try { await fn(); reload(); if (message) setOk(message); }
    catch (e) { setErr(errText(e)); }
    finally { setBusy(false); }
  };
  const save = (patch: Record<string, unknown>, message = "") => run(() => api("PUT", "/api/templates/config", patch), message);
  const pickFor = (key: string) => {
    const ref = info?.defaults[key]?.replace(/\.md$/i, "");
    if (!ref) return "";
    return info?.templates.find((t) => t.path.replace(/\.md$/i, "") === ref || t.name === ref || t.relative.replace(/\.md$/i, "") === ref)?.path ?? "";
  };
  const defaultsFor = (key: string, value: string) => save({ defaults: { [key]: value || null } }, "Valor por defecto guardado.");

  if (loadErr) return <section class="card"><div class="eyebrow">Plantillas</div><p class="bad-text" role="alert">{loadErr}</p></section>;
  if (!info) return <section class="card"><div class="eyebrow">Plantillas</div><p class="muted">Cargando…</p></section>;

  if (!info.enabled) {
    return (
      <section class="card templates-settings">
        <div class="eyebrow">Plantillas</div>
        <h2>Plantillas de nota y diario</h2>
        <p class="muted">Crea notas Markdown en una carpeta (por defecto <code>Plantillas/</code>) y elige una al crear una nota o el diario. Admiten <code>{"{{title}}"}</code>, <code>{"{{date}}"}</code>, <code>{"{{time}}"}</code>, <code>{"{{project}}"}</code> y sus nombres en español.</p>
        <p class="muted small">Mientras estén desactivadas, las notas que ya tengas en <code>Plantillas/</code> o <code>Templates/</code> siguen siendo notas normales. Al activarlas dejarán de salir en Notas, búsqueda y grafo, y podrás abrirlas y editarlas aquí abajo. Puedes desactivarlas cuando quieras.</p>
        <label class="field-lbl">Carpeta de plantillas
          <input value={folder} maxLength={80} disabled={busy} placeholder="Plantillas" onInput={(e) => setFolder(e.currentTarget.value)} />
        </label>
        {err && <div class="banner warn" role="alert">{err}</div>}
        <div class="row end"><button class="primary" disabled={busy || !folder.trim()} onClick={() => void save({ enabled: true, folder }, "Plantillas activadas.")}>{busy ? "Activando…" : "Activar plantillas"}</button></div>
      </section>
    );
  }

  const projectTypes = Object.entries(info.defaults).filter(([k]) => k.startsWith("project:"));
  return (
    <div class="templates-settings">
      <section class="card">
        <div class="eyebrow">Plantillas</div>
        <h2>Activadas en <code>{info.folder}/</code></h2>
        <p class="muted small">Las notas de esta carpeta no salen como notas normales, ni en búsqueda, grafo, tareas o avisos. Se abren y editan desde la lista de abajo; puedes desactivarlas cuando quieras y volverán a ser notas normales.</p>
        <div class="row">
          <label class="field-lbl" style="flex:1">Carpeta de plantillas
            <input value={folder} maxLength={80} disabled={busy} onInput={(e) => setFolder(e.currentTarget.value)} />
          </label>
          <button disabled={busy || !folder.trim()} onClick={() => void save({ folder }, "Carpeta actualizada.")}>Guardar carpeta</button>
          <button disabled={busy} onClick={() => void save({ enabled: false }, "Plantillas desactivadas: sus notas vuelven a ser normales.")}>Desactivar</button>
        </div>
        {err && <div class="banner warn" role="alert">{err}</div>}
        {ok && <p class="muted small" role="status">{ok}</p>}
      </section>

      <section class="card">
        <div class="eyebrow">Plantillas por defecto</div>
        <p class="muted small">El diario usa su plantilla solo al crear un día nuevo (nunca sobre uno que ya existe). Las reuniones y los proyectos eligen la suya al crearse.</p>
        <div class="templates-defaults">
          <label class="field-lbl">Diario
            <select value={pickFor("journal")} disabled={busy || !info.templates.length} onChange={(e) => void defaultsFor("journal", e.currentTarget.value)}>
              <option value="">Sin plantilla</option>
              {info.templates.map((t) => <option key={t.path} value={t.path}>{t.name}</option>)}
            </select>
          </label>
          <label class="field-lbl">Proyecto
            <select value={pickFor("project")} disabled={busy || !info.templates.length} onChange={(e) => void defaultsFor("project", e.currentTarget.value)}>
              <option value="">Sin plantilla</option>
              {info.templates.map((t) => <option key={t.path} value={t.path}>{t.name}</option>)}
            </select>
          </label>
          <label class="field-lbl">Reunión
            <select value={pickFor("meeting")} disabled={busy || !info.templates.length} onChange={(e) => void defaultsFor("meeting", e.currentTarget.value)}>
              <option value="">Sin plantilla</option>
              {info.templates.map((t) => <option key={t.path} value={t.path}>{t.name}</option>)}
            </select>
          </label>
        </div>
        <div class="field-lbl">Por tipo de proyecto
          {projectTypes.map(([key]) => (
            <div key={key} class="row template-kind-row">
              <span class="chip">{key.slice("project:".length)}</span>
              <select value={pickFor(key)} disabled={busy} onChange={(e) => void defaultsFor(key, e.currentTarget.value)}>
                <option value="">La de proyecto</option>
                {info.templates.map((t) => <option key={t.path} value={t.path}>{t.name}</option>)}
              </select>
              <button type="button" disabled={busy} onClick={() => void save({ defaults: { [key]: null } }, "Tipo quitado.")}>Quitar</button>
            </div>
          ))}
          <div class="row template-kind-row">
            <input placeholder="Tipo (p. ej. casa)" value={kind} disabled={busy} maxLength={40} onInput={(e) => setKind(e.currentTarget.value)} />
            <select value={kindTpl} disabled={busy} onChange={(e) => setKindTpl(e.currentTarget.value)}>
              <option value="">Elige plantilla…</option>
              {info.templates.map((t) => <option key={t.path} value={t.path}>{t.name}</option>)}
            </select>
            <button type="button" disabled={busy || !kind.trim() || !kindTpl} onClick={() => void save({ defaults: { [`project:${kind.trim()}`]: kindTpl } }, "Tipo añadido.").then(() => { setKind(""); setKindTpl(""); })}>Añadir tipo</button>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="row" style="justify-content: space-between">
          <div><div class="eyebrow">Tus plantillas</div><p class="muted small">Se abren y editan como notas. Los cambios se aplican a las notas nuevas.</p></div>
          <button disabled={busy} onClick={() => void (async () => {
            const name = await askText({ title: "Nueva plantilla", placeholder: "Nombre (p. ej. Reunión)", confirm: "Crear" });
            if (!name) return;
            await run(async () => {
              const r = await api<{ path: string }>("POST", "/api/template/create", { name });
              window.location.hash = `#${encodeRoute(`/nota/${r.path}`)}`;
            }, "Plantilla creada.");
          })()}>Nueva plantilla</button>
        </div>
        {info.templates.length === 0 ? <p class="muted">Todavía no hay plantillas en <code>{info.folder}/</code>. Crea una aquí o escribe un <code>.md</code> en esa carpeta.</p> : (
          <ul class="rows templates-list">
            {info.templates.map((t) => (
              <li key={t.path} class="note-row">
                <div class="note-row-main">
                  <div class="note-row-top"><a href={`#/nota/${encodeRoute(t.path)}`}>{t.name}</a></div>
                  <div class="note-row-excerpt"><code>{t.relative}</code></div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
