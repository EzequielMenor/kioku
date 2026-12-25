// Cuadrícula horaria del día en modo consulta. La colocación de actividades vive en calendar-grid.ts (sin DOM).
import { useEffect } from "preact/hooks";
import { areaLabel } from "./calendar-model.ts";
import { gridCaption, gridWindow, isShortBlock, layoutDay, minuteToY } from "./calendar-grid.ts";
import type { CalendarEntry } from "./types.ts";

/** Píxeles por minuto: 15 min = 18 px, el mínimo cómodo para un bloque con una línea de texto. */
export const PX = 1.2;
const pad = (n: number) => String(n).padStart(2, "0");

export function DayGrid({ day, items, now, today, onOpen }: {
  day: string; items: CalendarEntry[]; now: Date; today: string;
  onOpen(path: string): void;
}) {
  const win = gridWindow(items, day);
  const placed = layoutDay(items, day, win);
  const hours = Array.from({ length: (win.to - win.from) / 60 + 1 }, (_, i) => win.from / 60 + i);
  const nowMin = day === today ? now.getHours() * 60 + now.getMinutes() : null;

  // Móvil: el día de hoy se abre en la hora actual, no a las 07:00 con la mañana vacía. Solo se desplaza si la hora queda abajo: por la mañana la cabecera sigue a la vista.
  useEffect(() => {
    if (day !== today || !matchMedia("(max-width: 720px)").matches) return;
    const line = document.querySelector(".cal-gnow"), scroller = document.querySelector("main");
    if (!line || !scroller) return;
    const top = line.getBoundingClientRect().top;
    if (top > innerHeight - 200) scroller.scrollTop += top - innerHeight * 0.35; // 200 px: la barra inferior y algo de margen
  }, [day, today]);

  return (
    <div class="cal-grid" style={{ height: `${(win.to - win.from) * PX}px` }}>
      <div class="cal-gutter" aria-hidden="true">
        {hours.slice(0, -1).map((h) => <span key={h} style={{ top: `${minuteToY(h * 60, PX, win)}px` }}>{pad(h % 24)}:00</span>)}
      </div>
      <div class="cal-gbody" role="group" aria-label="Horas del día">
        {hours.map((h) => <i key={h} class="cal-hline" style={{ top: `${minuteToY(h * 60, PX, win)}px` }} />)}
        {nowMin !== null && nowMin >= win.from && nowMin <= win.to && <i class="cal-gnow" style={{ top: `${minuteToY(nowMin, PX, win)}px` }} />}
        {placed.map((p) => {
          const item = items.find((i) => i.path === p.path)!;
          const area = areaLabel(item);
          const short = isShortBlock(p);
          const caption = `${gridCaption(item)}${item.external ? ` · Externo${item.calendarName ? ` · ${item.calendarName}` : ""}` : ""}`;
          return (
            <button key={p.path} type="button" class={`cal-ev st-${item.state} ${item.kind} ${p.continued ? "carried" : ""}${item.external ? " external" : ""}${short ? " short" : ""}`} aria-haspopup="dialog" title={short ? `${item.title} · ${caption}` : undefined}
              style={{ top: `${p.top * PX}px`, height: `${p.height * PX - 2}px`, left: `calc(${(p.col / p.cols) * 100}% + 2px)`, width: `calc(${100 / p.cols}% - 4px)`, borderLeftColor: (item.calendarColor ?? area.color) ?? "var(--line2)" }}
              onClick={() => onOpen(p.path)}>
              <b>{item.kind === "event" || item.external ? "◆ " : ""}{item.title}</b>
              {short ? <small>{item.start.slice(11)}<span>–{item.end.slice(11)}</span></small> : <small>{caption}</small>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
