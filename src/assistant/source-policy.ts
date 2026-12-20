// Preferencias de fuentes por tema: se leen del texto de las preferencias compartidas y se aplican en el servidor
// a resultados de búsqueda, páginas abiertas, redirecciones y citas. No dependen de que el modelo obedezca.
export interface SourceRule {
  /** Temas (en minúsculas y sin tildes) a los que se aplica; vacío = cualquier tema. */
  topics: string[];
  /** Dominios autorizados (minúsculas, sin esquema ni ruta). */
  domains: string[];
  /** Cláusula original que originó la regla. */
  text: string;
}

const fold = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const RESTRICTION = /\b(?:lim[ií]tate|restr[ií]ngete)\b[\s\S]{0,40}?\b(?:a|en)?\b|\b(?:usa(?:r)?|utiliza(?:r)?|busca(?:r)?|consulta(?:r)?|emplea(?:r)?)\b[^.!?\n;]{0,60}?\b(?:solo|solamente|[uú]nicamente|exclusivamente)\b|\b(?:solo|solamente|[uú]nicamente|exclusivamente)\b[^.!?\n;]{0,60}?\b(?:fuentes?|sitios?|dominios?|webs?|p[áa]ginas?|usa(?:r)?|utiliza(?:r)?|busca(?:r)?)\b/iu;

const STOP_TOPICS = new Set([
  "resto", "restantes", "general", "otras", "otros", "cualquier", "cualquiera", "demas", "lo", "las", "los", "el", "la",
  "un", "una", "unos", "unas", "esto", "eso", "esos", "esas", "estos", "estas", "que", "de", "en", "para", "por", "con",
  "sobre", "cuando", "si", "tema", "temas", "asunto", "asuntos", "consulta", "consultas", "pregunta", "preguntas", "cosa", "cosas",
  "contenido", "contenidos", "recuerda", "recuerdes", "memoriza", "aprende", "preferencia", "preferencias", "quiero", "me",
  "gusta", "gustan", "usar", "usa", "utilizar", "utiliza", "buscar", "busca", "solo", "solamente", "unicamente", "exclusivamente",
]);

const DOMAIN_RE = /(?:^|[^\p{L}\p{N}-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})(?![a-z0-9-])/giu;

export function extractDomains(text: string): string[] {
  const out: string[] = [];
  const add = (raw: string) => {
    const value = raw.toLowerCase().replace(/\.+$/, "");
    if (value && !out.includes(value)) out.push(value);
  };
  for (const m of text.matchAll(DOMAIN_RE)) {
    const candidate = m[1].toLowerCase().replace(/\.+$/, "");
    if (candidate && !candidate.split(".").some((label) => label.length > 63)) add(candidate);
    // Después de un dominio puede venir otro sin separador de palabra (p. ej. «jw.org,wol.jw.org»): se accepta la coma.
  }
  // El regex consume la coma/espacio anterior; para listas separadas solo por comas hace falta una segunda pasada.
  const loose = text.match(/[a-z0-9][a-z0-9.-]*\.[a-z]{2,24}/giu) ?? [];
  for (const raw of loose) {
    const host = raw.toLowerCase().replace(/[.\-]+$/, "");
    if (!host.includes("..") && !host.startsWith("-") && !host.endsWith("-")) add(host);
  }
  return out;
}

function topicRoots(topic: string): string[] {
  const base = fold(topic).replace(/[^\p{L}\p{N}]+/gu, "");
  if (!base) return [];
  const roots = new Set<string>([base]);
  const add = (x: string) => { if (x.length >= 2) roots.add(x); };
  const stemmed = new Set<string>([base]);
  if (base.length > 4) {
    if (base.endsWith("es") || base.endsWith("as") || base.endsWith("os")) {
      stemmed.add(base.slice(0, -2));
      stemmed.add(base.slice(0, -1));
    } else if (base.endsWith("s")) {
      stemmed.add(base.slice(0, -1));
    }
  }
  for (const s of stemmed) {
    add(s);
    if (s.length >= 4 && /[oa]$/.test(s)) add(s.slice(0, -1));
    if (s.length >= 5) add(s.slice(0, 5));
  }
  return [...roots];
}

