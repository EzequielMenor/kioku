// Cliente de «Convertir captura» web: misma ruta que iOS, título validado, idempotencia con x-kioku-op y avisos.
import { ApiError, api } from "./api.ts";

export type CaptureConvertKind = "task" | "note";
export interface CaptureConvertResponse { path: string; undoId?: string }
export interface CaptureConvertDone extends CaptureConvertResponse { kind: CaptureConvertKind; title: string }

export const CAPTURE_CONVERT_TITLE_MAX = 120;

/** Mismas reglas que el servidor y la app iOS; se valida antes de enviar para avisar sin cerrar el diálogo. */
export function captureConvertTitleError(title: string): string | null {
  const clean = title.trim();
  if (!clean) return "Escribe un título para la conversión.";
  if (clean.length > CAPTURE_CONVERT_TITLE_MAX) return `El título admite hasta ${CAPTURE_CONVERT_TITLE_MAX} caracteres.`;
  if (/[\u0000-\u001f\u007f]/.test(clean)) return "El título no puede llevar caracteres de control.";
  return null;
}

export function newConvertOpId(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function convertCapture(req: {
  path: string; kind: CaptureConvertKind; title: string; hash?: string; opId?: string;
}): Promise<CaptureConvertResponse> {
  const body: Record<string, unknown> = { path: req.path, kind: req.kind, title: req.title.trim() };
  if (req.hash !== undefined) body.hash = req.hash;
  const headers = req.opId ? { "x-kioku-op": req.opId } : undefined;
  return api<CaptureConvertResponse>("POST", "/api/capture/convert", body, headers);
}

export function captureConvertMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409) return "La captura cambió mientras la revisabas; no se ha convertido. Revisa el título y vuelve a abrirla.";
    if (error.status === 404 || (error.status === 400 && /capturas de la Bandeja/i.test(error.message))) {
      return "La captura ya no existe en la Bandeja; no se ha convertido.";
    }
    return error.message || "No se pudo confirmar la conversión. La captura sigue en Bandeja; inténtalo de nuevo.";
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return "Sin conexión con el portátil: no se ha convertido ni se ha guardado para después. La captura sigue en Bandeja.";
  }
  return "No se pudo confirmar la conversión. La captura sigue en Bandeja y no se ha guardado para después; inténtalo de nuevo.";
}

export async function undoCaptureConvert(id: string): Promise<void> {
  await api("POST", "/api/assistant/undo", { id });
}

export function captureUndoError(error: unknown): string {
  if (error instanceof ApiError && error.status === 409) {
    return "La nota creada cambió después de convertirla: no se ha deshecho para no borrar tus cambios.";
  }
  return error instanceof Error ? error.message : String(error);
}
