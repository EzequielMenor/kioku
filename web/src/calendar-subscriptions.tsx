// Ajustes → Calendario: suscripción a calendarios externos de solo lectura por URL ICS privada (D-32, JARV-47).
// El enlace es una credencial: solo se escribe al guardar (y se limpia de la pantalla); después se muestra nombre y dominio.
import { useState } from "preact/hooks";
import { api } from "./api.ts";
import { askConfirm } from "./dialogs.tsx";
import { useApi, useRevision } from "./hooks.ts";
import type { ExternalCalendarSummary } from "./types.ts";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const fmtUpdated = (iso: string | null | undefined) => {
  if (!iso) return "nunca";
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleString("es-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : iso;
};

export function CalendarSubscriptions() {
  const rev = useRevision();
  const { data, error, reload } = useApi<ExternalCalendarSummary[]>("/api/calendar/subscriptions", rev);
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [color, setColor] = useState("#2563eb");
  const [mobile, setMobile] = useState(false);
  const [notify, setNotify] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null);
  const [probe, setProbe] = useState<{ name: string; domain: string; events: number } | null>(null);

  const resetFeedback = () => { setMessage(null); setProbe(null); };
  const run = async (key: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    setMessage(null);
    try { await fn(); }
    catch (e) { setMessage({ text: errText(e), bad: true }); }
    finally { setBusy(null); }
  };

  const test = () => run("test", async () => {
    setProbe(null);
    const r = await api<{ name: string; domain: string; events: number }>("POST", "/api/calendar/subscriptions/test", { url });
    setProbe(r);
    setMessage({ text: `El enlace responde: «${r.name}» (${r.domain}), ${r.events} ${r.events === 1 ? "evento" : "eventos"}.` });
  });

  const add = () => run("add", async () => {
    if (!url.trim()) { setMessage({ text: "Pega primero el enlace secreto del calendario.", bad: true }); return; }
    await api<ExternalCalendarSummary>("POST", "/api/calendar/subscriptions", { url, name, color, mobile, notify });
    setUrl(""); setName(""); setMobile(false); setNotify(false); setProbe(null);
    setMessage({ text: "Calendario añadido. Sus eventos aparecen en Calendario y en Inicio; el enlace ya no se vuelve a mostrar." });
    reload();
  });

  const patch = (id: string, changes: Record<string, unknown>, done?: string) => run(`patch:${id}`, async () => {
    await api("POST", "/api/calendar/subscriptions/update", { id, ...changes });
    if (done) setMessage({ text: done });
    reload();
  });

  const refresh = (id?: string) => run(`refresh:${id ?? "all"}`, async () => {
    const r = await api<{ subscription?: ExternalCalendarSummary }>("POST", "/api/calendar/subscriptions/refresh", id ? { id } : {});
    const s = r.subscription;
    if (s?.status === "error") setMessage({ text: `No se pudo actualizar «${s.name}»: ${s.error ?? "el calendario no responde"}. ${s.lastSuccess ? `Se muestra la última copia (${fmtUpdated(s.lastSuccess)}).` : "Aún no hay copia descargada."}`, bad: true });
    else setMessage({ text: "Calendario actualizado." });
    reload();
  });

  const remove = (s: ExternalCalendarSummary) => run(`remove:${s.id}`, async () => {
    const ok = await askConfirm({
      title: `¿Quitar «${s.name}»?`,
      body: "Se borran su enlace secreto y la caché de sus eventos en este Mac. En Google, iCloud u Outlook no se toca nada. Los eventos descargados dejan de aparecer.",
      confirm: "Quitar calendario",
      danger: true,
    });
    if (!ok) return;
    await api("POST", "/api/calendar/subscriptions/remove", { id: s.id });
    setMessage({ text: `Calendario «${s.name}» quitado; su enlace y su caché se han borrado.` });
    reload();
  });

  return (
    <div class="cal-subs">
      <section class="card">
        <div class="eyebrow">Calendarios externos</div>
        <h2>Ver Google, iCloud u Outlook (solo lectura)</h2>
        <p class="muted">Suscribe el enlace ICS privado de un calendario para ver sus citas en Calendario, en Inicio y, si lo activas, en la agenda del móvil. Kioku solo lo lee: no escribe en Google, iCloud ni Outlook. El enlace es una credencial: se guarda en el almacén de secretos de tu Mac, fuera de la bóveda, y después la interfaz solo muestra el nombre y el dominio.</p>
        <details>
          <summary>¿Dónde encuentro el enlace secreto?</summary>
          <ul class="small">
            <li><b>Google Calendar:</b> Configuración de ese calendario → «Integrar el calendario» → «Dirección secreta en formato iCal» (no compartas ese enlace).</li>
            <li><b>iCloud:</b> en Calendario de iCloud.com o en Mac, comparte el calendario con un enlace público de solo lectura y copia el enlace ICS; en el iPhone/iPad, Ajustes de Calendario → Cuentas → Añadir calendario suscrito muestra el enlace que ya usas.</li>
            <li><b>Outlook:</b> Ajustes del calendario → «Calendarios compartidos» → «Publicar un calendario» → copia el enlace ICS (el que termina en .ics).</li>
          </ul>
          <p class="muted small">Si un enlace empieza por <code>webcal://</code>, también vale: Kioku lo trata como <code>https://</code>.</p>
        </details>
        <p class="muted small">CalDAV (usuario y contraseña u OAuth) no se admite en esta versión: usa el enlace ICS privado que ofrecen los tres servicios.</p>
        {error && <p class="bad-text" role="alert">{error}</p>}
      </section>

      {data && data.length > 0 && (
        <section class="card">
          <div class="eyebrow">Suscritos</div>
          <div class="cal-sub-list">
            {data.map((s) => (
              <div key={s.id} class="cal-sub-item">
                <div class="cal-sub-head">
                  <span class="cal-sub-swatch" style={{ background: s.color }} aria-hidden="true" />
                  <div class="cal-sub-id">
                    <b>{s.name}</b>
                    <span class="muted small">{s.domain}</span>
                  </div>
                  <span class={`cal-sub-state ${s.status === "ok" ? "ok" : "bad"}`}>{s.status === "ok" ? "Actualizado" : "Con error"}</span>
                </div>
                {s.status === "error" && (
                  <p class="cal-sub-error" role="status">△ {s.error ?? "No se pudo actualizar el calendario."} {s.lastSuccess ? `Se muestra la última copia descargada (${fmtUpdated(s.lastSuccess)}).` : "Aún no hay copia descargada."}</p>
                )}
                <p class="muted small">Última actualización correcta: {fmtUpdated(s.lastSuccess)} · Comprobado: {fmtUpdated(s.lastChecked)}</p>
                <div class="cal-sub-opts">
                  <label><input type="checkbox" checked={s.mobile} onChange={(e) => void patch(s.id, { mobile: e.currentTarget.checked })} /> Mostrar en el móvil</label>
                  <label><input type="checkbox" checked={s.notify} onChange={(e) => void patch(s.id, { notify: e.currentTarget.checked })} /> Avisar de sus citas</label>
                  <label class="cal-sub-color">Color <input type="color" value={s.color} aria-label={`Color de ${s.name}`} onChange={(e) => { const value = e.currentTarget.value; void patch(s.id, { color: value }); }} /></label>
                </div>
                <p class="muted small">{s.mobile ? "Se envía al iPhone y aparece en la agenda del móvil (y en la app web móvil)." : "No se envía al móvil: sus citas solo se ven en este Mac y en sus dispositivos de escritorio."} {s.notify ? "Avisa en el escritorio; no dupliques avisos con los de tu servicio si ya los tienes activados." : "No avisa: así no se duplican los avisos propios de Google o iCloud."}</p>
                <div class="row">
                  <button type="button" disabled={busy !== null} onClick={() => void refresh(s.id)}>{busy === `refresh:${s.id}` ? "Actualizando…" : "Actualizar ahora"}</button>
                  <button type="button" class="danger" disabled={busy !== null} onClick={() => void remove(s)}>{busy === `remove:${s.id}` ? "Quitando…" : "Quitar"}</button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      {data && data.length === 0 && <section class="card"><p class="muted">Todavía no hay calendarios externos suscritos.</p></section>}

      <section class="card">
        <div class="eyebrow">Añadir calendario</div>
        <form class="cal-sub-form" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <label class="field-lbl">Enlace ICS privado (secreto)
            <input type="password" value={url} autocomplete="off" autocapitalize="off" spellcheck={false} placeholder="https://…/calendario.ics o webcal://…"
              aria-label="Enlace ICS privado (secreto)" onInput={(e) => { setUrl(e.currentTarget.value); resetFeedback(); }} />
          </label>
          <div class="cal-sub-form-row">
            <label class="field-lbl">Nombre (opcional)
              <input type="text" value={name} maxLength={80} placeholder="El nombre del calendario" aria-label="Nombre del calendario" onInput={(e) => setName(e.currentTarget.value)} />
            </label>
            <label class="field-lbl cal-sub-color">Color
              <input type="color" value={color} aria-label="Color del calendario" onInput={(e) => setColor(e.currentTarget.value)} />
            </label>
          </div>
          <label class="cal-sub-check"><input type="checkbox" checked={mobile} onChange={(e) => setMobile(e.currentTarget.checked)} /> Mostrar en el móvil</label>
          <p class="muted small">Apagado por defecto: solo se envía al iPhone si lo enciendes. Las citas externas pueden ser privadas; el móvil lo pide para mostrarlas en su agenda.</p>
          <label class="cal-sub-check"><input type="checkbox" checked={notify} onChange={(e) => setNotify(e.currentTarget.checked)} /> Avisar de sus citas</label>
          <p class="muted small">Apagado por defecto para no duplicar los avisos propios de Google o iCloud.</p>
          <div class="row">
            <button type="button" disabled={busy !== null || !url.trim()} onClick={() => void test()}>{busy === "test" ? "Probando…" : "Probar"}</button>
            <button type="submit" class="primary" disabled={busy !== null || !url.trim()}>{busy === "add" ? "Añadiendo…" : "Probar y añadir"}</button>
          </div>
          {probe && <p class="muted small" role="status">Probado antes de guardar: «{probe.name}» ({probe.domain}), {probe.events} eventos.</p>}
          {message && <p class={message.bad ? "bad-text" : "muted small"} role={message.bad ? "alert" : "status"}>{message.text}</p>}
        </form>
      </section>
    </div>
  );
}
