import { useState } from "preact/hooks";
import { api } from "./api.ts";
import { useApi } from "./hooks.ts";
import { recentKioActions } from "./kio-route.ts";
import type { UndoRecord } from "./types.ts";
import { undoneText } from "./series.ts";

type Say = (text: string, error?: boolean) => void;

function UndoLine({ a, say, onDone }: { a: UndoRecord; say: Say; onDone(): void }) {
  const [undone, setUndone] = useState(!!a.undone);
  const [busy, setBusy] = useState(false);
  return (
    <div class={`undo-line ${undone ? "undone" : ""}`}>
      <span>{a.summary}</span>
      <button class="mini" disabled={undone || busy} onClick={async () => {
        setBusy(true);
        try { const r = await api("POST", "/api/assistant/undo", { id: a.id }); setUndone(true); say(undoneText(r)); onDone(); }
        catch (e) { say((e as Error).message, true); }
        finally { setBusy(false); }
      }}>{undone ? "Deshecho" : "Deshacer"}</button>
    </div>
  );
}

/** Hoy: lo último que ha hecho Kio por su cuenta, para verlo de un vistazo y deshacerlo si no era lo que querías. */
export function KioRecent({ rev, say }: { rev: number; say: Say }) {
  const { data, reload } = useApi<UndoRecord[]>("/api/assistant/actions", rev);
  const recent = recentKioActions(data ?? []);
  if (!recent.length) return null;
  return (
    <section>
      <h2 class="sec">Lo último que ha hecho Kio <a class="muted small" href="#/asistente/actividad">ver todo</a></h2>
      <div class="kio-recent">{recent.map((a) => <UndoLine key={a.id} a={a} say={say} onDone={reload} />)}</div>
    </section>
  );
}
