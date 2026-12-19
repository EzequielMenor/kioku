// Cómo se cuenta lo que Kio hizo: mismas reglas que `macos/Sources/KiokuKit/Trace.swift`.
import type { Step, Usage } from "../../src/assistant/steps.ts";

/** «812» · «8,2k» · «120k» · «1M» */
export function tokensText(n: number): string {
  if (n < 1000) return String(n);
  // Redondeo a una décima explícito (no `toFixed`), igual que en Swift: 8.250 → «8,3k» en las dos.
  const tenth = (x: number): string => (Math.round(x * 10) / 10).toFixed(1).replace(".", ",").replace(",0", "");
  if (n >= 999_500) { const m = n / 1_000_000; return `${m < 99.95 ? tenth(m) : Math.round(m)}M`; }
  const k = n / 1000;
  return k < 99.95 ? `${tenth(k)}k` : `${Math.round(k)}k`;
}

export function durationText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  return s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`;
}

/** «3 pasos · 12 s · 8,2k tokens». Lo que no se sabe, no se dice. */
export function traceSummary(m: { steps?: Step[]; ms?: number; usage?: Usage }): string {
  const n = m.steps?.length ?? 0;
  return [n ? `${n} ${n === 1 ? "paso" : "pasos"}` : "", m.ms !== undefined ? durationText(m.ms) : "", m.usage ? `${tokensText(m.usage.input + m.usage.output)} tokens` : ""].filter(Boolean).join(" · ");
}

/** Páginas leídas con éxito, sin repetir: las fuentes de la respuesta. */
export function sourcesOf(steps: Step[] = []): { host: string; url: string }[] {
  const out = new Map<string, string>();
  for (const s of steps) {
    if (s.status !== "done" || !s.url || !/^https?:\/\//i.test(s.url)) continue;
    try { out.set(s.url, new URL(s.url).hostname.replace(/^www\./, "")); } catch { /* dirección rara */ }
  }
  return [...out].map(([url, host]) => ({ url, host }));
}

/** Parte de la ventana ocupada (0…1), solo si se conocen las dos cifras. */
export const contextFill = (u: Usage | null | undefined): number | null => (u?.context && u.window ? Math.min(1, u.context / u.window) : null);

/** Resumen plegado de los cambios con Deshacer (una línea, igual que en el Mac): «3 cambios · Ver detalle y deshacer». */
export function changesSummary(actions: { undone?: string | null }[]): string | null {
  if (!actions.length) return null;
  const n = actions.length, undone = actions.filter((a) => !!a.undone).length;
  const what = n === 1 ? "1 cambio" : `${n} cambios`;
  if (undone === n) return `${what} · ${n === 1 ? "deshecho" : "deshechos"}`;
  if (undone > 0) return `${what} · ${undone} ${undone === 1 ? "deshecho" : "deshechos"} · Ver detalle`;
  return `${what} · Ver detalle y deshacer`;
}

const pctText = (f: number): string => (f > 0 && f < 0.01 ? "<1 %" : `${Math.round(f * 100)} %`);

/** Texto junto al anillo: «8,3k · <1 %», o «8,3k tokens» si no se conoce la ventana. */
export function contextLabel(u: Usage | null | undefined): string {
  if (!u?.context) return "";
  const f = contextFill(u);
  return f === null ? `${tokensText(u.context)} tokens` : `${tokensText(u.context)} · ${pctText(f)}`;
}

/** Qué mide el indicador, con las cifras del proveedor. La caché solo se nombra si el proveedor la informa. */
export function contextTip(u: Usage | null | undefined): string {
  if (!u?.context) return "";
  const f = contextFill(u);
  const used = f === null
    ? `Contexto: la última respuesta de Kio ocupó ${tokensText(u.context)} tokens. El proveedor no dice cuántos caben en el modelo.`
    : `Contexto: la última respuesta de Kio ocupó ${tokensText(u.context)} de ${tokensText(u.window!)} tokens (${f < 0.01 ? "menos del 1 %" : pctText(f)}) de la ventana del modelo.`;
  const cache = u.cached === undefined ? ""
    : u.cached === 0 ? ` En este encargo el modelo leyó ${tokensText(u.input)} tokens; ninguno venía de la caché del proveedor.`
    : ` En este encargo el modelo leyó ${tokensText(u.input)} tokens: ${tokensText(u.cached)} (${Math.round((u.cached / u.input) * 100)} %) venían de la caché del proveedor, que responde antes.`;
  return `${used} Crece con la conversación.${cache} Si se llena, el modelo olvida el principio o falla: empieza una conversación nueva.`;
}
