// Ajustes → Copias de seguridad: copia diaria rotativa a una carpeta elegida y restauración guiada (D-33).
import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { askConfirm } from "./dialogs.tsx";
import { notifyBackupsChanged } from "./backups-banner.tsx";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface BackupEntry {
  name: string;
  kind: "daily" | "pre-restore";
  createdAt: string;
  size: number;
  notes: number;
  attachments: number;
  files: number;
  sha256: string;
  warning?: string | null;
  notices?: string[];
}

interface RestoreNotice { completedAt: string; previousDir: string; previousBytes: number; howToRecover: string }

interface BackupStatus {
  configured: boolean;
  running: boolean;
  folder: string | null;
  backupFolder?: string | null;
  folderAvailable: boolean;
  folderError: string | null;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  lastWarning: string | null;
  stale: boolean;
  staleDays: number;
  staleMessage: string | null;
  retention: { tier: string; label: string; keep: number }[];
  backups: BackupEntry[];
  foreignBackups?: { folder: string; entries: BackupEntry[] }[];
  unverifiedBackups?: { name: string; kind: string; createdAt: string; size: number | null; error: string }[];
  pendingRestore: boolean;
  pendingRestoreInfo: { backupName: string | null; createdAt: string | null; restoredDir: string; phase: string } | null;
  restoreNotice: RestoreNotice | null;
}

interface Preview {
  archive: { bytes: number; files: number; notes: number; attachments: number; totalBytes: number };
  current: { notes: number; attachments: number; internal: number; files: number };
  restored: { notes: number; attachments: number; internal: number; files: number };
  changes: {
    notes: { added: number; removed: number; changed: number };
    attachments: { added: number; removed: number; changed: number };
    internal: { added: number; removed: number; changed: number };
    identical: boolean;
    total: number;
  };
  samples: { added: string[]; removed: string[]; changed: string[] };
  backup: BackupEntry;
  rePairNotice?: string;
}

const sizeText = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
};

const dateText = (iso: string | null): string => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("es-ES", { dateStyle: "medium", timeStyle: "short" });
};

