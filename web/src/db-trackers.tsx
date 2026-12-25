// Vistas visuales de seguimiento sobre una base en modo consulta: «habits» (rejilla de la semana) y «progress»
// (barras de lectura por grupo). Las filas siguen siendo notas Markdown; aquí solo se leen.
import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { enc, type Result } from "./db-common.ts";
import { daysOf, lastDays, readingTotals, streak } from "./trackers.ts";
import type { View } from "./types.ts";

const today = () => new Date().toLocaleDateString("sv");
const WEEKDAY = ["D", "L", "M", "X", "J", "V", "S"];
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export function Habits({ res, view }: { res: Result; view: View }) {
  const track = view.track ?? "Hechos";
  const now = today();
  const days = lastDays(now, 7);
  return (
    <div class="habits">
      <div class="habits-row habits-head" aria-hidden="true">
        <span />
        {days.map((d) => <span key={d} class={d === now ? "is-today" : ""}>{WEEKDAY[new Date(`${d}T12:00:00`).getDay()]}<small>{Number(d.slice(8))}</small></span>)}
        <span>Racha</span>
      </div>
      {res.rows.map((r) => {
        const done = new Set(daysOf(r.cells[track]));
        const s = streak([...done], now);
        return (
          <div key={r.path} class="habits-row">
            <a href={`#/nota/${enc(r.path)}`} class="habit-name">{r.title}</a>
            {days.map((d) => (
              <span key={d} class={`habit-day ${done.has(d) ? "on" : ""} ${d === now ? "is-today" : ""}`}
                role="img" aria-label={`${r.title}, ${d}: ${done.has(d) ? "hecho" : "sin hacer"}`} title={`${done.has(d) ? "Hecho" : "Sin hacer"}`} />
            ))}
            <span class={`habit-streak ${s ? "" : "muted"}`}>{s ? `${s} d` : "—"}</span>
          </div>
        );
      })}
      {!res.rows.length && <p class="muted">Aún no hay hábitos. Para añadir uno, pídeselo a Kio o usa «Captura rápida».</p>}
    </div>
  );
}

export function Progress({ res, view }: { res: Result; view: View }) {
  const track = view.track ?? "Leídos";
  const totalKey = view.total ?? "Capítulos";
  const all = readingTotals(res.rows, track, totalKey);
  const groups = res.groups?.length ? res.groups.map((g) => ({ key: g.key, rows: g.rows.map((r) => res.rows.find((x) => x.path === r.path)!) })) : [{ key: "", rows: res.rows }];
  return (
    <div class="reading">
      <section class="reading-total">
        <div><b>{all.pct}%</b> <span class="muted">· {all.read} de {all.total} · {all.done === 1 ? "1 terminado" : `${all.done} terminados`}</span></div>
        <div class="bar"><i style={{ width: `${all.pct}%` }} /></div>
      </section>
      {groups.map((g) => {
        const t = readingTotals(g.rows, track, totalKey);
        return (
          <section key={g.key}>
            {g.key && <h2 class="sec">{g.key} <span class="muted">{t.pct}%</span></h2>}
            <div class="books">
              {g.rows.map((r) => {
                const v = num(r.cells[track]), max = num(r.cells[totalKey]);
                const pct = max ? Math.round((Math.min(v, max) / max) * 100) : 0;
                return (
                  <div key={r.path} class={`book ${max && v >= max ? "done" : v ? "started" : ""}`}>
                    <a href={`#/nota/${enc(r.path)}`}>{r.title}</a>
                    <div class="bar"><i style={{ width: `${pct}%` }} /></div>
                    <div class="book-ctl" aria-label={`${v} de ${max || "?"}`}><span>{v}/{max || "?"}</span></div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** Los hábitos de hoy de la primera base que los tenga; `null` mientras carga o si no hay ninguno. */
export function useHabitsToday(rev: number): { path: string; rows: { path: string; title: string; on: boolean }[]; done: number; total: number } | null {
  const [data, setData] = useState<{ res: Result; track: string } | null>(null);
  useEffect(() => {
    let dead = false;
    void (async () => {
      const dbs = await api<{ path: string; views: View[] }[]>("GET", "/api/databases").catch(() => []);
      const db = dbs.find((d) => d.views.some((v) => v.kind === "habits"));
      if (!db) { if (!dead) setData(null); return; }
      const view = db.views.find((v) => v.kind === "habits")!;
      const res = await api<Result>("POST", "/api/database/query", { path: db.path, view: view.name }).catch(() => null);
      if (!dead && res) setData({ res, track: view.track ?? "Hechos" });
    })();
    return () => { dead = true; };
  }, [rev]);
  if (!data?.res.rows.length) return null;
  const now = today();
  const rows = data.res.rows.map((r) => ({ path: r.path, title: r.title, on: daysOf(r.cells[data.track]).includes(now) }));
  return { path: data.res.database.path, rows, done: rows.filter((r) => r.on).length, total: rows.length };
}

/** Hoy (móvil): los hábitos del día como fichas de consulta. Sin base de hábitos no ocupa sitio. */
export function HabitsToday({ rev }: { rev: number }) {
  const habits = useHabitsToday(rev);
  if (!habits) return null;
  return (
    <section>
      <h2 class="sec">Hábitos de hoy <a class="muted small" href={`#/bases/${enc(habits.path)}`}>ver semana</a></h2>
      <div class="habit-chips">
        {habits.rows.map((r) => (
          <span key={r.path} class={`habit-chip ${r.on ? "on" : ""}`} role="status" aria-label={`${r.title}: ${r.on ? "hecho hoy" : "sin hacer hoy"}`}>
            {r.on ? "✓ " : ""}{r.title}
          </span>
        ))}
      </div>
    </section>
  );
}
