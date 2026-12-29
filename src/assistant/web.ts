// Internet para Kio: buscar y leer páginas. El modelo no tiene red: pide una de estas dos cosas y es el daemon quien sale,
// con estas reglas:
//   · Solo http(s) público. Cada conexión comprueba la IP real a la que se conecta (también tras cada redirección), así que
//     una página no puede hacer que Kio mire tu red, tu Tailscale ni el propio daemon.
//   · Solo se abren direcciones que ya se han visto tal cual (tu mensaje, resultados, enlaces de páginas leídas, notas). El
//     modelo no puede fabricar una dirección que lleve dentro texto de tus notas.
//   · Las palabras de búsqueda sí las escribe el modelo y salen de tu equipo: van limitadas y siempre se ven en los pasos.
import dns from "node:dns";
import { promises as fs } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import zlib from "node:zlib";
import { BROWSER_ENGINE, type BrowserSearch } from "./browser-search.ts";
import { AssistantError } from "./policy.ts";
import { findSearchKey, listSearchKeys, removeKiokuSecret, saveKiokuSecret, type SearchProvider } from "./model-config.ts";

export interface SearchHit { title: string; url: string; snippet: string }
export interface WebPage { url: string; title: string; text: string; links: { text: string; url: string }[] }

const MAX_QUERY = 200;
const MAX_HITS = 8;
const MAX_BYTES = 3_000_000;
const MAX_REDIRECTS = 5;
const READ_MS = 20_000;
const MAX_LINKS = 40;
/** Direcciones vistas que se recuerdan por conversación. */
const MAX_SEEN = 1000;
const MAX_CONVERSATIONS = 50;
const SETTINGS_FILE = "assistant-web.json";

/* ───────── a dónde se puede ir ───────── */

