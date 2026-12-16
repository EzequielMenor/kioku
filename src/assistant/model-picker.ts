// Cambiar de modelo desde el chat: solo entre proveedores que ya están configurados (con su clave o en tu equipo).
// Aquí no entran claves ni direcciones nuevas: eso sigue siendo cosa de «Gestión del asistente» con la clave completa.
import { promises as fs } from "node:fs";
import path from "node:path";
import { ModelConfigError, describeCredentials, describeProviders, isTrustedHost, resolveModel, type ModelSettings } from "./model-config.ts";
import type { ModelManagement } from "./model-management.ts";

export interface ModelChoice { provider: string; model: string }
export interface ModelGroup { provider: string; label: string; local: boolean; models: string[]; /** Por qué no hay lista. */ note?: string }
export interface ModelOptions { current: (ModelChoice & { local: boolean }) | null; recents: (ModelChoice & { local: boolean })[]; groups: ModelGroup[] }

export const PROVIDER_LABEL: Record<string, string> = {
  "openai-codex": "Codex (tu suscripción)", openrouter: "OpenRouter", anthropic: "Anthropic", gemini: "Google Gemini", deepseek: "DeepSeek",
  "opencode-go": "OpenCode Go", commandcode: "Command Code", zai: "Z.AI (GLM)", "kimi-coding": "Kimi", minimax: "MiniMax", ollama: "Ollama", custom: "Tu endpoint",
};
const OLLAMA_BASE = "http://localhost:11434/v1";
const RECENTS_FILE = "model-recents.json";
const MAX_RECENTS = 6;

export class ModelPicker {
  private o: { homeDir: string; userHome: string; env?: NodeJS.ProcessEnv; management: ModelManagement; list(provider?: string): Promise<string[]> };

  constructor(o: ModelPicker["o"]) { this.o = o; }

  private async current(): Promise<ModelSettings | null> {
    try { return (await resolveModel(this.o)).settings; }
    catch (e) { if (e instanceof ModelConfigError) return null; throw e; }
  }

  private isLocal(provider: string, cur: ModelSettings | null): boolean {
    const base = cur?.provider === provider ? cur.baseUrl : provider === "ollama" ? OLLAMA_BASE : undefined;
    return !!base && isTrustedHost(new URL(base).hostname);
  }

  /** Proveedores utilizables ahora: el actual, los que tienen clave y Ollama si responde en este equipo. */
  private async configured(cur: ModelSettings | null): Promise<string[]> {
    const out = new Set<string>(cur ? [cur.provider] : []);
    for (const p of describeProviders()) {
      if (p.ownBaseUrl || !p.keys.length) continue; // los de dirección propia solo cuentan si son el actual
      const c = await describeCredentials({ provider: p.id }, this.o).catch(() => null);
      if (c?.state === "found") out.add(p.id);
    }
    return [...out];
  }

  private file(): string { return path.join(this.o.homeDir, ".kioku", RECENTS_FILE); }

  private async recents(): Promise<ModelChoice[]> {
    try {
      const v = JSON.parse(await fs.readFile(this.file(), "utf8")) as unknown;
      return Array.isArray(v) ? v.filter((x): x is ModelChoice => typeof x?.provider === "string" && typeof x?.model === "string").slice(0, MAX_RECENTS) : [];
    } catch { return []; }
  }

  async options(): Promise<ModelOptions> {
    const cur = await this.current();
    const ids = await this.configured(cur);
    const groups = (await Promise.all(ids.map(async (provider): Promise<ModelGroup> => {
      const g = { provider, label: PROVIDER_LABEL[provider] ?? provider, local: this.isLocal(provider, cur) };
      const mine = cur?.provider === provider && cur.model ? [cur.model] : [];
      try {
        const models = await this.o.list(cur?.provider === provider ? undefined : provider);
        return models.length ? { ...g, models } : { ...g, models: mine, note: "Este proveedor no da la lista de modelos" };
      } catch { return { ...g, models: mine, note: "No pude pedir la lista de modelos" }; }
    })));
    if (!ids.includes("ollama")) {
      const models = await this.o.list("ollama").catch(() => [] as string[]);
      if (models.length) groups.push({ provider: "ollama", label: PROVIDER_LABEL.ollama, local: true, models });
    }
    const usable = new Set(groups.map((g) => g.provider));
    const isCur = (r: ModelChoice) => r.provider === cur?.provider && r.model === cur?.model;
    return {
      current: cur?.model ? { provider: cur.provider, model: cur.model, local: this.isLocal(cur.provider, cur) } : null,
      recents: (await this.recents()).filter((r) => usable.has(r.provider) && !isCur(r)).map((r) => ({ ...r, local: this.isLocal(r.provider, cur) })),
      groups,
    };
  }

  /**
   * Elige modelo para las próximas consultas. Si se pasa de un modelo de tu equipo a uno remoto, primero lo dice
   * (`needsConfirm`) sin cambiar nada: a partir de ahí el texto de tus notas saldría de él.
   */
  async select(input: { provider?: unknown; model?: unknown; confirmRemote?: unknown }): Promise<{ needsConfirm: true; label: string } | { needsConfirm: false }> {
    const { provider, model } = input;
    if (typeof provider !== "string" || typeof model !== "string" || !model.trim()) throw new ModelConfigError("Elige un proveedor y un modelo");
    const cur = await this.current();
    const ok = provider === "ollama" || (await this.configured(cur)).includes(provider);
    if (!ok) throw new ModelConfigError("Ese proveedor no está configurado: añádelo en Gestión del asistente → Modelo");
    const local = this.isLocal(provider, cur);
    if (!local && (!cur || this.isLocal(cur.provider, cur)) && input.confirmRemote !== true) return { needsConfirm: true, label: PROVIDER_LABEL[provider] ?? provider };
    const same = cur?.provider === provider;
    // La dirección nunca viene de fuera: es la que ya estaba en uso o la de Ollama en este equipo.
    const base = provider === "ollama" || provider === "custom" ? (same ? cur!.baseUrl : provider === "ollama" ? OLLAMA_BASE : undefined) : undefined;
    const host = base ? new URL(base) : null;
    const loopback = !!host && ["localhost", "127.0.0.1", "[::1]"].includes(host.hostname);
    await this.o.management.save({
      provider, model: model.trim(), ...(base ? { base_url: base } : {}), ...(host && !loopback ? { confirm_origin: host.origin } : {}),
      ...(same && cur!.apiMode ? { api_mode: cur!.apiMode } : {}),
    });
    const before = cur?.model ? [{ provider: cur.provider, model: cur.model }] : [];
    const list = [{ provider, model: model.trim() }, ...before, ...(await this.recents())];
    const unique = list.filter((x, k) => list.findIndex((y) => y.provider === x.provider && y.model === x.model) === k).slice(0, MAX_RECENTS);
    await fs.writeFile(this.file(), JSON.stringify(unique, null, 2) + "\n", { mode: 0o600 }).catch(() => undefined); // los recientes son una comodidad
    return { needsConfirm: false };
  }
}
