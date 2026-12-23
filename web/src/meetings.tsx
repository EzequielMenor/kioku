// Reuniones: notas de `Meetings/` con fecha, hora y participantes. Se crean aquí y se escriben como cualquier nota.
import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "./api.ts";
import { useApi } from "./hooks.ts";
import { filterMeetings, nextSlot, participantCounts, splitMeetings, type MeetingItem } from "./meetings-model.ts";
import { normalizeParticipants } from "../../src/core/meetings.ts";

type Go = (route: string) => void;
type Guard = <T>(fn: () => Promise<T>) => Promise<T | undefined>;

const enc = (p: string) => encodeURI(p);

function humanWhen(m: MeetingItem): string {
  if (!m.date) return "Sin fecha";
  const [y, mo, d] = m.date.split("-").map(Number);
  const day = new Date(y!, mo! - 1, d!).toLocaleDateString("es-ES", { weekday: "short", day: "numeric", month: "short", ...(y !== new Date().getFullYear() ? { year: "numeric" } : {}) });
  return m.time ? `${day} · ${m.time}` : day;
}

export function MeetingsView({ rev, go, guard }: { rev: number; go: Go; guard: Guard }) {
  const { data } = useApi<MeetingItem[]>("/api/meetings", rev);
  const [creating, setCreating] = useState(false);
  const [who, setWho] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const all = Array.isArray(data) ? data : [];
  const people = participantCounts(all);
  const { upcoming, past } = splitMeetings(filterMeetings(all, { participant: who, query: q }), new Date());
  const row = (m: MeetingItem) => (
    <li key={m.path} class="meeting-row">
      <span class="meeting-when">{humanWhen(m)}</span>
      <a class="meeting-title" href={`#/nota/${enc(m.path)}`} title={m.title}>{m.title}</a>
      <span class="meeting-people">
        {m.participants.map((p) => (
          <button key={p} type="button" class={`chip btn person ${who && who.toLowerCase() === p.toLowerCase() ? "on" : ""}`} onClick={() => setWho(who?.toLowerCase() === p.toLowerCase() ? null : p)}>@{p}</button>
        ))}
      </span>
    </li>
  );
  return (
    <div class="page meetings-page">
      <header class="page-head">
        <h1>Reuniones</h1>
        <div class="row">
          <input class="search" placeholder="Buscar reuniones…" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
          <button class="primary" aria-expanded={creating} onClick={() => setCreating(!creating)}>Nueva reunión</button>
        </div>
      </header>
      {creating && <MeetingForm people={people.map((p) => p.name)} onCancel={() => setCreating(false)} onCreate={(input) => guard(async () => {
        const r = await api<{ path: string }>("POST", "/api/meeting/create", input);
        go(`/nota/${r.path}`);
      })} />}
      {people.length > 0 && (
        <div class="chips meeting-filter" aria-label="Filtrar por participante">
          <button type="button" class={`chip btn ${who ? "" : "on"}`} onClick={() => setWho(null)}>Todos</button>
          {people.map((p) => (
            <button key={p.name} type="button" class={`chip btn person ${who?.toLowerCase() === p.name.toLowerCase() ? "on" : ""}`} onClick={() => setWho(p.name)}>@{p.name} · {p.count}</button>
          ))}
        </div>
      )}
      {upcoming.length > 0 && <section><h2 class="sec">Próximas</h2><ul class="meetings">{upcoming.map(row)}</ul></section>}
      {past.length > 0 && <section><h2 class="sec">Pasadas</h2><ul class="meetings">{past.map(row)}</ul></section>}
      {data && all.length === 0 && !creating && <div class="empty">Aún no hay reuniones. Crea una con <b>Nueva reunión</b>: se guarda como nota en la carpeta <code>Meetings</code>.</div>}
      {data && all.length > 0 && upcoming.length + past.length === 0 && <div class="empty">Ninguna reunión coincide. <button class="ghost" onClick={() => { setWho(null); setQ(""); }}>Ver todas</button></div>}
    </div>
  );
}

function MeetingForm({ people, onCreate, onCancel }: { people: string[]; onCreate(input: { title: string; date: string; time: string; participants: string[] }): Promise<unknown>; onCancel(): void }) {
  const slot = nextSlot(new Date());
  const titleInput = useRef<HTMLInputElement>(null);
  useEffect(() => { titleInput.current?.focus(); }, []);
  const [title, setTitle] = useState("");
  const [date, setDate] = useState(slot.date);
  const [time, setTime] = useState(slot.time);
  const [list, setList] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const add = (text: string) => {
    const next = normalizeParticipants([...list, ...normalizeParticipants(text)]);
    setList(next);
    setDraft("");
  };
  const submit = async (e: Event) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try { await onCreate({ title: title.trim(), date, time, participants: normalizeParticipants([...list, ...normalizeParticipants(draft)]) }); }
    finally { setBusy(false); }
  };
  const suggestions = people.filter((p) => !list.some((x) => x.toLowerCase() === p.toLowerCase()));
  return (
    <form class="card meeting-form" onSubmit={(e) => void submit(e)}>
      <label class="field wide"><span>Título</span>
        <input ref={titleInput} placeholder={`Reunión ${date}`} value={title} maxLength={120} onInput={(e) => setTitle(e.currentTarget.value)} />
      </label>
      <label class="field"><span>Fecha</span><input type="date" required value={date} onInput={(e) => setDate(e.currentTarget.value)} /></label>
      <label class="field"><span>Hora</span><input type="time" required value={time} onInput={(e) => setTime(e.currentTarget.value)} /></label>
      <div class="field wide"><span id="meeting-people-label">Participantes</span>
        <div class="people-input">
          {list.map((p) => (
            <span key={p} class="chip person">@{p}<button type="button" class="chip-x" aria-label={`Quitar a ${p}`} onClick={() => setList(list.filter((x) => x !== p))}>×</button></span>
          ))}
          <input aria-labelledby="meeting-people-label" list="meeting-people" placeholder={list.length ? "Añadir…" : "Nombre y Intro (o separa con comas)"} value={draft}
            onInput={(e) => { const v = e.currentTarget.value; if (/[,;]/.test(v)) add(v); else setDraft(v); }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && draft.trim()) { e.preventDefault(); add(draft); }
              else if (e.key === "Backspace" && !draft && list.length) setList(list.slice(0, -1));
            }}
            onChange={(e) => { const v = e.currentTarget.value; if (people.includes(v)) add(v); }} />
          <datalist id="meeting-people">{suggestions.map((p) => <option key={p} value={p} />)}</datalist>
        </div>
      </div>
      <div class="row end wide">
        <button type="button" onClick={onCancel}>Cancelar</button>
        <button type="submit" class="primary" disabled={busy || !date || !time}>Crear reunión</button>
      </div>
    </form>
  );
}