const blocked4 = new net.BlockList();
for (const [a, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked4.addSubnet(a, bits, "ipv4");
const global6 = new net.BlockList();
global6.addSubnet("2000::", 3, "ipv6");
const blocked6 = new net.BlockList();
// Dentro de 2000::/3: Teredo, documentación y 6to4 (pueden esconder una IPv4 privada).
for (const [a, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) blocked6.addSubnet(a, bits, "ipv6");

export function isPublicIp(ip: string): boolean {
  if (net.isIPv4(ip)) return !blocked4.check(ip, "ipv4");
  if (net.isIPv6(ip)) return global6.check(ip, "ipv6") && !blocked6.check(ip, "ipv6");
  return false;
}

/** Dirección que se puede visitar, normalizada y sin fragmento. Lanza si no es http(s) público en su puerto normal. */
export function checkWebUrl(raw: unknown): URL {
  let u: URL;
  try { u = new URL(String(raw)); } catch { throw new AssistantError("invalid", "Esa dirección no es válida"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new AssistantError("invalid", "Solo se pueden leer páginas http:// o https://");
  if (u.username || u.password) throw new AssistantError("invalid", "No se abren direcciones con usuario o contraseña");
  if (u.port) throw new AssistantError("invalid", "Solo se leen páginas en el puerto web normal");
  const host = u.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (net.isIP(host) ? !isPublicIp(host) : !host.includes(".") || /\.(?:local|localhost|internal|lan|home|arpa|ts\.net)$/i.test(host)) {
    throw new AssistantError("invalid", "Esa dirección es de una red privada: Kio solo lee páginas públicas de internet");
  }
  u.hash = "";
  return u;
}

export const urlKey = (raw: string): string | null => { try { const u = new URL(raw); u.hash = ""; return u.href; } catch { return null; } };

/** Direcciones escritas en un texto (sin la puntuación que las sigue). */
export function urlsIn(text: string): string[] {
  const out = new Set<string>();
  let tried = 0;
  for (const m of text.matchAll(/https?:\/\/[^\s<>"'`\\\]]{3,2000}/gi)) {
    if (++tried > 2000) break;
    // Un «)» final suele cerrar un enlace de Markdown, salvo que la propia dirección lo abra. De una pasada, sin recontar.
    const u = m[0];
    let end = u.length, extra = 0;
    for (const ch of u) extra += ch === ")" ? 1 : ch === "(" ? -1 : 0;
    for (; end > 0; end--) {
      const ch = u[end - 1];
      if (ch === ")" && extra > 0) extra--;
      else if (!".,;:!?…»".includes(ch)) break;
    }
    const k = urlKey(u.slice(0, end));
    if (k) out.add(k);
    if (out.size >= 300) break;
  }
  return [...out];
}

/* ───────── HTML → texto ───────── */

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ntilde: "ñ", Ntilde: "Ñ", aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", uuml: "ü", laquo: "«", raquo: "»", iquest: "¿", iexcl: "¡", hellip: "…", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", euro: "€", copy: "©", middot: "·", bull: "•" };
export const decodeEntities = (s: string): string => s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,8}));/gi, (all, hex, dec, name) => {
  if (name) return NAMED[name] ?? all;
  const n = hex ? parseInt(hex, 16) : Number(dec);
  return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "";
});

const SKIP = new Set(["script", "style", "noscript", "svg", "template", "iframe", "nav", "footer", "form", "button", "select", "head"]);
const BLOCK = new Set(["p", "div", "section", "article", "main", "ul", "ol", "table", "tr", "blockquote", "pre", "figure", "header", "aside", "dl", "dt", "dd", "h1", "h2", "h3", "h4", "h5", "h6", "li", "br", "hr"]);

/** Contenido principal, si la página lo marca (`<main>` o `<article>`) y tiene chicha: deja fuera menús y columnas. */
function mainPart(html: string): string {
  const lower = html.toLowerCase();
  for (const tag of ["main", "article"]) {
    const m = new RegExp(`<${tag}[\\s>]`).exec(lower);
    const end = lower.lastIndexOf(`</${tag}`);
    if (m && end - m.index > 1000) return html.slice(m.index, end);
  }
  return html;
}

/** Recorre el HTML una sola vez (sin expresiones que puedan atascarse con una página hostil) y saca texto y enlaces. */
export function htmlToText(html: string, base: string): { title: string; text: string; links: { text: string; url: string }[] } {
  const title = (() => {
    const open = html.search(/<title[\s>]/i);
    if (open < 0) return "";
    const from = html.indexOf(">", open) + 1, to = html.indexOf("<", from);
    return from > 0 && to > from ? decodeEntities(html.slice(from, Math.min(to, from + 500))).replace(/\s+/g, " ").trim() : "";
  })();
  const lower = html.toLowerCase();
  let out = "", i = 0;
  const links = new Map<string, string>();
  let link: { url: string; at: number } | null = null;
  const unclosed = new Set<string>();
  const closeLink = () => {
    if (!link) return;
    const t = out.slice(link.at).replace(/\s+/g, " ").trim();
    if (t && !links.has(link.url) && links.size < MAX_LINKS) links.set(link.url, t.slice(0, 120));
    link = null;
  };
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) { out += html.slice(i); break; }
    out += html.slice(i, lt);
    if (html.startsWith("<!--", lt)) { const e = html.indexOf("-->", lt + 4); i = e < 0 ? html.length : e + 3; continue; }
    const gt = html.indexOf(">", lt + 1);
    if (gt < 0) break;
    const m = /^(\/?)([a-z][a-z0-9]*)/.exec(lower.slice(lt + 1, Math.min(gt, lt + 30)));
    i = gt + 1;
    if (!m) continue;
    const [, closing, name] = m;
    if (!closing && SKIP.has(name) && html[gt - 1] !== "/") {
      // Si ya se sabe que no hay más cierres, no se vuelve a recorrer la página: mil `<nav>` sin cerrar la atascarían.
      const e = unclosed.has(name) ? -1 : lower.indexOf(`</${name}`, i);
      if (e < 0) unclosed.add(name);
      if (e >= 0) { const g = html.indexOf(">", e); i = g < 0 ? html.length : g + 1; }
      else if (name === "script" || name === "style") i = html.length;
      continue;
    }
    if (name === "a") {
      closeLink();
      const href = closing ? null : /\shref\s*=\s*(?:"([^"]{1,2000})"|'([^']{1,2000})'|([^\s"'>]{1,2000}))/i.exec(html.slice(lt, Math.min(gt, lt + 5000)));
      if (href) {
        try { const u = checkWebUrl(new URL(decodeEntities(href[1] ?? href[2] ?? href[3]), base).href); link = { url: u.href, at: out.length }; } catch { /* enlace interno, privado o no web */ }
      }
      continue;
    }
    if (!BLOCK.has(name)) continue;
    if (name === "li" && !closing) out += "\n- ";
    else if (/^h[1-6]$/.test(name)) out += closing ? "\n" : `\n\n${"#".repeat(Number(name[1]))} `;
    else out += name === "br" ? "\n" : name === "tr" || name === "li" ? "\n" : "\n\n";
  }
  closeLink();
  const text = decodeEntities(out).replace(/[ \t \r]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/^- \n+/gm, "- ").trim();
  return { title, text, links: [...links].map(([url, t]) => ({ text: decodeEntities(t), url })) };
}

