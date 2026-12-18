// Credenciales móviles independientes y códigos de alta pendientes: de estos solo se guarda su huella SHA-256, con caducidad.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/** «computer»: otro ordenador con acceso completo al conocimiento (no a la administración). Sin campo: móvil, como siempre. */
export type DeviceAccess = "mobile" | "computer";
interface Device { id: string; name: string; createdAt: string; digest: string; access?: "computer" }
interface PendingEnrollment { expires: number; access: DeviceAccess }
export class DeviceError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const validKey = (key: unknown): key is string => typeof key === "string" && /^[0-9a-f]{64}$/.test(key);
const validName = (name: unknown): name is string => typeof name === "string" && name.trim().length > 0 && name.trim().length <= 80 && !/[\x00-\x1f\x7f]/.test(name);
export const credentialDigest = (key: string) => createHash("sha256").update(key).digest("hex");

export class Devices {
  private file: string;
  private pendingFile: string;
  private pending = new Map<string, PendingEnrollment>();
  private pendingLoaded = false;
  private now: () => number;
  constructor(home: string, now: () => number = Date.now) {
    this.now = now;
    this.file = path.join(home, ".kioku", "device-credentials.json");
    // El nombre acaba en .tmp para que las copias de seguridad lo excluyan con el mismo patrón que los temporales del registro.
    this.pendingFile = path.join(home, ".kioku", "device-credentials.json.enrollments.tmp");
  }
  private read(): Device[] {
    let text: string;
    try { text = readFileSync(this.file, "utf8"); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw new DeviceError(503, "No se puede leer el registro de dispositivos"); }
    try {
      const value = JSON.parse(text);
      if (!Array.isArray(value) || value.length > 100 || !value.every((d) => d && /^[0-9a-f]{32}$/.test(d.id) && validName(d.name) && typeof d.createdAt === "string" && validKey(d.digest) && (d.access === undefined || d.access === "computer"))) throw new Error();
      return value;
    } catch { throw new DeviceError(503, "El registro de dispositivos no es válido; no se modifica"); }
  }
  private writeAtomic(target: string, text: string) {
    mkdirSync(path.dirname(target), { recursive: true });
    const temp = target + "." + randomBytes(8).toString("hex") + ".tmp";
    writeFileSync(temp, text, { mode: 0o600, flag: "wx" });
    chmodSync(temp, 0o600);
    renameSync(temp, target);
  }
  private save(devices: Device[]) { this.writeAtomic(this.file, JSON.stringify(devices)); }
  private loadPending() {
    if (this.pendingLoaded) return;
    let text: string;
    try { text = readFileSync(this.pendingFile, "utf8"); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") { this.pendingLoaded = true; return; }
      throw new DeviceError(503, "No se pueden leer los códigos pendientes");
    }
    try {
      const value = JSON.parse(text);
      if (!Array.isArray(value) || value.length > 20) throw new Error();
      const pending = new Map<string, PendingEnrollment>();
      for (const item of value) {
        if (!item || !validKey(item.digest) || typeof item.expires !== "number" || !Number.isFinite(item.expires) || item.expires < 0
          || (item.access !== "mobile" && item.access !== "computer") || pending.has(item.digest)) throw new Error();
        pending.set(item.digest, { expires: item.expires, access: item.access });
      }
      this.pending = pending;
      this.pendingLoaded = true;
    } catch { throw new DeviceError(503, "El registro de códigos pendientes no es válido; no se modifica"); }
  }
  private savePending() {
    const entries = [...this.pending].map(([digest, p]) => ({ digest, expires: p.expires, access: p.access }));
    try { this.writeAtomic(this.pendingFile, JSON.stringify(entries)); }
    catch { throw new DeviceError(503, "No se pueden guardar los códigos pendientes"); }
  }
  private pruneExpiredPending() {
    for (const [digest, p] of this.pending) if (p.expires <= this.now()) this.pending.delete(digest);
  }
  list() { return this.read().map(({ id, name, createdAt, access }) => ({ id, name, createdAt, access: access ?? "mobile" })); }
  /** Tipo de acceso de una credencial vigente, o null si no es de ningún dispositivo. */
  accessOf(key: string | undefined): DeviceAccess | null {
    if (!validKey(key)) return null;
    const digest = credentialDigest(key);
    const device = this.read().find((d) => d.digest === digest);
    return device ? device.access ?? "mobile" : null;
  }
  accepts(key: string | undefined, access: DeviceAccess = "mobile"): boolean { return this.accessOf(key) === access; }
  hasDigest(digest: string, access?: DeviceAccess): boolean {
    return this.read().some((d) => d.digest === digest && (!access || (d.access ?? "mobile") === access));
  }
  enrollment(access: unknown = "mobile") {
    if (access !== "mobile" && access !== "computer") throw new DeviceError(400, "Tipo de dispositivo inválido: «mobile» o «computer»");
    this.loadPending();
    this.pruneExpiredPending();
    if (this.pending.size >= 20 || this.read().length >= 100) throw new DeviceError(409, "Cancela o espera a que caduquen los enlaces pendientes; máximo 100 dispositivos");
    const token = randomBytes(32).toString("hex");
    const expires = this.now() + 5 * 60_000;
    const digest = credentialDigest(token);
    this.pending.set(digest, { expires, access });
    try { this.savePending(); } catch (e) { this.pending.delete(digest); throw e; }
    return { token, expiresAt: new Date(expires).toISOString() };
  }
  redeem(token: unknown, name: unknown) {
    if (!validName(name)) throw new DeviceError(400, "El nombre debe tener entre 1 y 80 caracteres, sin controles");
    this.loadPending();
    const digest = validKey(token) ? credentialDigest(token) : "";
    const pending = this.pending.get(digest);
    if (!pending || pending.expires <= this.now()) {
      if (pending) { this.pending.delete(digest); try { this.savePending(); } catch {} }
      throw new DeviceError(401, "El enlace ha caducado o ya se usó; genera otro en el ordenador");
    }
    const devices = this.read();
    if (devices.length >= 100) throw new DeviceError(409, "Máximo 100 dispositivos");
    const key = randomBytes(32).toString("hex");
    const device: Device = { id: randomBytes(16).toString("hex"), name: name.trim(), createdAt: new Date(this.now()).toISOString(), digest: credentialDigest(key), ...(pending.access === "computer" ? { access: "computer" as const } : {}) };
    // No hay await entre consumir y guardar: una sola petición gana en este daemon.
    // Primero se gasta el código de forma duradera y después se guarda el dispositivo: si se corta en medio, el código nunca sirve dos veces.
    this.pending.delete(digest);
    this.savePending();
    this.save([...devices, device]);
    return { key, device: { id: device.id, name: device.name, createdAt: device.createdAt, access: pending.access } };
  }
  revoke(id: string) {
    if (!/^[0-9a-f]{32}$/.test(id)) throw new DeviceError(400, "Identificador de dispositivo inválido");
    const devices = this.read();
    const device = devices.find((d) => d.id === id);
    if (!device) throw new DeviceError(404, "Ese dispositivo no existe");
    this.save(devices.filter((d) => d.id !== id));
    return device.digest;
  }
}
