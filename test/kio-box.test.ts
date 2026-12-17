import { test } from "node:test";
import assert from "node:assert/strict";
import { recentKioActions } from "../web/src/kio-route.ts";

test("Hoy · lo último de Kio: solo lo suyo (no la tabla), sin deshacer, de las últimas 48 h, como mucho tres y lo más reciente arriba", () => {
  const now = Date.parse("2026-11-16T12:00:00Z");
  const rec = (id: string, hoursAgo: number, extra: Record<string, unknown> = {}) => ({ id, ts: new Date(now - hoursAgo * 3_600_000).toISOString(), sessionId: "s", tool: "create_note", summary: id, files: [], ...extra });
  const list = [rec("a", 1), rec("b", 2, { undone: true }), rec("c", 3, { sessionId: "ui", tool: "database.rename-property" }), rec("d", 5), rec("e", 50), rec("f", 0.5), rec("g", 4)];
  assert.deepEqual(recentKioActions(list as never, now).map((r) => r.id), ["f", "a", "g"]);
});
