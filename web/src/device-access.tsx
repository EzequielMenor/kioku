import { useEffect, useState } from "preact/hooks";
import { askConfirm } from "./dialogs.tsx";
import { deviceRequest, enrollmentLink, enrollmentToken } from "./device-access-model.ts";
import { localQrSvg } from "./device-qr.ts";
import "./device-access.css";

type Access = "mobile" | "computer";
interface Device { id: string; name: string; createdAt: string; access?: Access }
const ACCESS_LABEL: Record<Access, string> = { mobile: "Móvil o tablet", computer: "Ordenador · acceso completo" };
interface ConnectionCheck { id: string; label: string; ok: boolean; detail: string }
interface Connection { connected: boolean; ready: boolean; canConfigure: boolean; localAdmin: boolean; publicOrigin: string | null; problem: string | null; checks?: ConnectionCheck[] }
interface ProbeResult { ok: boolean; origin: string | null; ms?: number; reason?: string; status?: number; detail: string }
const message = (e: unknown) => e instanceof Error ? e.message : "No se pudo completar la operación";

export function PrivateDevicesPanel() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [legacy, setLegacy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [connection, setConnection] = useState<Connection | null>(null);
  const [probeResult, setProbeResult] = useState<ProbeResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [enrollment, setEnrollment] = useState<{ link: string; expiresAt: string; access: Access } | null>(null);
  const [access, setAccess] = useState<Access>("mobile");
  const [copied, setCopied] = useState(false);

  const refresh = async () => {
    const [inventory, state] = await Promise.all([
      deviceRequest<{ devices: Device[]; legacyPaired: boolean }>("GET", "/api/devices"),
      deviceRequest<Connection>("GET", "/api/connections/status"),
    ]);
    setDevices(inventory.devices); setLegacy(inventory.legacyPaired); setConnection(state); setLoaded(true);
    if (!state.ready) { setEnrollment(null); setProbeResult(null); }
  };
  useEffect(() => { void refresh().catch((e) => setError(message(e))); }, []);
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await action(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  };
  const configure = async () => {
    if (!await askConfirm({ title: "Activar acceso privado", body: "Kioku configurará Tailscale Serve para este servidor y guardará su nombre permitido. Solo será accesible dentro de tu red Tailscale: sin abrir el router ni usar Funnel. No se sobrescribirá otro servicio.", confirm: "Activar acceso privado" })) return;
    await run(async () => { await deviceRequest("POST", "/api/connections/configure", { confirm: true }); setProbeResult(null); await refresh(); });
  };
  const probePrivate = () => run(async () => {
    const res = await deviceRequest<ProbeResult>("POST", "/api/connections/probe", {});
    setProbeResult(res);
  });
  const enroll = () => run(async () => {
    if (!connection?.publicOrigin) throw new Error("Primero comprueba el acceso privado con Tailscale");
    const result = await deviceRequest<{ token: string; expiresAt: string }>("POST", "/api/devices/enrollments", { access });
    setEnrollment({ link: enrollmentLink(connection.publicOrigin, result.token), expiresAt: result.expiresAt, access }); setCopied(false);
  });
  const revoke = async (device: Device) => {
    if (!await askConfirm({ title: "Desconectar " + device.name, body: "Se retirará solo su acceso al servidor sin afectar al resto de dispositivos. Los datos que ya descargó pueden seguir en el dispositivo; no es un borrado remoto.", confirm: "Desconectar dispositivo", danger: true })) return;
    await run(async () => { await deviceRequest("DELETE", "/api/devices/" + device.id, {}); await refresh(); });
  };

  return <div data-private-setup>
    <section class="card">
      <div class="eyebrow">1 · Acceso privado</div>
      <h2>{connection?.ready ? "Tailscale preparado" : "Conectar mediante Tailscale"}</h2>
      <p>Instala Tailscale en este ordenador y en tus dispositivos e inicia sesión con la misma cuenta. Kioku solo usa tu red privada de Tailscale: nunca abre puertos públicos ni activa Funnel.</p>
      <p><a href="https://tailscale.com/download" target="_blank" rel="noopener noreferrer">Descargar Tailscale</a></p>
      {connection?.checks && connection.checks.length > 0 && (
        <ul class="private-checklist" data-tailscale-checklist>
          {connection.checks.map((item) => (
            <li key={item.id} class={item.ok ? "check-ok" : "check-missing"}>
              <span class="check-mark" aria-hidden="true">{item.ok ? "✓" : "✕"}</span>
              <span><b>{item.label}</b><br /><small class="muted">{item.detail}</small></span>
            </li>
          ))}
        </ul>
      )}
      {connection?.problem && <p role="status" class="bad-text">{connection.problem}</p>}
      {connection?.ready && <p>Dirección privada activa: <code>{connection.publicOrigin}</code>.</p>}
      {connection && !connection.localAdmin && <p>Para cambiar la conexión del servidor, abre Kioku en el propio ordenador.</p>}
      <div class="row">
        <button disabled={busy} onClick={() => void run(refresh)}>Comprobar Tailscale</button>
        {!connection?.ready && <button data-configure-private class="primary" disabled={busy || !connection?.localAdmin || !connection.canConfigure} onClick={() => void configure()}>Activar acceso privado</button>}
        {connection?.ready && <button data-probe-private disabled={busy || !connection.localAdmin} onClick={() => void probePrivate()}>Comprobar si conecta</button>}
      </div>
      {probeResult && (
        <p role="status" class={probeResult.ok ? "private-probe-ok" : "bad-text"} data-probe-result>
          {probeResult.ok ? "✓ " : "✕ "}{probeResult.detail}
        </p>
      )}
      <p class="muted small">El ordenador debe estar encendido y sin suspensión, con Kioku y Tailscale activos. Esto no garantiza conexión desde otro dispositivo ni sincronización en segundo plano.</p>
    </section>
    <section class="card">
      <div class="eyebrow">2 · Tus dispositivos</div>
      <h2>Dispositivos conectados</h2>
      {error && <p role="alert" class="bad-text">{error}</p>}
      <div data-device-list>
        {!loaded ? <p>Cargando accesos…</p> : devices.length === 0 ? <p>Todavía no hay dispositivos con acceso individual.</p> : <ul>{devices.map((device) => <li key={device.id} class="private-device-row"><span><b>{device.name}</b><br /><small>{ACCESS_LABEL[device.access ?? "mobile"]} · vinculado el {new Date(device.createdAt).toLocaleDateString()}</small></span><button disabled={busy} onClick={() => void revoke(device)}>Desconectar</button></li>)}</ul>}
      </div>
      <p class="muted small">Cada dispositivo tiene su propio acceso: desconectar uno no afecta a los demás.</p>
      {legacy && <p class="muted small">También hay un acceso antiguo con clave compartida, que no identifica cada teléfono. Los nuevos enlaces de este panel sí crean accesos individuales. No se migra ni revoca el acceso antiguo automáticamente.</p>}
      <fieldset class="device-access-choice" disabled={busy || !connection?.ready}>
        <legend>¿Qué vas a conectar?</legend>
        <label><input type="radio" name="device-access" checked={access === "mobile"} onChange={() => setAccess("mobile")} /> <b>Móvil o tablet</b> <small class="muted">Leer, apuntar y editar; lo privado no sale del ordenador.</small></label>
        <label><input type="radio" name="device-access" checked={access === "computer"} onChange={() => setAccess("computer")} /> <b>Otro ordenador</b> <small class="muted">Acceso completo a tus notas y a Kio. No puede administrar este equipo: dispositivos, conexión, actualizaciones ni claves de Kio.</small></label>
      </fieldset>
      <button data-enroll-device class="primary" disabled={busy || !connection?.ready} onClick={() => void enroll()}>Añadir dispositivo</button>
      {enrollment && <div class="private-enrollment">
        <h3>{enrollment.access === "computer" ? "Abre este enlace en el otro ordenador" : "Escanea desde el otro dispositivo"}</h3>
        <div class="private-qr" role="img" aria-label="Código QR de conexión" dangerouslySetInnerHTML={{ __html: localQrSvg(enrollment.link) }} />
        <p>Vence a las {new Date(enrollment.expiresAt).toLocaleTimeString()}. Solo se puede usar una vez. No lo compartas ni lo publiques.</p>
        <input class="wide-input" aria-label="Enlace de conexión" value={enrollment.link} readOnly onFocus={(e) => e.currentTarget.select()} />
        <div class="row"><button disabled={busy} onClick={() => void run(async () => { await navigator.clipboard.writeText(enrollment.link); setCopied(true); })}>Copiar enlace</button><button onClick={() => setEnrollment(null)}>Ocultar código</button></div>
        {copied && <p role="status">Enlace copiado.</p>}
        <p class="muted small">Si no puedes copiarlo, selecciona el campo del enlace. Ocultarlo no lo cancela: sigue caducando a la hora indicada.</p>
      </div>}
    </section>
  </div>;
}

