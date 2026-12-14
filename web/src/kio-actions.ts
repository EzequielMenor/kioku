// Acciones de Kio sobre la nota abierta: cada una es una petición en lenguaje natural que nombra la nota por su ruta.
// Kio la lee con sus herramientas; reescribir o enlazar va siempre como propuesta que el usuario aprueba.

export type KioNoteAction = "summarize" | "improve" | "continue" | "connect";

export const KIO_NOTE_ACTIONS: { id: KioNoteAction; label: string; hint: string }[] = [
  { id: "summarize", label: "Resumir", hint: "Puntos clave de esta nota, sin tocarla" },
  { id: "improve", label: "Mejorar redacción", hint: "Propuesta de reescritura que revisas antes de aplicar" },
  { id: "continue", label: "Continuar escribiendo", hint: "Siguiente bloque con el mismo tono" },
  { id: "connect", label: "Sugerir conexiones", hint: "Notas relacionadas y enlaces [[…]] que añadir" },
];

export function kioNotePrompt(action: KioNoteAction, path: string): string {
  const n = `«${path}»`;
  switch (action) {
    case "summarize":
      return `Lee la nota ${n} y resúmemela en 3 a 5 puntos clave, con lo esencial y lo que quede pendiente. Respóndeme solo aquí: no cambies la nota.`;
    case "improve":
      return `Lee la nota ${n} y mejora su redacción (claridad, estructura, ortografía) sin cambiar su significado ni perder información, enlaces [[…]] ni propiedades. Hazlo como propuesta para que la revise antes de aplicarla.`;
    case "continue":
      return `Lee la nota ${n} y escribe el siguiente bloque para continuarla, con su mismo tono y formato. Enséñamelo aquí primero y espera a que te diga que sí antes de añadirlo al final.`;
    case "connect":
      return `Busca notas relacionadas con ${n} (usa related_notes y, si hace falta, search) y dime qué enlaces [[…]] tendría sentido añadir y por qué. Si alguno encaja, prepara una propuesta con esos enlaces; no cambies nada sin mi aprobación.`;
  }
}