/* ───────── red ───────── */

export interface RawPage { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }
/** Una petición, sin seguir redirecciones. Inyectable: las pruebas no salen a la red. */
export type FetchPage = (u: URL, signal: AbortSignal) => Promise<RawPage>;

/** Resolución que solo entrega IPs públicas: la conexión usa exactamente la IP comprobada (sin segunda consulta de DNS que pueda cambiar). */
export function publicLookup(resolve: typeof dns.lookup = dns.lookup): net.LookupFunction {
  return (hostname, options, cb) => {
    resolve(hostname, { ...options, all: true }, (err, found) => {
      if (err) return cb(err, "", 4);
      const list = found as unknown as dns.LookupAddress[];
      // Basta una privada para rechazar el nombre entero: es la señal de un DNS preparado para entrar en tu red.
      if (!list.length || list.some((a) => !isPublicIp(a.address))) return cb(Object.assign(new Error("private"), { code: "EPRIVATE" }), "", 4);
      if (options.all) (cb as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
      else cb(null, list[0].address, list[0].family);
    });
  };
}

const fetchPublic: FetchPage = (u, signal) => new Promise((resolve, reject) => {
  const req = (u.protocol === "https:" ? https : http).get(u, {
    lookup: publicLookup(), signal, agent: false,
    headers: { "user-agent": "Mozilla/5.0 (compatible; Kioku)", accept: "text/html,text/plain,application/json;q=0.8,*/*;q=0.1", "accept-language": "es,en;q=0.7", "accept-encoding": "gzip, br, deflate" },
  }, (res) => {
    const chunks: Buffer[] = [];
    let size = 0;
    res.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BYTES) { req.destroy(new AssistantError("limit", "La página es demasiado grande")); return; }
      chunks.push(c);
    });
    res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    res.on("error", reject);
  });
  req.on("error", reject);
});