const RELIGIOUS_SYNONYMS = [
  "biblia", "biblias", "biblico", "biblica", "biblicos", "biblicas", "escritura", "escrituras", "jesus", "cristo", "cristiana", "cristiano",
  "dios", "iglesia", "iglesias", "oracion", "oraciones", "orar", "evangelio", "evangelios", "salmo", "salmos", "proverbio", "proverbios",
  "genesis", "exodo", "levitico", "numeros", "deuteronomio", "mateo", "marcos", "lucas", "juan", "hechos", "romanos", "corintios",
  "galatas", "efesios", "filipenses", "colosenses", "tesalonicenses", "timoteo", "tito", "filemon", "hebreos", "santiago", "pedro",
  "apocalipsis", "cristianismo", "catolico", "catolica", "protestante", "judio", "judia", "judaismo", "islam", "musulman", "musulmana",
  "budismo", "hinduismo", "testigo", "testigos", "jehova", "predicacion", "sermon", "misa", "parroquia", "alabanza", "adoracion",
  "espiritual", "espiritualidad", "espirituales", "religion", "religiones", "religioso", "religiosa", "religiosos", "religiosas", "fe", "jw",
];

function topicMatches(topic: string, tokens: string[], foldedText: string): boolean {
  if (!topic) return false;
  const roots = topicRoots(topic);
  if (tokens.some((tok) => roots.some((r) => (r.length <= 2 ? tok === r : tok.startsWith(r))))) return true;
  if (foldedText.includes(fold(topic))) return true;
  const t = fold(topic);
  if (/^(?:espiri|bibli|religi)/.test(t)) {
    return RELIGIOUS_SYNONYMS.some((word) => tokens.some((tok) => tok === word || (word.length >= 5 && tok.startsWith(word.slice(0, 5)))));
  }
  return false;
}

export function ruleMatchesText(rule: SourceRule, text: string): boolean {
  if (!rule.topics.length) return true;
  const folded = fold(text);
  const tokens = folded.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!tokens.length) return false;
  return rule.topics.some((topic) => topicMatches(topic, tokens, folded));
}

function cleanTopicPhrase(raw: string): string[] {
  let s = raw.trim();
  // Quita la parte introductoria hasta la última preposición de tema (p. ej. «Recuerda que para temas...»).
  let last = -1;
  let lastEnd = 0;
  for (const m of s.matchAll(/\b(?:para|sobre|en|cuando(?:\s+\w+){0,2}\s+de|si\s+(?:es|son|se\s+trata)\s+de)\b/giu)) {
    last = m.index ?? -1;
    lastEnd = last + m[0].length;
  }
  if (last >= 0) s = s.slice(lastEnd);
  s = s.replace(/^[\s,:;\-]+/, "");
  for (let i = 0; i < 4; i++) {
    const before = s;
    s = s.replace(/^(?:temas?|asuntos?|consultas?|preguntas?|cosas?|contenidos?|de|sobre|en|el|la|los|las|que)\b[\s,:;\-]*/iu, "");
    if (s === before) break;
  }
  s = s.replace(/\b(?:como\s+fuentes?|en\s+internet|de\s+internet|para\s+buscar|cuando\s+busques)\b[\s\S]*$/iu, "");
  return s
    .split(/\s*[,;]\s*|\s+\b(?:y|e|o|u)\b\s+/iu)
    .map((part) => fold(part).replace(/[^\p{L}\p{N}\s-]+/gu, " ").replace(/\s+/g, " ").trim())
    .map((part) => part.replace(/^(?:temas?|asuntos?|consultas?|preguntas?|cosas?|de|sobre|en|el|la|los|las|que|para)\s+/u, "").trim())
    .filter((part) => part.length >= 2 && part.length <= 60 && !STOP_TOPICS.has(part));
}

