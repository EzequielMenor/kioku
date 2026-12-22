// Lógica pura de la pantalla de Reuniones: próximas y pasadas, participantes y filtro.
import type { MeetingItem } from "../../src/core/meetings.ts";

export type { MeetingItem };

const when = (m: MeetingItem) => `${m.date ?? new Date(m.mtime).toLocaleDateString("sv")} ${m.time ?? "00:00"}`;

/** Próximas (de la más cercana a la más lejana) y pasadas (de la más reciente a la más antigua) respecto a `now` en hora local. */
export function splitMeetings(items: readonly MeetingItem[], now: Date): { upcoming: MeetingItem[]; past: MeetingItem[] } {
  const pad = (n: number) => String(n).padStart(2, "0");
  const cut = `${now.toLocaleDateString("sv")} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const upcoming = items.filter((m) => when(m) >= cut).sort((a, b) => when(a).localeCompare(when(b)));
  const past = items.filter((m) => when(m) < cut).sort((a, b) => when(b).localeCompare(when(a)));
  return { upcoming, past };
}

/** Todos los participantes con su número de reuniones, los más frecuentes primero. */
export function participantCounts(items: readonly MeetingItem[]): { name: string; count: number }[] {
  const counts = new Map<string, { name: string; count: number }>();
  for (const m of items) for (const p of m.participants) {
    const key = p.toLocaleLowerCase("es");
    const cur = counts.get(key);
    if (cur) cur.count++; else counts.set(key, { name: p, count: 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "es"));
}

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Filtra por participante (exacto, sin distinguir mayúsculas) y por texto en el título o en los participantes. */
export function filterMeetings(items: readonly MeetingItem[], opts: { participant: string | null; query: string }): MeetingItem[] {
  const q = fold(opts.query.trim());
  const who = opts.participant ? fold(opts.participant) : null;
  return items.filter((m) => (!who || m.participants.some((p) => fold(p) === who)) && (!q || fold(m.title).includes(q) || m.participants.some((p) => fold(p).includes(q))));
}

/** Hora por defecto de una reunión nueva: la siguiente media hora en punto. */
export function nextSlot(now: Date): { date: string; time: string } {
  const d = new Date(now);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() < 30 ? 30 : 60);
  return { date: d.toLocaleDateString("sv"), time: `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}` };
}
