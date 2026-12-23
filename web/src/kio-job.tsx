// «Deshacer todo»: lo que Kio hizo en una petición se deshace de una vez (solo en el ordenador; el móvil deshace acción por acción).
import { useState } from "preact/hooks";
import { api } from "./api.ts";
import { askConfirm } from "./dialogs.tsx";
import { isMobile } from "./role.ts";
import type { UndoRecord } from "./types.ts";

export function UndoJobButton({ actions, say, onDone }: { actions: UndoRecord[]; say(text: string, error?: boolean): void; onDone?(): void | Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const live = actions.filter((a) => !a.undone);
  const sessionId = live[0]?.sessionId;
  if (isMobile() || live.length < 2 || !sessionId || live.some((a) => a.sessionId !== sessionId)) return null;
  const run = async () => {
    if (!(await askConfirm({ title: "Deshacer todo este trabajo", body: `Se deshacen los ${live.length} cambios que hizo Kio en esta respuesta. Si editaste alguna de esas notas después, no se toca nada.`, confirm: "Deshacer todo" }))) return;
    setBusy(true);
    try {
      const r = await api<{ undone: UndoRecord[] }>("POST", "/api/assistant/undo-job", { sessionId });
      say([`Deshechos ${r.undone.length} cambios.`, ...r.undone.flatMap((u) => u.warnings ?? [])].join(" "));
      await onDone?.();
    } catch (e) { say((e as Error).message, true); }
    finally { setBusy(false); }
  };
  return <button class="mini undo-job" disabled={busy} onClick={() => void run()}>Deshacer todo ({live.length})</button>;
}
