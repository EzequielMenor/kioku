import { test } from "node:test";
import assert from "node:assert/strict";
import { filterMeetings, nextSlot, participantCounts, splitMeetings, type MeetingItem } from "../web/src/meetings-model.ts";

const m = (title: string, date: string, time: string, participants: string[]): MeetingItem => ({ path: `Meetings/${title}.md`, title, date, time, participants, mtime: 0 });
const ITEMS = [m("Ayer", "2026-12-19", "10:00", ["Ana", "Luis"]), m("Luego", "2026-12-20", "18:00", ["ana"]), m("Mañana", "2026-12-21", "09:00", ["Marta"]), m("Esta mañana", "2026-12-20", "08:00", [])];

test("reuniones: próximas en orden de llegada y pasadas de la más reciente a la más antigua", () => {
  const { upcoming, past } = splitMeetings(ITEMS, new Date(2026, 11, 20, 12, 0));
  assert.deepEqual(upcoming.map((x) => x.title), ["Luego", "Mañana"]);
  assert.deepEqual(past.map((x) => x.title), ["Esta mañana", "Ayer"]);
});

test("reuniones: participantes con recuento y filtro por participante o texto", () => {
  assert.deepEqual(participantCounts(ITEMS), [{ name: "Ana", count: 2 }, { name: "Luis", count: 1 }, { name: "Marta", count: 1 }]);
  assert.deepEqual(filterMeetings(ITEMS, { participant: "ANA", query: "" }).map((x) => x.title), ["Ayer", "Luego"]);
  assert.deepEqual(filterMeetings(ITEMS, { participant: null, query: "mart" }).map((x) => x.title), ["Mañana"]);
});

test("reunión nueva: propone la siguiente media hora", () => {
  assert.deepEqual(nextSlot(new Date(2026, 11, 20, 9, 10)), { date: "2026-12-20", time: "09:30" });
  assert.deepEqual(nextSlot(new Date(2026, 11, 20, 23, 45)), { date: "2026-12-21", time: "00:00" });
});
