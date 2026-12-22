import { test } from "node:test";
import assert from "node:assert/strict";
import { MEETINGS_FOLDER, MeetingInputError, listMeetings, normalizeParticipants, parseMeetingInput } from "../src/core/meetings.ts";
import { Kioku } from "../src/core/kioku.ts";
import { tmpVault } from "./helpers.ts";

test("participantes: lista o texto con comas, sin @, sin vacíos ni repetidos", () => {
  assert.deepEqual(normalizeParticipants("Ana, @Luis ,, ana; Marta  López"), ["Ana", "Luis", "Marta López"]);
  assert.deepEqual(normalizeParticipants(["Ana", " ", "Pepe"]), ["Ana", "Pepe"]);
  assert.deepEqual(normalizeParticipants(undefined), []);
});

test("entrada de reunión: fecha y hora obligatorias y válidas; título por defecto", () => {
  assert.deepEqual(parseMeetingInput({ date: "2026-12-21", time: "09:30", participants: "Ana, Luis" }),
    { title: "Reunión 2026-12-21", date: "2026-12-21", time: "09:30", participants: ["Ana", "Luis"] });
  assert.throws(() => parseMeetingInput({ date: "21/12/2026", time: "09:30" }), MeetingInputError);
  assert.throws(() => parseMeetingInput({ date: "2026-12-21", time: "25:00" }), MeetingInputError);
  assert.throws(() => parseMeetingInput({ date: "2026-02-30", time: "10:00" }), MeetingInputError);
  assert.equal(parseMeetingInput({ date: "2028-02-29", time: "10:00" }).date, "2028-02-29");
});

test("createMeeting guarda en Meetings/ con fecha, hora y participantes; listMeetings las ordena por fecha y hora", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    const a = await j.createMeeting({ title: "Kickoff", date: "2026-12-01", time: "10:00", participants: ["Ana"] });
    await j.createMeeting({ title: "Revisión", date: "2026-12-15", time: "16:30", participants: ["Ana", "Luis"] });
    await j.createMeeting({ title: "Revisión temprana", date: "2026-12-15", time: "08:00", participants: [] });
    await j.createNote({ title: "Fuera", body: "x" });
    assert.ok(a.path.startsWith(`${MEETINGS_FOLDER}/`));
    const fm = j.index.getNote(a.path)!.fm;
    assert.equal(fm.date, "2026-12-01");
    assert.equal(fm.time, "10:00");
    assert.deepEqual(fm.participants, ["Ana"]);
    const list = listMeetings(j.index);
    assert.deepEqual(list.map((m) => m.title), ["Revisión", "Revisión temprana", "Kickoff"]);
    assert.deepEqual(list[0]!.participants, ["Ana", "Luis"]);
    assert.deepEqual(listMeetings(j.index, (p) => p.includes("Kickoff")).map((m) => m.title), ["Revisión", "Revisión temprana"]);
  } finally { j.close(); cleanup(); }
});
