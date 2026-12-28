// Formulario reutilizable de «Cómo te organizas»: campos controlados por quien lo usa (perfil o resumen de la entrevista).
import { PROFILE_TEXT, DAY_LETTERS, DAY_LABELS, scheduleProblem, toggleDay, type DraftField, type ProfileDraft } from "./profile-model.ts";

export interface ProfileFormProps {
  draft: ProfileDraft;
  onChange(next: ProfileDraft, field: DraftField): void;
  /** Prefijo único para asociar cada etiqueta con su campo. */
  idPrefix: string;
}

const CAPTURES: [ProfileDraft["captures"], string][] = [["auto", "Kio las ordena"], ["off", "Se quedan como las escribo"], ["", "Sin decidir"]];
const DOUBTS: [ProfileDraft["doubts"], string][] = [["ask", "Pregúntame"], ["leave", "Déjalo sin tocar"], ["", "Sin decidir"]];

export function ProfileForm({ draft, onChange, idPrefix }: ProfileFormProps) {
  const id = (name: string) => `${idPrefix}-${name}`;
  const scheduleMsg = scheduleProblem(draft);
  const edit = (patch: Partial<ProfileDraft>, field: DraftField) => onChange({ ...draft, ...patch }, field);
  return (
    <div class="profile-form">
      <p class="muted small">Puedes dejar en blanco lo que no sepas: Kio lo tomará como «no lo sé».</p>
      <label htmlFor={id("uses")}>Para qué usas Kioku
        <textarea id={id("uses")} rows={2} maxLength={300} value={draft.uses} onInput={(e) => edit({ uses: e.currentTarget.value }, "uses")} />
      </label>
      <label htmlFor={id("areas")}>Áreas (separadas por comas)
        <input id={id("areas")} type="text" placeholder="trabajo, estudios, casa" value={draft.areas} onInput={(e) => edit({ areas: e.currentTarget.value }, "areas")} />
      </label>

      <fieldset class="profile-schedule">
        <legend>Horario</legend>
        <div class="profile-days" role="group" aria-label="Días del horario">
          {DAY_LETTERS.map((letter, i) => {
            const day = i + 1;
            const on = draft.days.includes(day);
            return (
              <button key={day} type="button" class={on ? "on" : ""} aria-pressed={on} aria-label={DAY_LABELS[i]} onClick={() => edit({ days: toggleDay(draft.days, day) }, "schedule")}>
                {letter}
              </button>
            );
          })}
        </div>
        <div class="profile-times">
          <label htmlFor={id("start")}>Desde
            <input id={id("start")} type="time" value={draft.start} onInput={(e) => edit({ start: e.currentTarget.value }, "schedule")} />
          </label>
          <label htmlFor={id("end")}>Hasta
            <input id={id("end")} type="time" value={draft.end} onInput={(e) => edit({ end: e.currentTarget.value }, "schedule")} />
          </label>
        </div>
        {scheduleMsg && <p class="notice" role="status">{scheduleMsg}</p>}
      </fieldset>

      <label htmlFor={id("maxTasks")}>Tareas al día
        <input id={id("maxTasks")} type="number" min={1} max={20} step={1} inputMode="numeric" placeholder="5" value={draft.maxTasks} onInput={(e) => edit({ maxTasks: e.currentTarget.value }, "maxTasks")} />
      </label>

      <fieldset>
        <legend>Capturas</legend>
        <div class="profile-choices">
          {CAPTURES.map(([value, label]) => (
            <label key={value || "none"} htmlFor={id(`captures-${value || "none"}`)}>
              <input id={id(`captures-${value || "none"}`)} type="radio" name={id("captures")} value={value} checked={draft.captures === value} onChange={() => edit({ captures: value }, "captures")} />
              {label}
            </label>
          ))}
        </div>
        {draft.captures === "off" && <p class="muted small">{PROFILE_TEXT.capturesOff}</p>}
      </fieldset>

      <fieldset>
        <legend>Dudas</legend>
        <div class="profile-choices">
          {DOUBTS.map(([value, label]) => (
            <label key={value || "none"} htmlFor={id(`doubts-${value || "none"}`)}>
              <input id={id(`doubts-${value || "none"}`)} type="radio" name={id("doubts")} value={value} checked={draft.doubts === value} onChange={() => edit({ doubts: value }, "doubts")} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
