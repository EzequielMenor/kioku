// Inicio (escritorio): tu día a la izquierda y, a la derecha, cada sección con su estado. El móvil conserva «Hoy» (app.tsx).
import type { ComponentType } from "preact";
import { useState } from "preact/hooks";
import { addDays } from "../../src/core/dates.ts";
import { useHabitsToday } from "./db-trackers.tsx";
import { isDemoMode } from "./demo/mode.ts";
import { basesLine, calendarLine, dayItems, inboxLine, itemNote, itemTime, kioLine, notesLine, projectsLine, tasksLine, tomorrowText, type Line } from "./home-model.ts";
import { encodeRoute, useApi } from "./hooks.ts";
import { LineIcon } from "./icons.tsx";
import { KioNudge } from "./kio-nudge.tsx";
import { MOD } from "./keys.ts";
import { PinPicker, pinRoute, pinnedNotes } from "./pins.tsx";
import { getRole } from "./role.ts";
import type { CalendarResponse, NoteListItem, ResumeCard, TaskRow, TodayView } from "./types.ts";

type Say = (t: string, e?: boolean, action?: { label: string; run(): void }) => void;
type IconView = ComponentType<{ name: string }>;
type Base = { path: string; title: string; source?: { folder: string | null } };

/** Mientras carga, el acceso ya sirve y su estado queda en blanco: nada salta de sitio. */
function Door({ href, icon, label, line, Icon }: { href: string; icon: string; label: string; line: Line | null; Icon: IconView }) {
  return (
    <li><a href={`#${href}`} class="home-door"><Icon name={icon} /><span><b>{label}</b><small class={line?.bad ? "bad-text" : ""}>{line?.text ?? "\u00a0"}</small></span></a></li>
  );
}

export function HomeView({ rev, say, onSearch, title, Icon }: { rev: number; say: Say; onSearch(): void; title(day: string): string; Icon: IconView }) {
  const { data: t, error } = useApi<TodayView>("/api/today", rev);
  const today = t?.date;
  const { data: cal, error: calError } = useApi<CalendarResponse>(today ? `/api/calendar?from=${today}&to=${addDays(today, 1)}` : null, rev);
  const { data: tasks } = useApi<TaskRow[]>("/api/tasks", rev);
  const { data: projects } = useApi<ResumeCard[]>("/api/projects", rev);
  const { data: notes } = useApi<NoteListItem[]>("/api/notes?limit=20000", rev); // todas: una fijada puede llevar años sin tocarse
  const { data: bases } = useApi<Base[]>("/api/databases", rev);
  const habits = useHabitsToday(rev);
  const [picking, setPicking] = useState(false);
  if (error) return <div class="empty">No se pudo cargar: {error}</div>;
  if (!t || !today) return <div class="empty muted">Cargando…</div>;

  const agenda = cal ? dayItems(cal.items, today) : null;
  const pins = pinnedNotes(notes ?? []);
  const fresh = !!(agenda && tasks && projects && notes) && !cal!.items.length && !tasks.length && !projects.length && !notes.length && !t.inbox.count;
  return (
    <div class="page home">
      <h1><time dateTime={today}>{title(today)}</time></h1>
      {!isDemoMode() && getRole() === "full" && <KioNudge rev={rev} compact />}
      <button type="button" class="home-search" onClick={onSearch}><LineIcon name="search" /><span>Busca algo o pídeselo a Kio</span><kbd aria-hidden="true">{MOD} K</kbd></button>
      <nav class="home-pins" aria-label="Fijadas">
        {pins.map((n) => <a key={n.path} href={`#${pinRoute(n)}`}>{n.icon && <span aria-hidden="true">{n.icon} </span>}{n.title}</a>)}
        {notes && <button type="button" aria-haspopup="dialog" onClick={() => setPicking(true)}>+ Fijar{pins.length ? "" : " una nota, un proyecto o una base"}</button>}
      </nav>
      <div class="home-cols">
        <section aria-labelledby="home-day">
          <h2 id="home-day">Tu día</h2>
          {calError ? <p class="muted">No se pudo cargar el calendario: {calError}</p> : agenda && (agenda.length ? (
            <ul class="home-agenda">
              {agenda.map((i) => (
                <li key={i.path} class={`st-${i.state}`}>
                  <a href="#/calendario">
                    <time>{itemTime(i, today)}</time>
                    <span>{i.external && <i class="agenda-dot" title={i.calendarName} style={i.calendarColor ? { background: i.calendarColor } : undefined} />}{i.title}</span>
                    <em>{itemNote(i)}</em>
                  </a>
                </li>
              ))}
            </ul>
          ) : <p class="muted">{fresh ? "Aún no hay nada. Abre Captura rápida y cuéntale a Kio qué tienes entre manos: crea las tareas, las citas y los proyectos por ti." : "Nada en el calendario."}</p>)}
          {cal && !fresh && <><h2>Mañana</h2><a class="home-tomorrow" href="#/calendario">{tomorrowText(cal.items, today)}</a></>}
        </section>
        <nav aria-labelledby="home-go">
          <h2 id="home-go">Ir a</h2>
          <ul class="home-doors">
            <Door Icon={Icon} href="/calendario" icon="calendario" label="Calendario" line={agenda && calendarLine(agenda.length)} />
            <Door Icon={Icon} href="/tareas" icon="tareas" label="Tareas" line={tasks && tasksLine(tasks, today)} />
            <Door Icon={Icon} href="/proyectos" icon="proyectos" label="Proyectos" line={projects && projectsLine(projects)} />
            <Door Icon={Icon} href="/notas" icon="notas" label="Notas" line={notes && bases && notesLine(notes, bases)} />
            <Door Icon={Icon} href={habits ? `/bases/${encodeRoute(habits.path)}` : "/bases"} icon="bases" label="Bases" line={bases && basesLine(bases.length, habits)} />
            {t.inbox.count > 0 && <Door Icon={Icon} href="/bandeja" icon="bandeja" label="Sin organizar" line={inboxLine(t.inbox.count)} />}
            <Door Icon={Icon} href={t.proposals ? "/propuestas" : "/asistente"} icon="asistente" label="Kio" line={kioLine(t.proposals)} />
          </ul>
        </nav>
      </div>
      {picking && notes && <PinPicker notes={notes} onClose={() => setPicking(false)} say={say} />}
    </div>
  );
}
