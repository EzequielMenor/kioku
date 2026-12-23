// Construcción de URLs de adjuntos para la interfaz (siempre dentro de /api/attachment).
export function attachmentUrl(vaultPath: string): string {
  return `/api/attachment?path=${encodeURIComponent(vaultPath)}`;
}

export function attachmentNameUrl(name: string): string {
  return `/api/attachment?name=${encodeURIComponent(name)}`;
}

/** Destino Markdown tal como se escribió (relativo o desde la raíz) más la nota para resolverlo con existencia real. */
export function noteAttachmentUrl(notePath: string, rawDestination: string): string {
  return `/api/attachment?path=${encodeURIComponent(rawDestination)}&note=${encodeURIComponent(notePath)}`;
}
