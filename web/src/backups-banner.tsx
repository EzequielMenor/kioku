// Aviso global de restauración pendiente o completada (visible en toda la app de escritorio; nunca en móvil/demo).
import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";

interface RestoreNotice { completedAt: string; previousDir: string; previousBytes: number; howToRecover: string }
interface BackupStatus {
  pendingRestore: boolean;
  pendingRestoreInfo: { backupName: string | null; createdAt: string | null; restoredDir: string; phase: string } | null;
  restoreNotice: RestoreNotice | null;
}

const sizeText = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
};

export const BACKUPS_CHANGED_EVENT = "kioku:backups";
export const notifyBackupsChanged = (): void => { try { window.dispatchEvent(new CustomEvent(BACKUPS_CHANGED_EVENT)); } catch { /* sin window */ } };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function BackupsBanner() {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const refresh = async () => {
    try { setStatus(await api<BackupStatus>("GET", "/api/backups")); setError(""); }
    catch { /* rol sin copias o servidor ocupado: sin aviso */ }
  };
  useEffect(() => {
    void refresh();
    const onChange = () => { void refresh(); };
    window.addEventListener(BACKUPS_CHANGED_EVENT, onChange);
    const t = setInterval(() => { void refresh(); }, 10_000);
    return () => { window.removeEventListener(BACKUPS_CHANGED_EVENT, onChange); clearInterval(t); };
  }, []);

  if (!status || (!status.pendingRestore && !status.restoreNotice)) return null;

  const restartNow = async () => {
    setBusy(true); setError(""); setMessage("");
    try {
      const r = await api<{ restarting?: boolean }>("POST", "/api/backups/restart", {});
      setMessage(r.restarting ? "Reiniciando Kioku para activar la restauración…" : "Reinicia Kioku para activar la restauración pendiente.");
      notifyBackupsChanged();
    } catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  };
  const cancel = async () => {
    setBusy(true); setError(""); setMessage("");
    try {
      await api("POST", "/api/backups/cancel", {});
      setMessage("Restauración cancelada. La bóveda actual sigue intacta.");
      notifyBackupsChanged();
    } catch (e) { setError(errText(e)); }
    finally { setBusy(false); void refresh(); }
  };
  const dismiss = async () => {
    setBusy(true); setError("");
    try { await api("POST", "/api/backups/notice/dismiss", {}); notifyBackupsChanged(); await refresh(); }
    catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  };

  return (
    <div class="backups-banner" role="status" aria-label="Aviso de copias de seguridad">
      {status.restoreNotice && (
        <div class="backups-banner-item ok">
          <strong>Restauración completada.</strong>{" "}
          {status.restoreNotice.previousDir
            ? <>La bóveda anterior quedó en <code>{status.restoreNotice.previousDir}</code> ({sizeText(status.restoreNotice.previousBytes)}). {status.restoreNotice.howToRecover}</>
            : status.restoreNotice.howToRecover}
          <button disabled={busy} onClick={() => void dismiss()}>Cerrar aviso</button>
        </div>
      )}
      {status.pendingRestore && (
        <div class="backups-banner-item warn">
          <strong>Restauración pendiente.</strong>{" "}
          {status.pendingRestoreInfo?.backupName
            ? <>Hay una copia preparada ({status.pendingRestoreInfo.backupName}) esperando a que reinicie Kioku. Mientras tanto se sigue usando la bóveda actual.</>
            : "Hay una restauración preparada esperando a que reinicie Kioku. Mientras tanto se sigue usando la bóveda actual."}
          <button disabled={busy} onClick={() => void restartNow()}>Reiniciar ahora</button>
          <button disabled={busy} onClick={() => void cancel()}>Cancelar restauración</button>
        </div>
      )}
      {(error || message) && <div class="backups-banner-msg" role={error ? "alert" : "status"}>{error || message}</div>}
    </div>
  );
}
