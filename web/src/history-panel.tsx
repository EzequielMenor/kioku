// Historial de una nota (D-31): se carga solo al abrir «Historial» (fragmento diferido), nunca en la primera carga.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { HistoryVersion } from "../../src/core/history.ts";
import { ApiError, api } from "./api.ts";
import { askConfirm } from "./dialogs.tsx";
import { diffLines } from "./history-diff.ts";
import type { TrashSay } from "./trash.ts";

const KIND_LABEL: Record<string, string> = {
  create: "Al crear", save: "Guardado", external: "Cambio externo", restore: "Restaurada",
};

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / 1_048_576).toFixed(n >= 10 * 1_048_576 ? 0 : 1)} MB`;
}

function dayKey(tsMs: number): string {
  const d = new Date(tsMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function dayLabel(tsMs: number): string {
  const d = new Date(tsMs);
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const same = (x: Date, y: Date) => x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
  if (same(d, today)) return "Hoy";
  if (same(d, yesterday)) return "Ayer";
  return d.toLocaleDateString("es", { weekday: "long", day: "numeric", month: "long", year: d.getFullYear() !== today.getFullYear() ? "numeric" : undefined });
}

function timeLabel(tsMs: number): string {
  return new Date(tsMs).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
}

type DiffRow = { kind: "add" | "del" | "same" | "fold"; text: string; count?: number };

/** Deja las líneas cambiadas con dos de contexto; los huecos largos se pliegan. */
function focusDiff(lines: ReturnType<typeof diffLines>): DiffRow[] {
  const mark = new Set<number>();
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.kind === "same") continue;
    for (let j = Math.max(0, i - 2); j <= Math.min(lines.length - 1, i + 2); j++) mark.add(j);
  }
  const out: DiffRow[] = [];
  let i = 0;
  while (i < lines.length) {
    if (mark.has(i)) { out.push({ kind: lines[i]!.kind, text: lines[i]!.text }); i++; continue; }
    let j = i;
    while (j < lines.length && !mark.has(j)) j++;
    out.push({ kind: "fold", text: "", count: j - i });
    i = j;
  }
  return out;
}

export interface HistoryPanelProps {
  path: string;
  currentText: string;
  currentHash: string;
  say: TrashSay;
  onRestored(): void;
  onClose(): void;
}

export function HistoryPanel({ path, currentText, currentHash, say, onRestored, onClose }: HistoryPanelProps) {
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  const [items, setItems] = useState<HistoryVersion[] | null>(null);
  const [listError, setListError] = useState("");
  const [selected, setSelected] = useState<HistoryVersion | null>(null);
  const [versionText, setVersionText] = useState<string | null>(null);
  const [versionError, setVersionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  const loadList = async () => {
    setListError("");
    try {
      const r = await api<{ items: HistoryVersion[] }>("GET", `/api/note/history?path=${encodeURIComponent(path)}`);
      setItems(r.items);
      setSelected((cur) => (cur && r.items.some((x) => x.id === cur.id) ? r.items.find((x) => x.id === cur.id)! : null));
    } catch (e) {
      setItems([]);
      setListError(errText(e));
    }
  };

  useEffect(() => { void loadList(); }, [path, currentHash]);
  useEffect(() => { if (selected) setSelected(null); }, [path]);

  useLayoutEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    box.current?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, []);

  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (!busy) onClose(); return; }
      if (e.key !== "Tab" || !box.current) return;
      const els = [...box.current.querySelectorAll<HTMLElement>("button:not([disabled]), a[href], input:not([disabled]), [tabindex='0']")];
      if (!els.length) return;
      const first = els[0]!, last = els[els.length - 1]!;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [busy, onClose]);

  useEffect(() => {
    if (!selected) { setVersionText(null); setVersionError(""); return; }
    let dead = false;
    setVersionText(null);
    setVersionError("");
    api<{ version: HistoryVersion; text: string }>("GET", `/api/note/history/version?path=${encodeURIComponent(path)}&id=${selected.id}`).then(
      (r) => { if (!dead) setVersionText(r.text); },
      (e) => { if (!dead) setVersionError(errText(e)); },
    );
    return () => { dead = true; };
  }, [selected?.id, path]);

  const groups = useMemo(() => {
    const out: { key: string; label: string; rows: HistoryVersion[] }[] = [];
    for (const v of items ?? []) {
      const key = dayKey(v.tsMs);
      let g = out.find((x) => x.key === key);
      if (!g) { g = { key, label: dayLabel(v.tsMs), rows: [] }; out.push(g); }
      g.rows.push(v);
    }
    return out;
  }, [items]);

  const rows = useMemo(() => (versionText === null ? [] : focusDiff(diffLines(currentText, versionText))), [currentText, versionText]);
  const changedCount = useMemo(() => rows.filter((r) => r.kind === "add" || r.kind === "del").length, [rows]);
  const RESTORE_MAX = 500;
  const shownRows = rows.slice(0, RESTORE_MAX);

  const copy = async () => {
    if (versionText === null) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("No hay portapapeles");
      await navigator.clipboard.writeText(versionText);
      say("Texto copiado.");
    } catch { say("No se pudo copiar el texto.", true); }
  };

  const restore = async () => {
    if (!selected || busy) return;
    setBusy(true); setNotice("");
    try {
      const res = await api<{ ok: true; hash: string; previousVersionId: number | null }>("POST", "/api/note/history/restore", {
        path, versionId: selected.id, hash: currentHash,
      });
      const prev = res.previousVersionId;
      onRestored();
      say("Versión restaurada.", false, prev ? {
        label: "Deshacer",
        run: () => {
          void (async () => {
            try {
              await api("POST", "/api/note/history/restore", { path, versionId: prev, hash: res.hash });
              onRestored();
              say("Restauración deshecha.");
            } catch (e) { say(errText(e), true); }
          })();
        },
      } : undefined);
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setNotice("La nota cambió mientras mirabas el historial. Recárgala y vuelve a intentarlo.");
        void loadList();
      } else if (e instanceof ApiError && (e.status === 403 || e.status === 404)) {
        setNotice("Esta versión ya no está disponible.");
        void loadList();
      } else {
        setNotice(errText(e));
      }
    } finally { setBusy(false); }
  };

  const sameAsCurrent = !!selected && selected.hash === currentHash;

  return (
    <div class="scrim history-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div class="modal history-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={box}>
        <header class="history-head">
          <h2 id={titleId}>Historial de la nota</h2>
          <button type="button" class="row-more" aria-label="Cerrar el historial" title="Cerrar (Esc)" onClick={() => { if (!busy) onClose(); }}>✕</button>
        </header>
        <p class="muted small history-note">
          Elige una versión para ver los cambios o restaurarla. La nota actual se guarda como versión para deshacer.
        </p>
        {listError && <p class="banner warn" role="alert">No se pudo cargar el historial: {listError}</p>}
        {items === null && !listError && <p class="muted" role="status">Cargando historial…</p>}
        {items && items.length === 0 && !listError && <p class="muted">Todavía no hay versiones de esta nota. Se guardan al editarla.</p>}
        {items && items.length > 0 && (
          <div class="history-grid">
            <div class="history-list" role="listbox" aria-label="Versiones guardadas">
              {groups.map((g) => (
                <div key={g.key} class="history-day">
                  <div class="history-day-label">{g.label}</div>
                  {g.rows.map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      role="option"
                      aria-selected={selected?.id === v.id}
                      class={`history-row ${selected?.id === v.id ? "on" : ""}`}
                      onClick={() => setSelected(v)}
                    >
                      <span class="history-time">{timeLabel(v.tsMs)}</span>
                      <span class="history-kind">{KIND_LABEL[v.kind] ?? v.kind}</span>
                      <span class="muted small">{formatSize(v.size)}</span>
                      {v.hash === currentHash && <span class="chip">Actual</span>}
                    </button>
                  ))}
                </div>
              ))}
            </div>
            <div class="history-detail">
              {!selected && items.length > 0 && <p class="muted">Elige una versión para ver qué cambiaría al restaurarla.</p>}
              {selected && (
                <>
                  <div class="history-detail-head">
                    <div>
                      <b>{dayLabel(selected.tsMs)} · {timeLabel(selected.tsMs)}</b>
                      <div class="muted small">{KIND_LABEL[selected.kind] ?? selected.kind} · {formatSize(selected.size)}</div>
                    </div>
                    <div class="row">
                      <button type="button" disabled={versionText === null} onClick={() => void copy()}>Copiar texto</button>
                      <button type="button" class="primary" disabled={busy || versionText === null || sameAsCurrent} onClick={() => void restore()}>
                        {busy ? "Restaurando…" : "Restaurar esta versión"}
                      </button>
                    </div>
                  </div>
                  {notice && <p class="banner warn" role="alert">{notice}</p>}
                  {sameAsCurrent && <p class="muted small">Esta versión tiene el mismo contenido que la nota actual.</p>}
                  {versionError && <p class="banner warn" role="alert">No se pudo leer la versión: {versionError}</p>}
                  {versionText === null && !versionError && <p class="muted" role="status">Leyendo la versión…</p>}
                  {versionText !== null && changedCount === 0 && <p class="muted">Sin diferencias con el texto actual de la nota.</p>}
                  {versionText !== null && changedCount > 0 && (
                    <div class="history-diff" tabIndex={0} role="region" aria-label="Diferencias con la nota actual">
                      <p class="muted small">Cambios al restaurar: las líneas con «−» se quitan y las que llevan «+» se ponen.</p>
                      {shownRows.map((r, i) => {
                        if (r.kind === "fold") return <div key={`f${i}`} class="hdiff-line hdiff-fold">… {r.count} líneas sin cambios</div>;
                        const sign = r.kind === "add" ? "+" : r.kind === "del" ? "−" : " ";
                        const label = r.kind === "add" ? "Línea que se añade: " : r.kind === "del" ? "Línea que se quita: " : "Línea sin cambios: ";
                        return (
                          <div key={`${r.kind}${i}`} class={`hdiff-line hdiff-${r.kind}`}>
                            <span class="hdiff-sign" aria-hidden="true">{sign}</span>
                            <span class="sr-only">{label}</span>
                            <span class="hdiff-text">{r.text || " "}</span>
                          </div>
                        );
                      })}
                      {rows.length > RESTORE_MAX && <p class="muted small">… y {rows.length - RESTORE_MAX} líneas más (la diferencia es demasiado grande para mostrarla entera).</p>}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

interface HistorySettingsState { usedBytes: number; limitBytes: number; versions: number; notes: number; enabled: boolean; restartedAt?: string }

/** Ajustes → Historial: cuánto ocupa, límite y borrar con confirmación. */
export function HistorySettingsPanel() {
  const [state, setState] = useState<HistorySettingsState | null>(null);
  const [limitMb, setLimitMb] = useState("200");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const refresh = async () => {
    try {
      const s = await api<HistorySettingsState>("GET", "/api/history/settings");
      setState(s);
      setLimitMb(String(Math.max(1, Math.round((s.limitBytes / 1_048_576) * 10) / 10)));
    } catch (e) { setError(errText(e)); }
  };
  useEffect(() => { void refresh(); }, []);

  const saveLimit = async (e: Event) => {
    e.preventDefault();
    const mb = Number(limitMb.replace(",", "."));
    if (!Number.isFinite(mb) || mb < 1) { setMessage(""); setError("El límite debe ser un número de 1 MB o más. No se ha cambiado."); return; }
    setBusy(true); setError(""); setMessage("");
    try {
      const s = await api<HistorySettingsState>("PUT", "/api/history/settings", { limitBytes: Math.round(mb * 1_048_576) });
      setState(s);
      setLimitMb(String(Math.round((s.limitBytes / 1_048_576) * 10) / 10));
      setMessage("Límite guardado.");
    } catch (err) { setError(errText(err)); }
    finally { setBusy(false); }
  };

  const clear = async () => {
    if (busy) return;
    const ok = await askConfirm({
      title: "¿Borrar todo el historial?",
      body: "Se borran las versiones guardadas y su copia comprimida. Tus notas actuales no se tocan. No se puede deshacer.",
      confirm: "Borrar historial",
      danger: true,
    });
    if (!ok) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const s = await api<HistorySettingsState>("POST", "/api/history/clear", {});
      setState(s);
      setMessage("Historial borrado. Las notas siguen intactas.");
    } catch (err) { setError(errText(err)); }
    finally { setBusy(false); }
  };

  const restarted = state?.restartedAt ? new Date(state.restartedAt).toLocaleString("es") : null;

  return (
    <section class="card history-settings">
      <div class="eyebrow">Historial de versiones</div>
      {!state && !error && <p class="muted">Cargando…</p>}
      {state && !state.enabled && <p class="banner warn" role="alert">El historial no está disponible ahora; se reintentará más tarde. Tus notas se guardan igual.</p>}
      {restarted && <p class="banner warn" role="status">El historial se reinició el {restarted} porque su base estaba dañada.</p>}
      {state && (
        <>
          <p><b>Ocupa {formatSize(state.usedBytes)}</b> de {formatSize(state.limitBytes)} · {state.versions} {state.versions === 1 ? "versión" : "versiones"} en {state.notes} {state.notes === 1 ? "nota" : "notas"}.</p>
          <p class="muted small">
            Al llegar al límite se borran primero las versiones más antiguas. Vaciar la papelera o borrar definitivamente una nota borra también su historial.
          </p>
          <form class="row history-limit" noValidate onSubmit={(e) => void saveLimit(e)}>
            <label class="field-lbl">Límite (MB)
              <input type="number" min="1" step="0.5" value={limitMb} disabled={busy} onInput={(e) => setLimitMb(e.currentTarget.value)} />
            </label>
            <button type="submit" class="primary" disabled={busy}>Guardar límite</button>
          </form>
          <div class="row">
            <button type="button" class="danger" disabled={busy || !state.enabled} onClick={() => void clear()}>Borrar historial…</button>
          </div>
          {message && <p class="muted" role="status">{message}</p>}
          {error && <p class="bad-text" role="alert">{error}</p>}
        </>
      )}
      {!state && error && <p class="bad-text" role="alert">{error}</p>}
    </section>
  );
}
