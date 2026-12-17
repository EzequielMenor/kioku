// Calendario en modo consulta: Día y Semana sobre la API en línea. Las altas y los cambios se piden a Kio o se hacen desde «Captura rápida».
import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import "./calendar.css";
import { DayGrid } from "./calendar-grid.tsx";
import { lsGet, lsSet } from "./api.ts";
import { useApi } from "./hooks.ts";
import { localDate } from "../../src/core/dates.ts";
import {
  areaLabel, areaTextColor, countdown, dayTimeline, durationOf, filterAreas, formatDuration, freeMinutes, freeSummary,
  nextUp, nowMarker, occupancy, progress, projectLabel, rangeLabel, rowTimes, shiftView, stateGlyph, stateLabel, stateOf,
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
const Pill = ({ item }: { item: CalendarEntry }) => <span class={`cal-pill st-${item.state}`}><i aria-hidden="true">{stateGlyph(item.state)}</i> {stateLabel(item.state)}</span>;
const KindTag = ({ item }: { item: CalendarEntry }) => <span class={`cal-kd ${item.kind}`}>{item.kind === "event" ? "◆ Evento" : "Bloque"}</span>;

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

export function CalendarView({ rev }: { rev: number; guard?: unknown; say?: unknown }) {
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
  const tasks = data?.tasks ?? [];
  const areas: AreaRow[] = data?.areas ?? [];
  const shown = filterAreas(items, areaFilter);
  const setScope = (s: Scope) => { setScopeRaw(s); lsSet("calendar.scope", s); };
  const openDay = (d: string) => { setDay(d); setScope("dia"); };
  const closeDetail = () => setDetailPath(null);
  const upcoming = days.includes(today) ? nextUp(items, now) : null;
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
                  const marker = nowMarker(d, now), free = d < today ? "Pasado" : `${formatDuration(freeMinutes(items, d, now))} libres`;
                  return (
                    <button key={d} class={`cal-wsd ${d === today ? "today" : ""}`} aria-label={`${dayName(d)}: ${free}. Ver solo este día`} onClick={() => openDay(d)}>
                      <span class="cal-wsn"><b>{dayName(d).slice(0, 3)} {dayNumber(d)}</b>{d === today && <small>Hoy</small>}</span>
                      <span class="cal-wbar" aria-hidden="true">
                        {occupancy(items, d).map((s) => <i key={s.path} class={`cal-sg ${s.kind}`} style={{ left: `${s.left}%`, width: `${s.width}%`, color: s.color ?? "var(--muted)" }} />)}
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
          {scope === "dia" && <p class="cal-free">{freeSummary(items, day, now)}</p>}

          {scope === "dia" && dayView === "grid" ? <DayGrid day={day} items={shown} now={now} today={today} onOpen={(path) => setDetailPath(path)} /> : <section class="cal-board" aria-label={scope === "dia" ? "Actividades del día en orden" : "Actividades de la semana en orden"}>
            {days.map((d) => {
              const rows = dayTimeline(items, shown, d, now);
              return (
                <div key={d}>
                  {scope === "semana" && (
                    <div class="cal-dayhead">
                      <b>{dayName(d)}</b>{d === today && <span class="cal-pill st-active">Hoy</span>}
                      <span class="cal-dhs">{d < today ? "Día pasado" : `${formatDuration(freeMinutes(items, d, now))} libres`}</span>
                      <button class="mini" onClick={() => openDay(d)}>Ver solo este día</button>
                    </div>
                  )}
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
          <Detail item={detail} tasks={tasks} now={now} onClose={closeDetail} />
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
    <li class={`cal-item st-${item.state} ${item.kind} ${continued ? "carried" : ""}`} style={{ borderLeft: `1px solid ${area.color ?? "var(--line2)"}` }}>
      <button type="button" class="cal-main" aria-haspopup="dialog" onClick={onOpen}>
        <span class="cal-time"><b class={continued ? "word" : ""}>{times.big}</b><small>{times.small}</small></span>
        <span class="cal-act">
          <span class="cal-at">{item.title}</span>
          <span class="cal-sub"><KindTag item={item} /><span class="cal-mdur">{formatDuration(durationOf(item))}</span>{item.taskPath && <span class="cal-tk">→ {taskTitle ?? "con tarea"}</span>}</span>
        </span>
        <span class="cal-proj"><AreaBadge area={area} /></span>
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

function Detail({ item, tasks, now, onClose }: { item: CalendarEntry; tasks: CalendarTask[]; now: Date; onClose(): void }) {
  const task = item.taskPath ? tasks.find((t) => t.path === item.taskPath) : undefined;
  const cd = countdown(item, now);
  return (
    <>
      <div class="cal-sub"><KindTag item={item} /><Pill item={item} /><AreaBadge area={areaLabel(item)} /><Badge p={projectLabel(item)} /></div>
      {(item.state === "active" || item.state === "unfinished") && <LiveStatus item={item} now={now} />}
      <p class="cal-when-line">{dayName(item.start.slice(0, 10))} · {rangeLabel(item)} · {formatDuration(durationOf(item))}{cd ? ` · ${cd.big} ${cd.unit}` : ""}</p>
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

      <section class="cal-sect">
        <span class="cal-fl">Consulta</span>
        <p class="cal-note">Para crear, cambiar, mover o quitar actividades, pídeselo a Kio o usa «Captura rápida». Este calendario es de solo consulta.</p>
      </section>
      <div class="cal-acts end"><button data-first onClick={onClose}>Cerrar</button></div>
    </>
  );
}
