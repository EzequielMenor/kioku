import type { ServerResponse } from "node:http";
import type { EngineEvent } from "../assistant/engine.ts";
import { toolLabel } from "../assistant/agent-state.ts";

export const ASSISTANT_STREAM_TYPE = "application/x-ndjson";

const thinkingLabel = {
  queued: "Tu consulta está en cola…",
  starting: "Iniciando el asistente…",
};

/**
 * Progreso de una petición. Los fragmentos nunca incluyen razonamiento ni resultados de herramientas.
 * Que se cierre la conexión NO cancela el turno: iOS la corta al salir de la app, y la respuesta queda guardada en la
 * conversación para recogerla al volver. Solo lo cancelan perder el acceso, cambiar la privacidad (`onRevoked`) o `abort`.
 */
export function mobileAssistantStream(res: ServerResponse, validate: () => Promise<unknown>, onRevoked: () => void,
  controller: AbortController = new AbortController()) {
  // Las actualizaciones del modelo llegan en ráfagas. Se valida el acceso una vez por lote, no por token.
  const interval = 180;
  const maxPreview = 64_000;
  let pending = "";
  let label: string | undefined;
  let activity: string | undefined;
  let previewSize = 0;
  let hideMarkup = false;
  let flushing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  let finished = false;
  const finish = () => {
    finished = true;
    clearTimeout(timer);
    clearInterval(heartbeat);
  };
  const frame = (value: object) => `${JSON.stringify(value)}\n`;
  const end = (value: object) => {
    finish();
    if (!res.destroyed && !res.writableEnded) res.end(frame(value));
  };
  const fail = (status: number) => end({ type: "error", status });

  async function flush(keepAlive = false) {
    if (flushing || finished) return;
    flushing = true;
    try {
      await validate();
      if (finished || res.destroyed || res.writableEnded) return;
      const data = (label ? frame({ type: "status", label, activity }) : "")
        + (pending ? frame({ type: "delta", text: pending }) : "");
      label = undefined;
      pending = "";
      if (data) res.write(data);
      else if (keepAlive && res.writableLength < 256_000) res.write("\n");
    } catch (e) {
      // Sin acceso o con otra privacidad el turno no sigue, haya o no alguien escuchando.
      controller.abort();
      onRevoked();
      fail(typeof (e as { status?: unknown })?.status === "number" ? (e as { status: number }).status : 502);
    } finally { flushing = false; }
  }

  const schedule = () => {
    if (!timer && !flushing && !finished) {
      timer = setTimeout(() => {
        timer = undefined;
        void flush();
      }, interval);
    }
  };
  const status = (next: string) => {
    label = next;
    pending = "";
    hideMarkup = false;
    schedule();
  };
  const heartbeat = setInterval(() => void flush(true), 15_000);
  res.writeHead(200, {
    "content-type": `${ASSISTANT_STREAM_TYPE}; charset=utf-8`,
    "cache-control": "no-store, no-transform",
    "x-content-type-options": "nosniff",
  });
  res.flushHeaders();
  status("Kio está preparando la consulta…");

  return {
    signal: controller.signal,
    abort: () => { finish(); controller.abort(); },
    fail,
    done: (reply: object) => end({ type: "done", ...reply }),
    tool: (name: string) => {
      const next = toolLabel(name);
      activity = next.startsWith("Consultando (") ? "Consultando Kioku…" : next;
      status(activity);
    },
    event: (event: EngineEvent) => {
      if (event.type === "thinking") status(event.stage ? thinkingLabel[event.stage] : "Esperando al modelo…");
      if (event.type === "retry") status("Reconectando con el modelo…");
      if (event.type !== "delta" || hideMarkup || previewSize >= maxPreview) return;
      // Si un proveedor escribe una llamada de herramienta como texto, no se muestran sus argumentos.
      const markup = event.text.indexOf("<");
      hideMarkup = markup !== -1;
      const text = event.text.slice(0, Math.min(markup === -1 ? event.text.length : markup, maxPreview - previewSize));
      previewSize += text.length;
      pending += text;
      schedule();
    },
  };
}
