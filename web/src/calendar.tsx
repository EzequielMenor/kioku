// Calendario en modo consulta: Día y Semana sobre la API en línea. Las altas y los cambios se piden a Kio o se hacen desde «Captura rápida».
import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import "./calendar.css";
import { DayGrid } from "./calendar-grid.tsx";
import { lsGet, lsSet } from "./api.ts";
import { getRole, isMobile } from "./role.ts";
import { DayPlanCard } from "./day-plan.tsx";
import { finishOccurrence, moveOccurrence, removeOccurrence, type OccurrenceScope } from "./calendar-occurrence.ts";
import type { TrashGuard, TrashSay } from "./trash.ts";
import { useApi } from "./hooks.ts";
import { localDate } from "../../src/core/dates.ts";
import { describeRecurrence, parseRecurrence } from "../../src/core/calendar-recurrence.ts";
import {
  allDayForDay, allDayRangeLabel, areaLabel, areaTextColor, countdown, dayTimeline, durationOf, filterAreas, formatDuration, freeMinutes, freeSummary,
  isAllDay, nextUp, nowMarker, occupancy, progress, projectLabel, rangeLabel, rowTimes, shiftDays, shiftView, stateGlyph, stateLabel, stateOf,
  viewRange, viewTitle, weekdayName, weekDays, type WeekPrefs,
  type AreaLabel, type ProjectLabel, type Scope,
} from "./calendar-model.ts";
import type { AreaRow, CalendarEntry, CalendarResponse, CalendarTask } from "./types.ts";

const enc = (p: string) => encodeURI(p);
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const dayNumber = (day: string) => Number(day.slice(8, 10));
const dayName = (day: string) => `${cap(weekdayName(day))} ${dayNumber(day)}`;
const hm = (minute: string) => minute.slice(11);

/** Reloj de la vista: la hora del servidor al cargar y el paso del tiempo desde entonces; se repinta cada 15 s. */
function useClock(serverNow: string | undefined): Date {
  const [, tick] = useState(0);
  const skew = useMemo(() => { const s = serverNow ? Date.parse(serverNow) - Date.now() : 0; return Number.isFinite(s) ? s : 0; }, [serverNow]);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 15_000); return () => clearInterval(t); }, []);
  return new Date(Date.now() + skew);
}

function useOnline(): boolean {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false);
    addEventListener("online", on); addEventListener("offline", off);
    return () => { removeEventListener("online", on); removeEventListener("offline", off); };
  }, []);
  return online;
}

// ───────────────────────────── Hoja de detalle ─────────────────────────────

const FOCUSABLE = "button, input, select, textarea, a[href], summary";

/** Diálogo modal: foco dentro (y atrapado), Esc y clic fuera cierran, el foco vuelve a quien lo abrió. En pantallas estrechas es una hoja inferior.
 *  El teclado se atiende en el documento, no en el contenedor: si el control enfocado se elimina o se desactiva (completar la tarea, enviar un formulario),
 *  el foco cae en <body> y un onKeyDown del contenedor ya no recibiría ni Esc ni Tab. */
function Sheet({ title, onClose, children }: { title: string; onClose(): void; children: ComponentChildren }) {
  const box = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const el = box.current!;
    const opener = document.activeElement as HTMLElement | null;
    const first = () => el.querySelector<HTMLElement>("[data-first]") ?? el;
    const tabbable = () => [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => !x.hasAttribute("disabled"));
    /** El foco está fuera de la hoja (p. ej. en <body>) o en un control ya desactivado. */
    const lost = () => { const at = document.activeElement as HTMLButtonElement | null; return !at || !el.contains(at) || at.disabled; };
    const keep = (e: FocusEvent) => { if (!el.contains(e.target as Node)) first().focus(); };
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation(); // los atajos globales de la app no deben dispararse con la hoja abierta
      if (e.key === "Escape") { e.preventDefault(); closeRef.current(); return; }
      if (e.key !== "Tab") return;
      const els = tabbable();
      if (!els.length) { e.preventDefault(); el.focus(); return; }
      const at = document.activeElement;
      if (lost()) { e.preventDefault(); els[e.shiftKey ? els.length - 1 : 0].focus(); }
      else if (e.shiftKey && (at === els[0] || at === el)) { e.preventDefault(); els[els.length - 1].focus(); }
      else if (!e.shiftKey && at === els[els.length - 1]) { e.preventDefault(); els[0].focus(); }
    };
    // Un control que se elimina o se desactiva suelta el foco: se devuelve a la hoja para que el teclado siga dentro.
    const watch = new MutationObserver(() => { if (lost()) el.focus(); });
    first().focus();
    watch.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
    document.addEventListener("focusin", keep);
    document.addEventListener("keydown", onKey);
    return () => {
      watch.disconnect();
      document.removeEventListener("focusin", keep);
      document.removeEventListener("keydown", onKey);
      (opener?.isConnected ? opener : document.querySelector<HTMLElement>(".cal h1"))?.focus();
    };
  }, []);
  return (
    <div class="scrim sheet-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) closeRef.current(); }}>
      <div class="modal sheet cal-sheet" role="dialog" aria-modal="true" aria-labelledby="cal-sheet-title" tabIndex={-1} ref={box}>
        <div class="cal-grab" aria-hidden="true" />
        <h2 id="cal-sheet-title">{title}</h2>
        {children}
      </div>
    </div>
  );
}

