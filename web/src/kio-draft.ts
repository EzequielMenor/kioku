// «Preguntar a Kio» sobre un elemento: deja la pregunta empezada en su chat. Nunca envía nada por su cuenta (igual que en el iPhone).
let draft = "";

export function draftAbout(path: string): void { draft = `Sobre la nota «${path}»: `; }

/** Deja en el chat un borrador ya escrito (p. ej. el plan del día) sin enviarlo. */
export function draftWith(text: string): void { draft = text; }

/** Se entrega una sola vez: al volver al chat más tarde el cuadro está vacío. */
export function takeDraft(): string {
  const text = draft;
  draft = "";
  return text;
}