export function BackupsSettings() {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewName, setPreviewName] = useState("");
  const [previewSource, setPreviewSource] = useState("");

  const refresh = async () => {
    try {
      const s = await api<BackupStatus>("GET", "/api/backups");
      setStatus(s);
      setFolder(s.folder ?? "");
      setError("");
      return s;
    } catch (e) {
      setError(errText(e));
      return null;
    }
  };

  useEffect(() => { void refresh(); }, []);

  const saveFolder = async (value: string | null) => {
    setBusy(true); setError(""); setMessage("");
    try {
      const s = await api<BackupStatus>("PUT", "/api/backups/config", { folder: value });
      setStatus(s);
      setFolder(s.folder ?? "");
      setMessage(value ? `Copias activadas en ${s.folder}. Se hará una copia al día; puedes hacer una ahora.` : "Copias automáticas apagadas. Las copias que ya había en la carpeta no se han borrado.");
    } catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  };

  const runNow = async () => {
    setBusy(true); setError(""); setMessage("");
    try {
      const r = await api<{ entry: BackupEntry; warning: string | null; status: BackupStatus }>("POST", "/api/backups/run", {});
      setStatus(r.status);
      setMessage(r.warning ? r.warning : `Copia creada y verificada: ${r.entry.notes} notas, ${sizeText(r.entry.size)}.`);
    } catch (e) { setError(errText(e)); }
    finally { setBusy(false); void refresh(); }
  };

  const showPreview = async (name: string, source?: string) => {
    setBusy(true); setError(""); setMessage("");
    try {
      const q = new URLSearchParams({ name });
      if (source) q.set("source", source);
      const p = await api<Preview>("GET", `/api/backups/preview?${q.toString()}`);
      setPreview(p);
      setPreviewName(name);
      setPreviewSource(source ?? "");
    } catch (e) { setError(errText(e)); setPreview(null); }
    finally { setBusy(false); }
  };

  const restore = async (name: string, source?: string) => {
    if (!await askConfirm({
      title: "¿Restaurar esta copia?",
      body: "Primero se guardará una copia verificada de la bóveda actual y la restauración se prepara en una carpeta nueva; la bóveda actual no se toca hasta reiniciar Kioku. Si algo se interrumpe, al arrancar se conserva la bóveda anterior. Tendrás que volver a emparejar los móviles (la copia no incluye secretos ni credenciales de dispositivos ni calendarios externos: tendrás que volver a añadirlos).",
      confirm: "Restaurar esta copia",
      danger: true,
    })) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const r = await api<{ restarting?: boolean; prepared?: { warnings?: string[] } }>("POST", "/api/backups/restore", { name, confirm: true, ...(source ? { source } : {}) });
      const extra = r.prepared?.warnings?.join(" ") ?? "";
      setMessage(`${r.restarting ? "Restauración preparada. Kioku se reiniciará para activar la bóveda restaurada." : "Restauración preparada; se activará al reiniciar Kioku."}${extra ? ` ${extra}` : ""}`);
      setPreview(null); setPreviewName(""); setPreviewSource("");
      notifyBackupsChanged();
      await refresh();
    } catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  };

  const removeUnverified = async (name: string) => {
    if (!await askConfirm({
      title: "¿Quitar esta copia no comprobada?",
      body: `Se borrará el archivo ${name} de la carpeta de copias. Solo hazlo si estás seguro de que no necesitas recuperar nada de él; las demás copias no se tocan.`,
      confirm: "Quitar copia",
      danger: true,
    })) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const r = await api<{ status: BackupStatus }>("POST", "/api/backups/remove-unverified", { name });
      setStatus(r.status);
      setMessage("Copia no comprobada retirada.");
      notifyBackupsChanged();
    } catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  };

  const restartNow = async () => {
    setBusy(true); setError(""); setMessage("");
    try {
      const r = await api<{ restarting?: boolean }>("POST", "/api/backups/restart", {});
      setMessage(r.restarting ? "Reiniciando Kioku para activar la restauración…" : "Reinicia Kioku para activar la restauración pendiente.");
      notifyBackupsChanged();
    } catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  };

  const cancelRestore = async () => {
    setBusy(true); setError(""); setMessage("");
    try {
      const r = await api<{ status: BackupStatus }>("POST", "/api/backups/cancel", {});
      setStatus(r.status);
      setMessage("Restauración cancelada. La bóveda actual sigue intacta.");
      notifyBackupsChanged();
    } catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  };

  const acceptReference = async (name: string) => {
    setBusy(true); setError(""); setMessage("");
    try {
      const r = await api<{ entry: BackupEntry; status: BackupStatus }>("POST", "/api/backups/accept", { name });
      setStatus(r.status);
      setMessage("Esta copia pasa a ser la referencia correcta. Las copias buenas anteriores no se han tocado.");
      notifyBackupsChanged();
    } catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  };

  const dismissNotice = async () => {
    setBusy(true); setError("");
    try {
      const r = await api<{ status: BackupStatus }>("POST", "/api/backups/notice/dismiss", {});
      setStatus(r.status);
      notifyBackupsChanged();
    } catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  };

  const disabled = busy || !!status?.running;
  const warned = status?.backups.find((b) => !!b.warning) ?? null;
  const pending = status?.pendingRestoreInfo;

  return (
    <>
      <section class="card">
        <div class="eyebrow">Copias de seguridad</div>
        <p class="muted">Copia diaria automática de tu bóveda y de <code>.kioku</code> en una carpeta de este ordenador. No incluye secretos ni credenciales de dispositivos, ni calendarios externos (tendrás que volver a añadirlos). Si restauras una copia, tendrás que volver a emparejar los móviles. La preferencia de carpeta es de este ordenador y no viaja con la bóveda ni se expone al móvil.</p>
        {status?.pendingRestore && (
          <div class="backup-pending" role="alert">
            <p><b>Restauración pendiente.</b> {pending?.backupName ? `Hay una copia preparada (${pending.backupName}) esperando a que reinicie Kioku.` : "Hay una restauración preparada esperando a que reinicie Kioku."} Mientras tanto se sigue usando la bóveda actual; no se ha cambiado nada más.</p>
            <div class="row">
              <button class="primary" disabled={disabled} onClick={() => void restartNow()}>Reiniciar ahora</button>
              <button disabled={disabled} onClick={() => void cancelRestore()}>Cancelar restauración</button>
            </div>
          </div>
        )}
        {status?.restoreNotice && (
          <div class="backup-notice" role="status">
            <p><b>Restauración completada.</b> {status.restoreNotice.previousDir
              ? <>La bóveda anterior quedó en <code>{status.restoreNotice.previousDir}</code> ({sizeText(status.restoreNotice.previousBytes)}). {status.restoreNotice.howToRecover}</>
              : status.restoreNotice.howToRecover}</p>
            <button disabled={disabled} onClick={() => void dismissNotice()}>Cerrar aviso</button>
          </div>
        )}
        {status?.staleMessage && <p class="bad-text" role="alert">{status.staleMessage}</p>}
        {status?.lastError && <p class="bad-text" role="alert">Último error: {status.lastError}</p>}
        {status?.lastWarning && (
          <div class="backup-warning" role="alert">
            <p class="bad-text">{status.lastWarning}</p>
            {warned && <div class="row"><button disabled={disabled} onClick={() => void acceptReference(warned.name)}>Es correcto, usar esta como referencia</button></div>}
          </div>
        )}
        {status?.folderError && <p class="bad-text" role="alert">{status.folderError}</p>}
        {error && <p class="bad-text" role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
        <div class="row">
          <label class="muted small" for="backup-folder">Carpeta de copias</label>
          <input id="backup-folder" type="text" value={folder} placeholder="/Volumes/Disco/Kioku o /Users/tu/Backups/Kioku" disabled={disabled}
            onInput={(e) => setFolder((e.currentTarget as HTMLInputElement).value)} aria-label="Carpeta de copias" />
          <button disabled={disabled || !folder.trim() || folder.trim() === (status?.folder ?? "")} onClick={() => void saveFolder(folder)}>Guardar carpeta</button>
          {status?.configured && <button disabled={disabled} onClick={() => void saveFolder(null)}>Apagar copias</button>}
        </div>
        <p class="muted small">Puedes escribir una ruta absoluta. La carpeta no puede estar dentro de la bóveda ni la bóveda dentro de ella. Si usas un disco externo, conéctalo antes; Kioku no crea carpetas en un disco desmontado.</p>
        {status?.configured && (
          <>
            {status.backupFolder && <p class="muted small">Subcarpeta de esta bóveda: <code>{status.backupFolder}</code></p>}
            <p class="small">
              {status.lastSuccessAt
                ? <>Última copia correcta: <b>{dateText(status.lastSuccessAt)}</b>{!status.folderAvailable ? " · carpeta no disponible ahora mismo" : ""}</>
                : "Todavía no hay ninguna copia correcta en esa carpeta."}
            </p>
            {status.lastAttemptAt && !status.lastSuccessAt && <p class="muted small">Último intento: {dateText(status.lastAttemptAt)}</p>}
            <div class="row">
              <button disabled={disabled || !status.folderAvailable} onClick={() => void runNow()}>{status.running || busy ? "Copiando…" : "Hacer copia ahora"}</button>
              <span class="muted small">Lleva primero una copia verificada y después aplica la rotación.</span>
            </div>
          </>
        )}
        <table class="muted small" aria-label="Rotación de copias">
          <thead><tr><th>Frecuencia</th><th>Se conservan</th></tr></thead>
          <tbody>
            {(status?.retention ?? [
              { tier: "daily", label: "Diarias", keep: 7 },
              { tier: "weekly", label: "Semanales", keep: 4 },
              { tier: "monthly", label: "Mensuales", keep: 6 },
            ]).map((r) => <tr key={r.tier}><td>{r.label}</td><td>{r.keep}</td></tr>)}
          </tbody>
        </table>
        <p class="muted small">La rotación solo borra copias propias de Kioku dentro de esa carpeta y nunca borra las anteriores si la copia nueva falla, parece vacía o mucho más pequeña que la última buena.</p>
      </section>

      <section class="card">
        <div class="eyebrow">Copias disponibles</div>
        {!status?.configured && <p class="muted">Elige y guarda una carpeta para activar las copias automáticas.</p>}
        {status?.configured && !status.folderAvailable && <p class="bad-text">La carpeta de copias no está disponible ahora mismo.</p>}
        {status?.configured && status.folderAvailable && !status.backups.length && <p class="muted">Todavía no hay copias en esa carpeta.</p>}
        {!!status?.backups.length && (
          <table class="backups-list">
            <thead><tr><th>Fecha</th><th>Tamaño</th><th>Notas</th><th>Acciones</th></tr></thead>
            <tbody>
              {status.backups.map((b) => (
                <tr key={b.name}>
                  <td>
                    {dateText(b.createdAt)}
                    {b.kind === "pre-restore" && <span class="muted small"> · anterior a restauración</span>}
                    {b.warning && <div class="bad-text small">{b.warning}</div>}
                    {!!b.notices?.length && <div class="muted small">{b.notices.join(" ")}</div>}
                  </td>
                  <td>{sizeText(b.size)}</td>
                  <td>{b.notes}</td>
                  <td><button disabled={disabled} onClick={() => void showPreview(b.name)} aria-label={`Revisar y restaurar copia del ${dateText(b.createdAt)}`}>{previewName === b.name && !previewSource ? "Viendo…" : "Revisar y restaurar…"}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {!!status?.unverifiedBackups?.length && (
          <div class="backup-unverified">
            <h3>Copias sin comprobar</h3>
            <p class="muted small">Kioku no ha podido comprobar estas copias propias; no se han borrado. Puedes reintentarlo recargando Ajustes o quitarlas a mano.</p>
            <table class="backups-list">
              <thead><tr><th>Fecha</th><th>Estado</th><th>Acciones</th></tr></thead>
              <tbody>
                {status.unverifiedBackups.map((u) => (
                  <tr key={u.name}>
                    <td>{dateText(u.createdAt)}<div class="muted small">{u.name}</div></td>
                    <td><span class="bad-text small">No se pudo comprobar: {u.error}</span></td>
                    <td><button disabled={disabled} onClick={() => void removeUnverified(u.name)}>Quitar copia</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!!status?.foreignBackups?.length && (
          <div class="backups-foreign">
            <h3>Copias de otros ordenadores</h3>
            <p class="muted small">Están en otras subcarpetas de esta carpeta de copias. Puedes restaurarlas sin adoptarlas; tu bóveda seguirá usando su propia subcarpeta.</p>
            {status.foreignBackups.map((g) => (
              <div key={g.folder}>
                <div class="muted small"><b>{g.folder}</b> · de otro ordenador</div>
                <table class="backups-list">
                  <thead><tr><th>Fecha</th><th>Tamaño</th><th>Notas</th><th>Acciones</th></tr></thead>
                  <tbody>
                    {g.entries.map((b) => (
                      <tr key={`${g.folder}:${b.name}`}>
                        <td>{dateText(b.createdAt)} <span class="muted small">· de otro ordenador</span>{b.warning && <div class="bad-text small">{b.warning}</div>}</td>
                        <td>{sizeText(b.size)}</td>
                        <td>{b.notes}</td>
                        <td><button disabled={disabled} onClick={() => void showPreview(b.name, g.folder)} aria-label={`Revisar y restaurar copia de otro ordenador del ${dateText(b.createdAt)}`}>{previewName === b.name && previewSource === g.folder ? "Viendo…" : "Revisar y restaurar…"}</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        )}
        {preview && (
          <div class="backup-preview" role="region" aria-label="Vista previa de la restauración">
            <h2>Qué cambiaría al restaurar la copia del {dateText(preview.backup.createdAt)}{previewSource ? ` (de otro ordenador: ${previewSource})` : ""}</h2>
            {preview.changes.identical
              ? <p class="muted">La bóveda actual ya tiene el mismo contenido que esta copia.</p>
              : (
                <ul>
                  <li>Notas: {preview.changes.notes.added} añadidas, {preview.changes.notes.removed} quitadas, {preview.changes.notes.changed} cambiadas.</li>
                  <li>Adjuntos y otros archivos: {preview.changes.attachments.added} añadidos, {preview.changes.attachments.removed} quitados, {preview.changes.attachments.changed} cambiados.</li>
                  <li>Datos internos (memoria, conversaciones, rutinas, papelera…): {preview.changes.internal.added} añadidos, {preview.changes.internal.removed} quitados, {preview.changes.internal.changed} cambiados.</li>
                </ul>
              )}
            {(preview.samples.added.length + preview.samples.removed.length + preview.samples.changed.length) > 0 && (
              <details>
                <summary>Algunos archivos que cambiarían</summary>
                {preview.samples.added.length > 0 && <p class="small">Se añaden: {preview.samples.added.join(", ")}</p>}
                {preview.samples.removed.length > 0 && <p class="small">Se quitan: {preview.samples.removed.join(", ")}</p>}
                {preview.samples.changed.length > 0 && <p class="small">Cambian: {preview.samples.changed.join(", ")}</p>}
              </details>
            )}
            <p class="small">La bóveda actual tiene {preview.current.notes} notas y {preview.current.attachments} adjuntos; la copia tiene {preview.restored.notes} notas y {preview.restored.attachments} adjuntos.</p>
            <p class="muted small">{preview.rePairNotice ?? "Al restaurar tendrás que volver a emparejar los móviles."}</p>
            <div class="row">
              <button class="danger-solid" disabled={disabled} onClick={() => void restore(preview.backup.name, previewSource || undefined)}>Restaurar esta copia</button>
              <button disabled={disabled} onClick={() => { setPreview(null); setPreviewName(""); setPreviewSource(""); }}>Cancelar</button>
            </div>
          </div>
        )}
      </section>
    </>
  );
}
