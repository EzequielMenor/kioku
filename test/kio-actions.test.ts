import { test } from "node:test";
import assert from "node:assert/strict";
import { KIO_NOTE_ACTIONS, kioNotePrompt } from "../web/src/kio-actions.ts";

test("acciones de Kio en la nota: cada una nombra la nota y deja claro qué puede cambiar", () => {
  assert.deepEqual(KIO_NOTE_ACTIONS.map((a) => a.id), ["summarize", "improve", "continue", "connect"]);
  const path = "Notas/Año & «x».md";
  for (const a of KIO_NOTE_ACTIONS) assert.ok(kioNotePrompt(a.id, path).includes(`«${path}»`), a.id);
  assert.match(kioNotePrompt("summarize", path), /no cambies la nota/i);
  assert.match(kioNotePrompt("improve", path), /propuesta/i);
  assert.match(kioNotePrompt("continue", path), /antes de añadir/i);
  assert.match(kioNotePrompt("connect", path), /related_notes/);
  assert.match(kioNotePrompt("connect", path), /propuesta/i);
});
