// Tarjeta del Calendario (día de hoy, escritorio) para repartir las tareas del día en los huecos de la agenda.
import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "./api.ts";
import { useApi } from "./hooks.ts";
import { draftWith } from "./kio-draft.ts";
import { undoneText } from "./series.ts";
import { emptyPlanText, planDraft, savedText, slotRange, todayPlanText, unplacedText } from "./day-plan-ui.ts";
import type { DayPlan } from "../../src/core/day-plan.ts";

type Say = (t: string, e?: boolean, action?: { label: string; run(): void }) => void;

export function DayPlanCard({ rev, say }: { rev: number; say: Say }) {
  const { data: plan, reload } = useApi<DayPlan>("/api/day-plan", rev);
  const [open, setOpen] = useState(false);
  const [unchecked, setUnchecked] = useState<Set<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLElement>(null);
  const wasOpen = useRef(false);

  // Al abrir el foco va a la primera casilla; al cerrar, vuelve al botón que abrió la tarjeta.
  useEffect(() => {
    if (open && !wasOpen.current) card.current?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.focus();
    else if (!open && wasOpen.current) trigger.current?.focus();
    wasOpen.current = open;
  }, [open]);

  if (!plan || !Array.isArray(plan.slots)) return null;
  if (!plan.slots.length) return <p class="cal-note" role="status">{emptyPlanText(plan.unplaced)}</p>;

  const marked = plan.slots.filter((s) => !unchecked.has(s.taskPath));

  if (!open) {
    const count = plan.slots.length + plan.unplaced.length;
    return (
      <section class="card day-plan" aria-label="Planificar mi día">
        <p class="muted small">{todayPlanText(count)}</p>
        <button ref={trigger} onClick={() => { setUnchecked(new Set()); setOpen(true); }}>Planificar mi día</button>
      </section>
    );
  }

  const toggle = (path: string, on: boolean) => setUnchecked((prev) => {
    const next = new Set(prev);
    if (on) next.delete(path);
    else next.add(path);
    return next;
  });

  const close = () => { setOpen(false); setUnchecked(new Set()); };

  const save = async () => {
    if (saving) return;
    const slots = marked.map((s) => ({ taskPath: s.taskPath, start: s.start, end: s.end }));
    if (!slots.length) return;
    setSaving(true);
    try {
      const r = await api<{ created: string[]; undoId: string }>("POST", "/api/day-plan/apply", { date: plan.date, slots });
      setSaving(false);
      close();
      say(savedText(r.created.length), false, {
        label: "Deshacer",
        run: () => {
          void api("POST", "/api/assistant/undo", { id: r.undoId }).then(
            (u) => say(undoneText(u)),
            (e) => say(e instanceof Error ? e.message : String(e), true),
          );
        },
      });
    } catch (e) {
      setSaving(false);
      say(e instanceof Error ? e.message : String(e), true);
      reload();
    }
  };

  const adjust = () => {
    draftWith(planDraft(marked));
    location.hash = "/asistente";
  };

  const unplaced = unplacedText(plan.unplaced);
  return (
    <section ref={card} class="card day-plan open" aria-label="Planificar mi día">
      <h2 class="sec">Plan de hoy</h2>
      <ul class="day-plan-list">
        {plan.slots.map((s) => (
          <li key={s.taskPath} class="day-plan-row">
            <label>
              <input type="checkbox" checked={!unchecked.has(s.taskPath)} onChange={(e) => toggle(s.taskPath, e.currentTarget.checked)} />
              <span class="day-plan-time">{slotRange(s)}</span>
              <span class="day-plan-title">{s.title}</span>
              {s.overdue && <span class="chip bad">vencida</span>}
              {s.estimated && <span class="chip">30 min por defecto</span>}
            </label>
          </li>
        ))}
      </ul>
      {unplaced && <p class="muted small">{unplaced}</p>}
      <div class="row">
        <button class="primary" disabled={!marked.length || saving} onClick={() => void save()}>Guardar en el calendario</button>
        <button class="ghost" onClick={adjust}>Ajustar con Kio</button>
        <button class="ghost" onClick={close}>Cancelar</button>
      </div>
    </section>
  );
}