// ───────────────────────────── Piezas pequeñas ─────────────────────────────

const Badge = ({ p }: { p: ProjectLabel }) => <span class="cal-lname"><span class="cal-lb" aria-hidden="true">{p.code}</span>{p.name}</span>;
const AreaBadge = ({ area }: { area: AreaLabel }) => <span class="cal-lname"><span class="cal-lb" aria-hidden="true" style={area.color ? { backgroundColor: area.color, color: areaTextColor(area.color) } : undefined}>{area.code}</span>{area.name}</span>;
const CalendarBadge = ({ item }: { item: CalendarEntry }) => <span class="cal-lname cal-extbadge"><span class="cal-lb" aria-hidden="true" style={item.calendarColor ? { backgroundColor: item.calendarColor, color: areaTextColor(item.calendarColor) } : undefined}>◆</span>{item.calendarName ?? "Externo"}</span>;
const Pill = ({ item }: { item: CalendarEntry }) => <span class={`cal-pill st-${item.state}`}><i aria-hidden="true">{stateGlyph(item.state)}</i> {stateLabel(item.state)}</span>;
const KindTag = ({ item }: { item: CalendarEntry }) => <span class={`cal-kd ${item.kind}${item.external ? " ext" : ""}`}>{item.external ? "◆ Externo" : item.kind === "event" ? "◆ Evento" : "Bloque"}</span>;
const updatedLabel = (iso: string | null | undefined): string => {
  if (!iso) return "nunca";
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleString("es-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : iso;
};

/** Franja de todo el día: por fechas, sin hora, separada de la rejilla horaria. */
function AllDayStrip({ items, onOpen }: { items: CalendarEntry[]; onOpen(path: string): void }) {
  if (!items.length) return null;
  return (
    <section class="cal-allday" aria-label="Todo el día">
      <span class="cal-adlabel">Todo el día</span>
      <div class="cal-adlist">
        {items.map((i) => (
          <button key={i.path} type="button" class={`cal-adchip st-${i.state} ${i.kind}${i.external ? " external" : ""}`} aria-haspopup="dialog" onClick={() => onOpen(i.path)}
            style={{ borderLeftColor: (i.calendarColor ?? i.areaColor) ?? "var(--line2)" }}>
            <b>{i.kind === "event" || i.external ? "◆ " : ""}{i.title}</b>
            {i.external && <small class="cal-exttag">Externo{i.calendarName ? ` · ${i.calendarName}` : ""}</small>}
            {i.repeat && <small aria-label="Se repite">↻</small>}
          </button>
        ))}
      </div>
    </section>
  );
}

/** Estado de la actividad en curso o sin terminar, solo como lectura. */
function LiveStatus({ item, now }: { item: CalendarEntry; now: Date }) {
  const pct = progress(item, now);
  return (
    <div class="cal-live">
      {item.state === "active" && (
        <>
          <div class="cal-bar" role="progressbar" aria-label="Avance de la actividad en curso" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><i style={{ width: `${pct}%` }} /></div>
          <div class="cal-barl"><span>{hm(item.start)}</span><span>{item.end.slice(0, 10) === item.start.slice(0, 10) ? hm(item.end) : rangeLabel(item).split(" → ")[1]}</span></div>
        </>
      )}
      {item.state === "unfinished" && <p class="cal-note">No se terminó a su hora.</p>}
    </div>
  );
}

// ───────────────────────────── Vista ─────────────────────────────

export function CalendarView({ rev, guard, say }: { rev: number; guard?: TrashGuard; say?: TrashSay }) {
  const [scope, setScopeRaw] = useState<Scope>(() => (lsGet("calendar.scope") === "semana" ? "semana" : "dia"));
  const [day, setDay] = useState(() => localDate(new Date()));
  const [dayView, setDayViewRaw] = useState<"grid" | "list">(() => (lsGet("calendar.dayView") === "list" ? "list" : "grid"));
  const setDayView = (view: "grid" | "list") => { setDayViewRaw(view); lsSet("calendar.dayView", view); };
  const [areaFilter, setAreaFilter] = useState<string | null>(null);
  const [detailPath, setDetailPath] = useState<string | null>(null);
  const online = useOnline();
  const [week, setWeekRaw] = useState<WeekPrefs>(() => ({ start: lsGet("calendar.weekStart") === "domingo" ? "domingo" : "lunes", weekend: lsGet("calendar.weekend") !== "oculto" }));
  const setWeek = (w: WeekPrefs) => { setWeekRaw(w); lsSet("calendar.weekStart", w.start); lsSet("calendar.weekend", w.weekend ? "visible" : "oculto"); };
  const range = viewRange(scope, day, week);
  const { data, error, reload } = useApi<CalendarResponse>(`/api/calendar?from=${range.from}&to=${range.to}`, rev);
  const now = useClock(data?.now);
  const today = localDate(now);
  const days = scope === "dia" ? [day] : weekDays(day, week);
  const items = (data?.items ?? []).map((i) => ({ ...i, state: stateOf(i, now) }));
  const allDayItems = items.filter(isAllDay);
  const timedItems = items.filter((i) => !isAllDay(i));
  const tasks = data?.tasks ?? [];
  const areas: AreaRow[] = data?.areas ?? [];
  const shown = filterAreas(timedItems, areaFilter);
  const setScope = (s: Scope) => { setScopeRaw(s); lsSet("calendar.scope", s); };
  const openDay = (d: string) => { setDay(d); setScope("dia"); };
  const closeDetail = () => setDetailPath(null);
  const upcoming = days.includes(today) ? nextUp(timedItems, now) : null;
  const detail = detailPath ? items.find((i) => i.path === detailPath) : undefined;

  return (
    <div class="page cal">
      <header class="page-head">
        <div>
          <h1 tabIndex={-1}>Calendario</h1>
          <div class="muted small" aria-live="polite">{viewTitle(scope, day, week, today)}</div>
        </div>
        <div class="row cal-tools">
          <div class="seg" role="group" aria-label="Alcance">
            {(["dia", "semana"] as const).map((s) => <button key={s} class={scope === s ? "on" : ""} aria-pressed={scope === s} onClick={() => setScope(s)}>{s === "dia" ? "Día" : "Semana"}</button>)}
          </div>
          {scope === "dia" && <div class="seg" role="group" aria-label="Vista del día">
            {(["grid", "list"] as const).map((view) => <button key={view} class={dayView === view ? "on" : ""} aria-pressed={dayView === view} onClick={() => setDayView(view)}>{view === "grid" ? "Horas" : "Lista"}</button>)}
          </div>}
          {scope === "semana" && (
            <div class="cal-weekopts row" role="group" aria-label="Opciones de la semana">
              <label><input type="checkbox" checked={week.weekend} onChange={(e) => setWeek({ ...week, weekend: e.currentTarget.checked })} /> Fin de semana</label>
              <label>Empieza el <select value={week.start} disabled={!week.weekend} onChange={(e) => setWeek({ ...week, start: e.currentTarget.value === "domingo" ? "domingo" : "lunes" })}><option value="lunes">lunes</option><option value="domingo">domingo</option></select></label>
            </div>
          )}
          <div class="cal-step" role="group" aria-label="Moverse por el calendario">
            <button aria-label={scope === "dia" ? "Día anterior" : "Semana anterior"} onClick={() => setDay(shiftView(scope, day, -1))}>‹</button>
            <button onClick={() => setDay(today)}>Hoy</button>
            <button aria-label={scope === "dia" ? "Día siguiente" : "Semana siguiente"} onClick={() => setDay(shiftView(scope, day, 1))}>›</button>
          </div>
        </div>
      </header>

      <p class="cal-note cal-orient">Para crear, cambiar o mover actividades, pídeselo a Kio o usa «Captura rápida» (<kbd>c</kbd>).</p>

      <label class="cal-jump">
        Ir a una fecha
        <input type="date" value={day} aria-label="Ir a una fecha" onInput={(e) => { const value = e.currentTarget.value; if (/^(?:19|20|21)\d{2}-\d{2}-\d{2}$/.test(value)) setDay(value); }} />
      </label>

      {!online && <p class="cal-alert" role="status">Sin conexión: el calendario necesita conexión para consultarse.</p>}
      {error && (
        <div class="cal-alert" role="alert">
          <span><b>No se pudo cargar el calendario.</b> {online ? error : "Sin conexión: el calendario solo funciona en línea."}</span>
          <button onClick={reload}>Reintentar</button>
        </div>
      )}
      {data && data.invalid.length > 0 && (
        <p class="cal-warn" role="status">
          △ {data.invalid.length === 1 ? "Una nota de Calendario/ no se puede leer y no aparece" : `${data.invalid.length} notas de Calendario/ no se pueden leer y no aparecen`}:{" "}
          {data.invalid.map((n, i) => <span key={n.path}>{i > 0 && ", "}<a href={`#/nota/${enc(n.path)}`}>{n.path}</a></span>)}. Revisa su fecha, fin o tipo.
        </p>
      )}
      {data?.externalCalendars?.filter((c) => c.status === "error").map((c) => (
        <p key={c.id} class="cal-warn cal-extwarn" role="status">
          △ No se pudo actualizar «{c.name}»: {c.error ?? "el calendario no responde"}. {c.lastSuccess ? `Se muestran los últimos eventos descargados (${updatedLabel(c.lastSuccess)}).` : "Aún no hay una copia descargada."}
        </p>
      ))}
      {data?.externalCalendars && data.externalCalendars.length > 0 && (
        <p class="cal-note cal-extwhen">
          Calendarios externos: {data.externalCalendars.map((c) => `${c.name} (${c.status === "ok" ? `actualizado ${updatedLabel(c.lastSuccess)}` : `falló; última copia ${updatedLabel(c.lastSuccess)}`})`).join(" · ")}
        </p>
      )}
      {!data && !error && <div class="empty muted">Cargando…</div>}

      {data && (
        <div class="cal-body">
          {upcoming && (
            <p class="cal-ticker" role="status">
              <span class="cal-eyebrow">Siguiente</span>
              <b>{upcoming.item.start.slice(0, 10) === today ? "" : `${weekdayName(upcoming.item.start.slice(0, 10))} `}{hm(upcoming.item.start)} · {upcoming.item.title}</b>
              <span>en {formatDuration(upcoming.minutes)}.</span>
              {upcoming.freeBefore !== null && <span class="muted">Antes tienes {formatDuration(upcoming.freeBefore)} libres.</span>}
            </p>
          )}
          {scope === "dia" && day === today && !isMobile() && say && <DayPlanCard rev={rev} say={say} />}
          {areas.length > 0 && <div class="chips" role="group" aria-label="Filtrar por área">
            <button class={`chip btn ${areaFilter === null ? "on" : ""}`} aria-pressed={areaFilter === null} onClick={() => setAreaFilter(null)}>Todos</button>
            {areas.map((a) => (
              <button key={a.path} class={`chip btn ${areaFilter === a.path ? "on" : ""}`} aria-pressed={areaFilter === a.path} onClick={() => setAreaFilter(a.path)}><AreaBadge area={areaLabel({ areaPath: a.path, areaTitle: a.title, areaColor: a.color })} /></button>
            ))}
            <button class={`chip btn ${areaFilter === "" ? "on" : ""}`} aria-pressed={areaFilter === ""} onClick={() => setAreaFilter("")}><AreaBadge area={areaLabel({ areaPath: null, areaTitle: null, areaColor: null })} /></button>
          </div>}

          {scope === "semana" && (
            <>
              <div class="cal-wstrip" role="group" aria-label="Resumen de la semana" style={{ "--cal-days": days.length }}>
                {days.map((d) => {
                  const marker = nowMarker(d, now), free = d < today ? "Pasado" : `${formatDuration(freeMinutes(timedItems, d, now))} libres`;
                  return (
                    <button key={d} class={`cal-wsd ${d === today ? "today" : ""}`} aria-label={`${dayName(d)}: ${free}. Ver solo este día`} onClick={() => openDay(d)}>
                      <span class="cal-wsn"><b>{dayName(d).slice(0, 3)} {dayNumber(d)}</b>{d === today && <small>Hoy</small>}</span>
                      <span class="cal-wbar" aria-hidden="true">
                        {occupancy(timedItems, d).map((s) => <i key={s.path} class={`cal-sg ${s.kind}`} style={{ left: `${s.left}%`, width: `${s.width}%`, color: s.color ?? "var(--muted)" }} />)}
                        {marker !== null && <i class="cal-wnow" style={{ left: `${marker}%` }} />}
                      </span>
                      <small class="cal-wsf">{free}</small>
                    </button>
                  );
                })}
              </div>
              <p class="cal-legend">Cada barra es el día de 07:00 a 22:00 y lo lleno está ocupado. Pulsa un día para verlo solo.</p>
            </>
          )}
          {scope === "dia" && <p class="cal-free">{freeSummary(timedItems, day, now)}</p>}
          {scope === "dia" && (
            <AllDayStrip items={allDayForDay(allDayItems, day)} onOpen={(path) => setDetailPath(path)} />
          )}

          {scope === "dia" && dayView === "grid" ? <DayGrid day={day} items={shown} now={now} today={today} onOpen={(path) => setDetailPath(path)} /> : <section class="cal-board" aria-label={scope === "dia" ? "Actividades del día en orden" : "Actividades de la semana en orden"}>
            {days.map((d) => {
              const rows = dayTimeline(timedItems, shown, d, now);
              return (
                <div key={d}>
                  {scope === "semana" && (
                    <div class="cal-dayhead">
                      <b>{dayName(d)}</b>{d === today && <span class="cal-pill st-active">Hoy</span>}
                      <span class="cal-dhs">{d < today ? "Día pasado" : `${formatDuration(freeMinutes(timedItems, d, now))} libres`}</span>
                      <button class="mini" onClick={() => openDay(d)}>Ver solo este día</button>
                    </div>
                  )}
                  {scope === "semana" && <AllDayStrip items={allDayForDay(allDayItems, d)} onOpen={(path) => setDetailPath(path)} />}
                  <ul class="cal-list">
                    {!rows.some((r) => r.type === "item") && <li class="cal-empty">{areaFilter === null ? "Nada programado." : "Nada de esta área."}</li>}
                    {rows.map((r) => r.type === "gap" ? (
                      <li key={`g${r.gap.start}`} class="cal-gap">
                        <span class="cal-time"><b>{hm(r.gap.start)}</b><small>hasta {hm(r.gap.end)}</small></span>
                        <span class="cal-gapt">Tiempo libre · {formatDuration(r.gap.minutes)}</span>
                      </li>
                    ) : (
                      <ActivityRow key={`${r.item.path}@${d}`} item={r.item} day={d} continued={r.continued} taskTitle={tasks.find((t) => t.path === r.item.taskPath)?.title} now={now}
                        onOpen={() => setDetailPath(r.item.path)}>
                        {(r.item.state === "active" || r.item.state === "unfinished") && <LiveStatus item={r.item} now={now} />}
                      </ActivityRow>
                    ))}
                  </ul>
                </div>
              );
            })}
          </section>}
        </div>
      )}

      {detail && (
        <Sheet title={detail.title} onClose={closeDetail}>
          <Detail item={detail} tasks={tasks} now={now} onClose={closeDetail} onChanged={() => reload()} guard={guard} say={say} />
        </Sheet>
      )}
    </div>
  );
}

// ───────────────────────────── Fila de actividad ─────────────────────────────

function ActivityRow({ item, day, continued, taskTitle, now, onOpen, children }: {
  item: CalendarEntry; day: string; continued: boolean; taskTitle?: string; now: Date; onOpen(): void; children?: ComponentChildren;
}) {
  const cd = countdown(item, now), area = areaLabel(item), times = rowTimes(item, day);
  return (
    <li class={`cal-item st-${item.state} ${item.kind} ${continued ? "carried" : ""}${item.external ? " external" : ""}`} style={{ borderLeft: `1px solid ${(item.calendarColor ?? area.color) ?? "var(--line2)"}` }}>
      <button type="button" class="cal-main" aria-haspopup="dialog" onClick={onOpen}>
        <span class="cal-time"><b class={continued ? "word" : ""}>{times.big}</b><small>{times.small}</small></span>
        <span class="cal-act">
          <span class="cal-at">{item.title}</span>
          <span class="cal-sub"><KindTag item={item} /><span class="cal-mdur">{formatDuration(durationOf(item))}</span>{item.transparent && <span class="cal-exttag">No ocupa hueco</span>}{item.taskPath && <span class="cal-tk">→ {taskTitle ?? "con tarea"}</span>}</span>
        </span>
        <span class="cal-proj">{item.external ? <CalendarBadge item={item} /> : <AreaBadge area={area} />}</span>
        <span class="cal-dur">{formatDuration(durationOf(item))}</span>
        <span class="cal-when">
          {cd && <><span class="cal-big">{cd.big}</span><span class="cal-unit">{cd.unit}</span></>}
          <Pill item={item} />
        </span>
      </button>
      {children}
    </li>
  );
}

// ───────────────────────────── Contenido de la hoja ─────────────────────────────

function Detail({ item, tasks, now, onClose, onChanged, guard, say }: { item: CalendarEntry; tasks: CalendarTask[]; now: Date; onClose(): void; onChanged?(): void; guard?: TrashGuard; say?: TrashSay }) {
  const task = item.taskPath ? tasks.find((t) => t.path === item.taskPath) : undefined;
  const cd = item.all_day ? null : countdown(item, now);
  const rec = item.repeat ? parseRecurrence(item.repeat) : null;
  const [scope, setScope] = useState<OccurrenceScope>("occurrence");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const recurring = Boolean(item.repeat && item.occurrence && item.seriesPath);
  const act = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setErr(null);
    try {
      await fn();
      onChanged?.();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const move = (n: number) => { const range = shiftDays(item, n); return act(() => moveOccurrence(item, scope, range.start, range.end)); };
  const finish = () => act(() => finishOccurrence(item, "occurrence"));
  const remove = () => act(async () => { await removeOccurrence(item, scope, { say, guard, onChanged }); });
  if (item.external) {
    return (
      <>
        <div class="cal-sub"><KindTag item={item} /><Pill item={item} /><CalendarBadge item={item} /></div>
        {!item.all_day && (item.state === "active" || item.state === "unfinished") && <LiveStatus item={item} now={now} />}
        <p class="cal-when-line">
          {item.all_day ? `Todo el día · ${allDayRangeLabel(item)}` : `${dayName(item.start.slice(0, 10))} · ${rangeLabel(item)} · ${formatDuration(durationOf(item))}`}
          {cd ? ` · ${cd.big} ${cd.unit}` : ""}
        </p>
        <section class="cal-rel">
          <span class="cal-eyebrow">Calendario externo</span>
          <p class="cal-note">Solo lectura: este evento viene de «{item.calendarName ?? "un calendario externo"}» y no se puede mover, quitar, terminar ni enlazar a una tarea desde Kioku. Los cambios se hacen en el servicio de origen (Google, iCloud u Outlook).</p>
          {item.transparent && <p class="cal-note">No ocupa hueco: está marcado como transparente en el calendario original.</p>}
          {item.repeat && <p class="cal-note">↻ Se repite según la regla de su calendario.</p>}
          {item.repeatError && <p class="cal-warn" role="status">△ {item.repeatError}</p>}
          {item.description && <p class="cal-extdesc">{item.description}</p>}
          <p class="muted small">Contenido externo no fiable: se muestra como texto, sin enlaces activos.</p>
        </section>
        <div class="cal-acts end"><button data-first onClick={onClose}>Cerrar</button></div>
      </>
    );
  }
  return (
    <>
      <div class="cal-sub"><KindTag item={item} /><Pill item={item} /><AreaBadge area={areaLabel(item)} /><Badge p={projectLabel(item)} /></div>
      {!item.all_day && (item.state === "active" || item.state === "unfinished") && <LiveStatus item={item} now={now} />}
      <p class="cal-when-line">
        {item.all_day
          ? `Todo el día · ${allDayRangeLabel(item)}`
          : `${dayName(item.start.slice(0, 10))} · ${rangeLabel(item)} · ${formatDuration(durationOf(item))}`}
        {cd ? ` · ${cd.big} ${cd.unit}` : ""}
      </p>
      {(item.repeat || item.repeatError || item.tz || (item.occurrence && item.seriesPath)) && (
        <section class="cal-rel">
          <span class="cal-eyebrow">Repetición y zona</span>
          {item.repeat && <p class="cal-note">↻ Se repite{item.repeatError ? "" : rec?.ok ? `: ${describeRecurrence(rec.rule)}` : ""}.</p>}
          {item.repeatError && <p class="cal-warn" role="status">△ {item.repeatError}</p>}
          {item.tz && <p class="cal-note">Zona horaria: {item.tz} (la cita se fija en esa zona aunque cambie la del ordenador).</p>}
          {item.occurrence && item.seriesPath && <p class="cal-note">Es una ocurrencia de la serie (original: {item.occurrence.replace("T", " ")}).</p>}
        </section>
      )}
      {item.projectPath && <p class="small"><a href={`#/proyecto/${enc(item.projectPath)}`}>Abrir proyecto</a></p>}

      {item.taskPath ? (
        <section class="cal-rel">
          <span class="cal-eyebrow">Trabaja sobre la tarea</span>
          <a class="cal-ttl" href={`#/nota/${enc(item.taskPath)}`}>{task?.title ?? item.taskPath.replace(/^.*\//, "").replace(/\.md$/i, "")}</a>
          <p class="muted small">
            {task ? [task.status === "doing" ? "En curso" : task.status === "done" ? "Hecha" : task.status === "dropped" ? "Descartada" : "Pendiente", task.estimate ? `~${formatDuration(task.estimate)}` : null, task.due ? `vence ${task.due}` : null].filter(Boolean).join(" · ") : "Ya no está pendiente (hecha o descartada)."}
          </p>
        </section>
      ) : (
        <section class="cal-rel loose">
          <span class="cal-eyebrow">{item.kind === "event" ? "Evento" : "Sin tarea asociada"}</span>
          <span class="cal-note">{item.kind === "event" ? "Los eventos son compromisos con horario y no necesitan una tarea." : "Es un bloque suelto: reserva tiempo sin estar atado a una tarea."}</span>
        </section>
      )}

      {recurring && (
        <section class="cal-sect cal-scope">
          <span class="cal-eyebrow">Aplicar el cambio a</span>
          <div class="seg" role="group" aria-label="Alcance del cambio">
            <button type="button" class={scope === "occurrence" ? "on" : ""} aria-pressed={scope === "occurrence"} onClick={() => setScope("occurrence")}>Solo esta</button>
            <button type="button" class={scope === "series" ? "on" : ""} aria-pressed={scope === "series"} onClick={() => setScope("series")}>Todas</button>
          </div>
          <div class="cal-acts">
            <button type="button" disabled={busy} onClick={() => void move(-1)}>Un día antes</button>
            <button type="button" disabled={busy} onClick={() => void move(1)}>Un día después</button>
            {item.kind === "block" && scope === "occurrence" && <button type="button" disabled={busy} onClick={() => void finish()}>Terminar</button>}
            {getRole() === "full" && <button type="button" class="danger" disabled={busy} onClick={() => void remove()}>Quitar</button>}
          </div>
          {err && <p class="cal-warn" role="alert">{err}</p>}
        </section>
      )}
      <section class="cal-sect">
        <span class="cal-fl">Consulta</span>
        <p class="cal-note">
          {recurring
            ? "El resto del calendario es de consulta: estos botones solo cambian la ocurrencia elegida o toda su serie. Para crear o cambiar otras actividades, pídeselo a Kio o usa «Captura rápida»."
            : "Para crear, cambiar, mover o quitar actividades, pídeselo a Kio o usa «Captura rápida». Este calendario es de solo consulta."}
        </p>
      </section>
      <div class="cal-acts end"><button data-first onClick={onClose}>Cerrar</button></div>
    </>
  );
}