/** Pantalla independiente: canjear un enlace no ejecuta la app ni borra réplicas por un 401 esperado. */
export function DeviceEnrollment() {
  const token = enrollmentToken(location.hash);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: Event) => {
    e.preventDefault(); setBusy(true); setError("");
    try {
      if (!token) throw new Error("El enlace no es válido. Genera otro desde el ordenador.");
      await deviceRequest("POST", "/api/devices/redeem", { token, name });
      history.replaceState(null, "", "/#/hoy");
      location.reload();
    } catch (e) { setError(message(e)); setBusy(false); }
  };
  return <main class="private-welcome" data-device-enrollment>
    <section class="card">
      <div class="eyebrow">Conectar con tu Kioku</div>
      <h1>¿Cómo llamamos a este dispositivo?</h1>
      <p>Usará un acceso propio que podrás retirar desde el ordenador. Tailscale debe estar conectado en ambos equipos.</p>
      <form onSubmit={(e) => void submit(e)}>
        <label>Nombre del dispositivo<input class="wide-input" aria-label="Nombre del dispositivo" value={name} maxLength={80} required autoComplete="off" placeholder="p. ej. iPhone, iPad u Omarchy" onInput={(e) => setName(e.currentTarget.value)} /></label>
        <button type="submit" class="primary" disabled={busy || !name.trim()}>{busy ? "Conectando…" : "Conectar este dispositivo"}</button>
      </form>
      {error && <p role="alert" class="bad-text">{error}</p>}
      <p class="muted small">Si el enlace caducó o ya se usó, genera otro en Ajustes → Conexión y dispositivos. Para instalar Kioku: Safari → Compartir → Añadir a pantalla de inicio, o el menú de instalación de Chrome. Si el icono pide acceso de nuevo, abre allí un enlace nuevo del ordenador.</p>
    </section>
  </main>;
}