function parseClause(clause: string): SourceRule | null {
  const match = RESTRICTION.exec(clause);
  if (!match) return null;
  const domains = extractDomains(clause);
  if (!domains.length) return null;
  let topics = cleanTopicPhrase(clause.slice(0, match.index));
  if (!topics.length) {
    // «Solo usa jw.org para temas espirituales»: los temas van después de la restricción.
    const after = clause.slice((match.index ?? 0) + match[0].length);
    const tm = /\b(?:para|sobre|en|cuando\s+(?:\w+\s+)?(?:sea|se\s+trate|hable)|si\s+(?:es|son|se\s+trata)\s+de)\s+(?:temas?|asuntos?|consultas?|preguntas?)?\s*([^.;]+)/iu.exec(after);
    if (tm) topics = cleanTopicPhrase(tm[1]);
  }
  if (topics.some((topic) => STOP_TOPICS.has(topic))) topics = topics.filter((topic) => !STOP_TOPICS.has(topic));
  const cleanedText = clause.trim();
  // «Para el resto, busca donde convenga» no tiene restricción ni dominios: no genera regla.
  return { topics, domains, text: cleanedText };
}

export function parseSourceRules(preferences: (string | { text: string })[]): SourceRule[] {
  const rules: SourceRule[] = [];
  const seen = new Set<string>();
  for (const pref of preferences) {
    const text = typeof pref === "string" ? pref : pref.text;
    if (!text) continue;
    const clauses = text.replace(/\s+/g, " ").split(/\n+|(?<=[.!?;])\s+/).map((c) => c.trim()).filter(Boolean);
    for (const clause of clauses) {
      const rule = parseClause(clause);
      if (!rule) continue;
      const key = `${rule.topics.join(",")}|${[...rule.domains].sort().join(",")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rules.push(rule);
    }
  }
  return rules;
}

export function matchingSourceRules(rules: SourceRule[], texts: string[]): SourceRule[] {
  if (!rules.length) return [];
  return rules.filter((rule) => texts.some((text) => !!text && ruleMatchesText(rule, text)));
}

export function hostAllowed(rawUrlOrHost: string, domains: string[]): boolean {
  let host: string;
  try {
    host = rawUrlOrHost.includes("://") ? new URL(rawUrlOrHost).hostname : rawUrlOrHost;
  } catch {
    return false;
  }
  host = host.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  if (!host) return false;
  return domains.some((raw) => {
    const d = raw.toLowerCase().replace(/\.$/, "");
    if (!d) return false;
    return host === d || host.endsWith(`.${d}`);
  });
}

export function urlAllowedByRules(rawUrl: string, rules: SourceRule[]): boolean {
  if (!rules.length) return true;
  let host: string;
  try { host = new URL(rawUrl).hostname; } catch { return false; }
  return rules.every((rule) => hostAllowed(host, rule.domains));
}

export function allowedDomainsLabel(rules: SourceRule[]): string {
  const all = [...new Set(rules.flatMap((r) => r.domains))];
  return all.join(", ");
}

function cleanTrailingUrl(url: string): { url: string; tail: string } {
  let end = url.length;
  while (end > 0 && ".,;:!?…»)]}".includes(url[end - 1])) end--;
  return { url: url.slice(0, end), tail: url.slice(end) };
}

/** Deja solo citas a las fuentes autorizadas en la respuesta final (defensa extra tras las herramientas). */
export function filterCitationsInAnswer(answer: string, rules: SourceRule[]): string {
  if (!answer || !rules.length) return answer;
  const allowed = (url: string) => urlAllowedByRules(url, rules);
  let out = answer.replace(/!?\[([^\]]*)\]\((https?:\/\/[^\s)]+)([^)]*)\)/giu, (all, label: string, url: string) => {
    return allowed(url) ? all : label;
  });
  out = out.replace(/<(https?:\/\/[^>\s]+)>/giu, (all, url: string) => (allowed(url) ? all : ""));
  out = out.replace(/https?:\/\/[^\s<>"'`\\\]]+/giu, (raw: string) => {
    const { url, tail } = cleanTrailingUrl(raw);
    return allowed(url) ? raw : tail;
  });
  return out.replace(/[ \t]{2,}/g, " ").replace(/[ \t]+([.,;:])/g, "$1");
}
