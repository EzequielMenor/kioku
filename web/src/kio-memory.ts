// La nota Kio/Memoria.md vista como lista de recuerdos.
export interface MemoryEntry { section: string; text: string; line: number }

export function memoryEntries(note: string): MemoryEntry[] {
  let section = "";
  return note.split("\n").flatMap((l, line) => {
    const h = /^##\s+(.+)$/.exec(l), e = /^- (.+)$/.exec(l);
    if (h) section = h[1].trim();
    return e && section ? [{ section, text: e[1].trim(), line }] : [];
  });
}

export const withoutEntry = (note: string, e: MemoryEntry): string => note.split("\n").filter((_, i) => i !== e.line).join("\n");