function decodeBody(p: RawPage): string {
  const enc = String(p.headers["content-encoding"] ?? "").trim().toLowerCase();
  const o = { maxOutputLength: MAX_BYTES * 3 };
  let b = p.body;
  try {
    if (enc === "gzip" || enc === "x-gzip") b = zlib.gunzipSync(b, o);
    else if (enc === "br") b = zlib.brotliDecompressSync(b, o);
    else if (enc === "deflate") b = zlib.inflateSync(b, o);
  } catch { throw new AssistantError("invalid", "No pude descomprimir la página (o es demasiado grande)"); }
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(String(p.headers["content-type"] ?? ""))?.[1] ?? /<meta[^>]{0,200}charset\s*=\s*["']?([\w-]+)/i.exec(b.subarray(0, 2048).toString("latin1"))?.[1] ?? "utf-8";
  try { return new TextDecoder(charset).decode(b); } catch { return new TextDecoder().decode(b); }
}

export interface WebOptions { homeDir: string; userHome: string; env?: NodeJS.ProcessEnv; fetchFn?: typeof fetch; fetchPage?: FetchPage }

export interface WebSettings { enabled: boolean; /** Buscar con el navegador de la app del Mac (apagado salvo que lo enciendas). */ browser: boolean; keys: SearchProvider[]; /** Quién atiende las búsquedas ahora. */ engine: string }

/** Fallo de un buscador: con `next`, se prueba el siguiente. */
class SearchFailure extends Error { limited: boolean; constructor(m: string, limited = false) { super(m); this.limited = limited; } }

export class WebAccess {
  private o: WebOptions;
  private seen = new Map<string, Set<string>>();

  /** Navegador de la app del Mac, si el servidor lo ofrece. */
  browser?: BrowserSearch;

  constructor(o: WebOptions) { this.o = o; }

  /* ajustes */

  private file(): string { return path.join(this.o.homeDir, ".kioku", SETTINGS_FILE); }

  /** Activado salvo que lo apagues. Un fichero ilegible se trata como apagado. */
  async enabled(): Promise<boolean> {
    let text: string;
    try { text = await fs.readFile(this.file(), "utf8"); }
    catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT"; }
    try { return (JSON.parse(text) as { enabled?: unknown }).enabled === true; } catch { return false; }
  }

  /** Buscar con el navegador de la app del Mac: solo si el usuario lo ha encendido. */
  async browserEnabled(): Promise<boolean> {
    try { return (JSON.parse(await fs.readFile(this.file(), "utf8")) as { browser?: unknown }).browser === true; } catch { return false; }
  }

  async setEnabled(on: boolean): Promise<void> { await this.write({ enabled: on, browser: await this.browserEnabled() }); }
  async setBrowser(on: boolean): Promise<void> { await this.write({ enabled: await this.enabled(), browser: on }); }

  private async write(settings: { enabled: boolean; browser: boolean }): Promise<void> {
    await fs.mkdir(path.dirname(this.file()), { recursive: true });
    const tmp = `${this.file()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(settings) + "\n", { mode: 0o600 });
    await fs.rename(tmp, this.file());
  }

  async settings(): Promise<WebSettings> {
    const keys = await listSearchKeys(this.o), browser = await this.browserEnabled();
    return { enabled: await this.enabled(), browser, keys, engine: keys.includes("tavily") ? "Tavily" : keys.includes("brave") ? "Brave" : browser && this.browser?.ready() ? BROWSER_ENGINE : "Exa" };
  }

  saveKey(p: SearchProvider, value: unknown): Promise<void> { return saveKiokuSecret(p, value, this.o); }
  removeKey(p: SearchProvider): Promise<void> { return removeKiokuSecret(p, this.o); }

  /* direcciones vistas */

  /** Direcciones que Kio puede abrir en una conversación. El mismo conjunto sigue valiendo en los mensajes siguientes. */
  urlsFor(conversation: string): Set<string> {
    const s = this.seen.get(conversation) ?? new Set<string>();
    this.seen.delete(conversation);
    this.seen.set(conversation, s); // la última usada, al final
    if (this.seen.size > MAX_CONVERSATIONS) this.seen.delete(this.seen.keys().next().value!);
    return s;
  }

  static allow(set: Set<string>, urls: string[]): void {
    for (const u of urls) {
      const k = urlKey(u);
      if (!k) continue;
      set.delete(k);
      set.add(k);
      if (set.size > MAX_SEEN) set.delete(set.values().next().value!);
    }
  }

  /* buscar */

  async search(rawQuery: string, signal?: AbortSignal): Promise<{ engine: string; hits: SearchHit[] }> {
    const query = rawQuery.replace(/\s+/g, " ").trim();
    if (!query) throw new AssistantError("invalid", "Falta qué buscar");
    if (query.length > MAX_QUERY) throw new AssistantError("limit", `La búsqueda es demasiado larga (máximo ${MAX_QUERY} caracteres): usa solo las palabras clave`);
    const tavily = await findSearchKey("tavily", this.o), brave = await findSearchKey("brave", this.o);
    const browser = this.browser;
    if (!tavily && !brave && browser?.ready() && await this.browserEnabled()) {
      try {
        const r = await browser.search(query, signal);
        const hits = clean(r.hits);
        if (hits.length) return { engine: r.engine, hits };
      } catch { if (signal?.aborted) throw new AssistantError("invalid", "Búsqueda cancelada"); /* siguen los buscadores sin cuenta */ }
    }
    const chain: [string, () => Promise<SearchHit[]>][] = [
      ...(tavily ? [["Tavily", () => this.tavily(query, tavily, signal)] as [string, () => Promise<SearchHit[]>]] : []),
      ...(brave ? [["Brave", () => this.brave(query, brave, signal)] as [string, () => Promise<SearchHit[]>]] : []),
      ...(tavily || brave ? [] : [["Exa", () => this.exa(query, signal)], ["Firecrawl", () => this.firecrawl(query, signal)], ["Tavily", () => this.tavily(query, null, signal)]] as [string, () => Promise<SearchHit[]>][]),
    ];
    let limited = false, last = "";
    for (const [engine, run] of chain) {
      try { return { engine, hits: clean(await run()) }; }
      catch (e) {
        if (signal?.aborted) throw new AssistantError("invalid", "Búsqueda cancelada");
        limited ||= e instanceof SearchFailure && e.limited;
        last = e instanceof SearchFailure ? e.message : "no responde";
      }
    }
    throw new AssistantError("invalid", tavily || brave ? `El buscador ha fallado: ${last}`
      : limited ? "Se ha agotado por ahora el límite gratuito de búsquedas. Prueba más tarde o pega en el ordenador una clave gratuita de Tavily: Gestión del asistente → Internet."
      : "Los buscadores no responden ahora mismo. Comprueba tu conexión o prueba más tarde.");
  }

  private async call(url: string, init: RequestInit, signal?: AbortSignal): Promise<any> {
    const timeout = AbortSignal.timeout(READ_MS);
    const r = await (this.o.fetchFn ?? fetch)(url, { ...init, redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (r.status === 401 || r.status === 403) throw new SearchFailure("rechaza la clave: revísala en Gestión del asistente → Internet");
    if (r.status === 429 || r.status === 402 || r.status === 432 || r.status === 433) throw new SearchFailure("límite de búsquedas agotado", true);
    if (!r.ok) throw new SearchFailure(`respondió ${r.status}`);
    const text = await r.text();
    // Exa contesta como flujo de eventos: el JSON va en su línea `data:`.
    return JSON.parse(/^data:(.*)$/m.exec(text)?.[1] ?? text);
  }

  /** Servicio MCP público de Exa, sin clave. Devuelve texto con un bloque por resultado. */
  private async exa(query: string, signal?: AbortSignal): Promise<SearchHit[]> {
    const j = await this.call("https://mcp.exa.ai/mcp", {
      method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "web_search_exa", arguments: { query, numResults: MAX_HITS } } }),
    }, signal);
    const text = String(j?.result?.content?.[0]?.text ?? j?.error?.message ?? "");
    const hits = text.split(/^(?=Title: )/m).map((b) => ({
      title: /^Title: (.*)$/m.exec(b)?.[1], url: /^URL: (.*)$/m.exec(b)?.[1], snippet: /^(?:Highlights|Text):([\s\S]*)/m.exec(b)?.[1],
    })).filter((h) => h.url);
    if (!hits.length || j?.result?.isError) throw new SearchFailure("no devolvió resultados", /rate limit/i.test(text));
    return hits as unknown as SearchHit[];
  }

  private async firecrawl(query: string, signal?: AbortSignal): Promise<SearchHit[]> {
    const j = await this.call("https://api.firecrawl.dev/v2/search", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query, limit: MAX_HITS }) }, signal);
    return (Array.isArray(j?.data?.web) ? j.data.web : []).map((x: any) => ({ title: x?.title, url: x?.url, snippet: x?.description }));
  }

  private async tavily(query: string, key: string | null, signal?: AbortSignal): Promise<SearchHit[]> {
    const auth: Record<string, string> = key ? { authorization: `Bearer ${key}` } : { "x-tavily-access-mode": "keyless" };
    const j = await this.call("https://api.tavily.com/search", { method: "POST", headers: { "content-type": "application/json", ...auth }, body: JSON.stringify({ query, max_results: MAX_HITS }) }, signal);
    return (Array.isArray(j?.results) ? j.results : []).map((x: any) => ({ title: x?.title, url: x?.url, snippet: x?.content }));
  }

  private async brave(query: string, key: string, signal?: AbortSignal): Promise<SearchHit[]> {
    const j = await this.call(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${MAX_HITS}`, { headers: { accept: "application/json", "x-subscription-token": key } }, signal);
    return (Array.isArray(j?.web?.results) ? j.web.results : []).map((x: any) => ({ title: x?.title, url: x?.url, snippet: x?.description }));
  }

  /* leer */

  async read(raw: string, signal?: AbortSignal, policy?: { allowedHost?: (host: string) => boolean; what?: string }): Promise<WebPage> {
    let u = checkWebUrl(raw);
    const allowed = (target: URL, redirected: boolean) => {
      if (!policy?.allowedHost || policy.allowedHost(target.hostname)) return;
      const what = policy.what ?? "las fuentes permitidas para este tema";
      throw new AssistantError(
        "invalid",
        redirected
          ? `La página redirige a ${target.hostname}, fuera de las fuentes autorizadas (${what})`
          : `${target.hostname} no está entre las fuentes autorizadas (${what})`,
      );
    };
    allowed(u, false);
    const timeout = AbortSignal.timeout(READ_MS);
    const s = signal ? AbortSignal.any([signal, timeout]) : timeout;
    for (let hop = 0; ; hop++) {
      let p: RawPage;
      try { p = await (this.o.fetchPage ?? fetchPublic)(u, s); }
      catch (e) {
        if (e instanceof AssistantError) throw e;
        if ((e as { code?: string }).code === "EPRIVATE") throw new AssistantError("invalid", "Esa dirección lleva a una red privada: Kio solo lee páginas públicas de internet");
        throw new AssistantError("invalid", timeout.aborted ? `${u.hostname} tarda demasiado en responder` : `No pude abrir ${u.hostname}`);
      }
      if (p.status >= 300 && p.status < 400 && p.headers.location) {
        if (hop >= MAX_REDIRECTS) throw new AssistantError("invalid", "La página redirige demasiadas veces");
        let next: string;
        try { next = new URL(String(p.headers.location), u).href; } catch { throw new AssistantError("invalid", `${u.hostname} redirige a una dirección que no existe`); }
        u = checkWebUrl(next);
        allowed(u, true);
        continue;
      }
      if (p.status === 401 || p.status === 403) throw new AssistantError("invalid", `${u.hostname} no deja leer esta página sin iniciar sesión o bloquea las lecturas automáticas`);
      if (p.status >= 400) throw new AssistantError("invalid", `${u.hostname} respondió ${p.status}`);
      const type = String(p.headers["content-type"] ?? "text/html").split(";")[0].trim().toLowerCase();
      if (!/^text\/|json$|xml$/.test(type)) throw new AssistantError("invalid", `Eso no es una página de texto (${type || "tipo desconocido"})`);
      const body = decodeBody(p);
      if (!/html|xml/.test(type)) return { url: u.href, title: "", text: body.trim(), links: [] };
      const page = htmlToText(body, u.href);
      const main = htmlToText(mainPart(body), u.href);
      if (main.text.length >= 400) { page.text = main.text; page.links = main.links; }
      if (page.text.length < 200 && /<script/i.test(body)) throw new AssistantError("invalid", `${u.hostname} necesita un navegador para mostrar su contenido: no he podido leerla`);
      return { url: u.href, ...page };
    }
  }
}

function clean(hits: { title?: unknown; url?: unknown; snippet?: unknown }[]): SearchHit[] {
  const text = (v: unknown, max: number) => (typeof v === "string" ? decodeEntities(v.replace(/<[^>]{0,200}>/g, "")).replace(/\s+/g, " ").trim().slice(0, max) : "");
  const out: SearchHit[] = [];
  for (const h of hits) {
    try { out.push({ title: text(h.title, 200), url: checkWebUrl(h.url).href, snippet: text(h.snippet, 500) }); } catch { /* resultado sin dirección utilizable */ }
  }
  return out.slice(0, MAX_HITS);
}
