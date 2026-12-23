// Posponer una tarea desde la ficha lateral o la nota (escritorio y web móvil): mismas acciones que el aviso y Kio.
import { useState } from "preact/hooks";
import { api } from "./api.ts";
import { normalizeRemind, reminderInstant, type PostponeAction } from "../../src/core/notifications.ts";
import type { TrashSay } from "./trash.ts";

export interface PostponeResult { hash: string; due: string | null; remind: string | null }
export interface PostponeActionsProps {
  path: string;
  hash: string;
  /** Texto completo previo de la tarea: Deshacer lo devuelve tal cual, incluido un `remind` inválido. */
  text?: string;
  due?: unknown;
  remind?: unknown;
  status?: string;
  say?: TrashSay;
  /** La ficha o la nota recargan el dato tras posponer o deshacer. */
  onChanged?: (result: PostponeResult) => void;
}

const LABELS: Record<PostponeAction, string> = { "1h": "1 h", tomorrow: "Mañana", "next-week": "La semana que viene", someday: "Algún día" };
const ORDER: PostponeAction[] = ["1h", "tomorrow", "next-week", "someday"];
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function PostponeActions({ path, hash, text, due, remind, status, say, onChanged }: PostponeActionsProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (status === "done" || status === "dropped") return null;
  const hasReminder = reminderInstant(due, normalizeRemind(remind)) !== null;
  const actions = ORDER.filter((a) => a !== "1h" || hasReminder);
  const format = (due: string | null, time: string | null) => {
    const clean = normalizeRemind(time);
    return due ? `${due}${clean ? ` a las ${clean}` : ""}` : "algún día";
  };

  const run = async (action: PostponeAction) => {
    if (busy) return;
    setBusy(true);
    setError("");
    const beforeText = text;
    const prevDue = typeof due === "string" && due ? due : null;
    const prevRemind = typeof remind === "string" && remind ? remind : null;
    try {
      const result = await api<PostponeResult & { ok: boolean }>("POST", "/api/task/postpone", { path, action, hash });
      const done: PostponeResult = { hash: result.hash, due: result.due ?? null, remind: result.remind ?? null };
      onChanged?.(done);
      say?.(`Pospuesta: ${LABELS[action]} (${format(done.due, done.remind)})`, false, {
        label: "Deshacer",
        run: () => {
          void (async () => {
            try {
              const undo = beforeText !== undefined
                ? await api<{ hash: string }>("PUT", "/api/note", { path, text: beforeText, hash: done.hash })
                : await api<{ hash: string }>("POST", "/api/task/update", { path, hash: done.hash, due: prevDue, remind: prevRemind });
              onChanged?.({ hash: undo.hash, due: prevDue, remind: prevRemind });
              say?.("Posposición deshecha.");
            } catch (e) { say?.(errText(e), true); }
          })();
        },
      });
    } catch (e) {
      const message = errText(e);
      setError(message);
      say?.(message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section class="postpone" aria-label="Posponer tarea">
      <h3>Posponer</h3>
      <div class="postpone-actions" role="group" aria-label="Posponer">
        {actions.map((action) => (
          <button key={action} type="button" class="chip btn" data-postpone={action} disabled={busy} aria-label={`Posponer: ${LABELS[action]}`} onClick={() => void run(action)}>
            {LABELS[action]}
          </button>
        ))}
      </div>
      {error && <p class="bad-text small" role="alert">{error}</p>}
    </section>
  );
}
