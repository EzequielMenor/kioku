// Motor de pruebas locales (KIOKU_ASSISTANT_FAKE=1): sin Hermes ni red. Sirve para ver la UI y probar el flujo,
// incluidos los estados del compañero: piensa, usa herramientas, responde por fragmentos, propone o falla.
import type { AskInput, AssistantEngine, EngineInfo } from "./engine.ts";

export class FakeEngine implements AssistantEngine {
  readonly isolatesMobile = false;

  async available(): Promise<{ ok: boolean }> {
    return { ok: true };
  }

  async describe(): Promise<EngineInfo> {
    return { engine: "fake", provider: "demo", model: "motor de pruebas", origin: null, local: true };
  }

  async ask(i: AskInput): Promise<{ answer: string }> {
    if (i.signal?.aborted) throw new Error("Consulta cancelada.");
    const tool = async (name: string, args: unknown = {}) => {
      const r = await fetch(`${i.daemonUrl}/api/assistant/tools/call`, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${i.session.token}` }, body: JSON.stringify({ name, args }),
      });
      return (await r.json()) as { text: string; isError?: boolean; undoId?: string };
    };
    let shown = "";
    const cancelled = () => new Error(shown.trim() ? `${shown.trim()}\n\n(Consulta cancelada.)` : "Consulta cancelada.");
    const pause = (ms = 700) => new Promise<void>((resolve, reject) => {
      if (i.signal?.aborted) return reject(cancelled());
      const t = setTimeout(resolve, ms);
      i.signal?.addEventListener("abort", () => { clearTimeout(t); reject(cancelled()); }, { once: true });
    });
    /** Entrega la respuesta por fragmentos, como un modelo en streaming. */
    const say = async (answer: string) => {
      for (const word of answer.split(/(?<=\s)/)) {
        if (i.signal?.aborted) throw cancelled();
        shown += word;
        i.onEvent?.({ type: "delta", text: word });
        await pause(35);
      }
      return { answer };
    };
    i.onEvent?.({ type: "thinking" });
    await pause();
    if (/\b(falla|error)\b/i.test(i.message)) throw new Error("El modelo de pruebas ha fallado a propósito.");
    const inbox = JSON.parse((await tool("inbox")).text) as { path: string; title: string }[];
    await pause();
    if (i.message.startsWith("Ordena estas capturas")) {
      const paths = [...i.message.matchAll(/^- (.+\.md)$/gm)].map((m) => m[1]);
      const done: string[] = [];
      for (const p of paths) {
        const title = (inbox.find((c) => c.path === p)?.title ?? "Nota").split(/\s+/).slice(0, 4).join(" ");
        const r = await tool("convert_capture", { path: p, kind: /^(llamar|comprar|hacer|enviar|pagar)\b/i.test(title) ? "task" : "note", title, tags: ["kio"] });
        done.push(r.isError ? `${p}: no pude (${r.text})` : `${p} → ${JSON.parse(r.text).path}`);
      }
      return say(done.join("\n") || "Nada que ordenar.");
    }
    if (/tarea/i.test(i.message)) {
      const r = await tool("create_task", { title: i.message.replace(/.*tarea:?\s*/i, "").slice(0, 80) || "Tarea del asistente" });
      return say(r.isError ? `No pude crear la tarea: ${r.text}` : "He creado la tarea. Si no era lo que querías, pulsa Deshacer.");
    }
    if (/borra|elimina/i.test(i.message) && inbox[0]) {
      await tool("propose", { title: `Descartar «${inbox[0].title}»`, rationale: "Lo has pedido en el chat", ops: [{ op: "trash", path: inbox[0].path }] });
      return say("Borrar siempre necesita tu aprobación: he dejado una propuesta para que la confirmes.");
    }
    // Respuesta con markdown, como las de un modelo real: sirve para ver el formato del chat.
    if (/revisa/i.test(i.message)) return say(`No hice cambios. Resultado:\n\n- **Bandeja:** ${inbox.length} capturas.\n- **Enlaces rotos:** ninguno.\n- **Notas citadas:** \`${inbox[0]?.path ?? "Notas/Hola.md"}\` y [[Kioku MVP]].\n\nSi quieres cambiar algo, *dímelo* y te dejo una propuesta.`);
    if (i.context && /\besto\b|esta nota|qu[eé] veo/i.test(i.message)) return say(`Veo esto: ${i.context.replace(/^\[[^\]]*\]\s*/, "")}`);
    return say(inbox.length ? `Tienes ${inbox.length} capturas en la Bandeja:\n${inbox.map((c) => `· ${c.title}`).join("\n")}` : "La Bandeja está vacía.");
  }
}
