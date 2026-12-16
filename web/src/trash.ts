import { api } from "./api.ts";
import { askConfirm } from "./dialogs.tsx";
import { isMobile } from "./role.ts";
import { deleteNote as deleteOffline } from "./offline/runtime.ts";

export type TrashSay = (text: string, error?: boolean, action?: { label: string; run(): void }) => void;
export type TrashGuard = <T>(fn: () => Promise<T>) => Promise<T | undefined>;

/** Confirm dialog shared by note/task/row deletion. */
export function confirmTrash(title: string): Promise<boolean> {
  const name = title.trim() || "esta nota";
  return askConfirm({
    title: `¿Mover «${name}» a la papelera?`,
    body: isMobile()
      ? "Va a la papelera de Kioku; podrás recuperarla desde el portátil."
      : "Va a la papelera de Kioku (.kioku/trash); podrás restaurarla desde Papelera.",
    confirm: "Mover a la papelera",
    danger: true,
  });
}

export async function deletePath(path: string): Promise<void> {
  if (isMobile()) await deleteOffline(path);
  else await api("POST", "/api/note/delete", { path });
}

/** Delete a note (desktop direct call, mobile durable queue) and offer undo on desktop. */
export async function trashNote(path: string, title: string, guard: TrashGuard, say: TrashSay): Promise<boolean> {
  const ok = await guard(async () => {
    if (!(await confirmTrash(title))) return false;
    await deletePath(path);
    return true;
  });
  if (!ok) return false;
  if (isMobile()) {
    say(typeof navigator !== "undefined" && navigator.onLine === false ? "En cola para la papelera." : "Movida a la papelera.");
    return true;
  }
  say("Movida a la papelera.", false, {
    label: "Deshacer",
    run: () => {
      void guard(async () => {
        await api("POST", "/api/note/restore", { path });
        say("Nota restaurada.");
      });
    },
  });
  return true;
}
