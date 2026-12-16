// Tipos y helpers puros de la memoria de Kio para la pantalla «Lo que sabe de ti».
import type { MemoryLegacyEntry, MemoryRecord, MemorySection } from "../../src/assistant/memory.ts";

export type { MemoryLegacyEntry, MemoryRecord, MemorySection };

export const MEMORY_SECTIONS: readonly MemorySection[] = ["Sobre ti", "Objetivos", "Preferencias", "Contexto"];

export interface MemoriesResponse {
  items: MemoryRecord[];
  total: number;
  essentialsCount: number;
  maxEssentials: number;
  maxEssentialTokens: number;
  unavailable?: string | null;
  legacyHermes: MemoryLegacyEntry[];
}

export function groupBySection(items: MemoryRecord[]): { section: MemorySection; items: MemoryRecord[] }[] {
  const out: { section: MemorySection; items: MemoryRecord[] }[] = [];
  for (const section of MEMORY_SECTIONS) {
    const sub = items.filter((i) => i.section === section);
    if (sub.length) out.push({ section, items: sub });
  }
  return out;
}
