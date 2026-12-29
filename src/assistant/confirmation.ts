// Confirmaciones del asistente: distinguir una respuesta de confirmación de una elección o ajuste,
// extraer opciones numeradas legibles y describir los cambios de un borrador sin escribir nada.
import type { Op } from "../core/proposals.ts";
import { parseNote } from "../core/markdown.ts";

/** Encabeza el borrador que el servidor añade a la respuesta de Kio. */
const DRAFT_HEADING = "**Borrador pendiente de tu aprobación**";

export type WriteMode = "direct" | "confirm" | "readonly";

/** Normaliza para comparar intención: minúsculas, sin tildes, espacios simples. */
export function normalizeIntent(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[’‘]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Qué significa un mensaje corto cuando hay un borrador esperando:
 * `apply`: «aplícalo», «aplica estos cambios», «adelante», «hazlo», «confirmo»…
 * `reject`: «descartarlo», «no», «cancela el borrador»…
 * `null`: es otra cosa (una pregunta, una opción, un ajuste…).
 * Un «sí» a secas solo vale si `previousReply`, lo último que dijo Kio, enseñaba el borrador.
 */
export function confirmationIntent(text: string, previousReply = ""): "apply" | "reject" | null {
  let t = normalizeIntent(text);
  t = t.replace(/^[¡¿"'“”«».,;:!?\s]+/, "").replace(/[¡¿"'“”«».,;:!?\s]+$/, "");
  t = t.replace(/[,.\s]+(?:por favor|gracias)$/u, "").replace(/^(?:por favor|gracias)[, ]+/u, "").trim();
  if (!t) return null;
  const apply = /^(?:(?:si|vale|ok|de acuerdo|perfecto|claro|bueno)[, ]+)?(?:aplicalos?|aplica(?:lo| esto| estos cambios| los cambios| el borrador| los cambios propuestos)?|aplicar(?: esto| estos cambios| los cambios| cambios)?|adelante|hazlo|confirmo|confirmado|confirmar|apruebo(?:lo)?|ejecutalo|guardar(?: esto| estos cambios| los cambios)?|guardalo)$/u;
  if (apply.test(t)) return "apply";
  if (previousReply.includes(DRAFT_HEADING) && /^(?:si|vale|ok|de acuerdo|perfecto|claro|dale)(?:[, ]+(?:si|vale|ok|claro|perfecto))*$/u.test(t)) return "apply";
  const reject = /^(?:(?:no|mejor no)[, ]+)?(?:descartar(?:lo| el borrador)?|descartalo|descarta(?:lo| el borrador)?|cancelar(?:lo)?|cancelalo|cancela(?:lo| el borrador)?|rechazar(?:lo)?|rechazalo|rechaza(?:lo)?|no(?:[ ,]+(?:lo )?apliques| aplicar)?|no gracias|dejalo|olvidalo)$/u;
  if (reject.test(t)) return "reject";
  return null;
}

/**
 * «Sí, aplícalo y además…»: confirma el borrador y pide algo más. Devuelve ese resto, tal como se escribió.
 * `null` si no confirma con palabras claras o si el resto parece corregir el borrador («aplícalo, pero a las 20:00»).
 */
export function confirmationRest(text: string): string | null {
  const m = /^[¡¿"'“”«».,;:!?\s]*(?:(?:s[ií]|vale|ok|de acuerdo|perfecto|claro|bueno)[,.!\s]+)*(?:apl[ií]ca(?:los?)?(?:\s+(?:esto|estos cambios|los cambios|el borrador|los cambios propuestos))?|adelante|hazlo|confirmo|gu[aá]rdalo)(?:\s+por favor)?(?:\s*[,.;!\n]+\s*(?:y\s+)?|\s+y\s+)(\S[\s\S]*)$/iu.exec(text.normalize("NFC"));
  if (!m) return null;
  const rest = normalizeIntent(m[1]);
  if (/^(?:solo|solamente|sin|con|cuando|a|al|el|la|los|las|en|de|del|desde|hasta|para|por|no (?:el|la|los|las|en|a|al|me))\b/u.test(rest)) return null;
  if (/\b(?:pero|aunque|excepto|salvo|menos|en vez|en lugar|mejor|cambi\w*|modific\w*|corrig\w*|correg\w*|ajust\w*|quit\w*|muev\w*|mover\w*|pon(?:lo|la|le|los|las)|borr\w*|elimin\w*|cancel\w*|descart\w*|espera\w*|todavia|aun no|no (?:(?:lo|la|los|las) )?(?:apliques|guardes|hagas|quiero))\b/u.test(rest)) return null;
  return m[1].trim();
}

/** El mensaje elige una opción o pide ajustar el borrador: no es una confirmación del borrador anterior. */
export function looksLikeChoiceOrRevision(text: string): boolean {
  const t = normalizeIntent(text);
  if (/^(?:opcion\s+)?(?:\d+|[a-d])(?:\b|[.):,-])/u.test(t)) return true;
  const bare = t.replace(/^[¿¡]+/u, "");
  if (/[?¿]/u.test(text) && /^(?:por que|que|como|cuando|donde|cual|quien|cuanto|me explicas|puedes explicar)\b/u.test(bare)) return false;
  return /\b(?:opcion|opciones|alternativa|mejor|en vez|en lugar|cambia|cambiar|ajusta|ajustar|quita|quitar|anade|anadir|pon|poner|prefiero|hazlo con|sin |solo |solamente|otra|otro)\b/u.test(t);
}

/** Un enunciado de meta u objetivo (sin pregunta) no es una consulta de solo lectura. */
function isGoalStatement(text: string): boolean {
  if (/[?¿]/u.test(text)) return false;
  const raw = normalizeIntent(text).replace(/^(?:kio|kioku)[, ]+/u, "");
  return /\btengo\b.*\b(?:meta|objetivo)s?\b/u.test(raw);
}

/** Preguntas de solo lectura u otras preguntas: nunca habilitan escrituras directas. */
export function isQuestionLike(text: string): boolean {
  if (/[?¿]/u.test(text)) return true;
  const t = normalizeIntent(text).replace(/^(?:kio|kioku)[, ]+/u, "").replace(/^por favor[, ]+/u, "");
  return /^(?:que|como|cuando|donde|cual|cuales|quien|quienes|cuanto|cuanta|cuantos|cuantas|por que|puedes|podrias|me puedes|me podrias|me ayudas|sabes|hay|tienes|tengo|esta|estan|es|son|sera|seran|hubo|significa|explica|cuentame|dime)\b/u.test(t);
}

/**
 * Consulta de solo lectura: pregunta por información o estado sin pedir un cambio.
 * En este modo no se permite escribir ni siquiera dejando una propuesta pendiente.
 */
export function isReadOnlyQuery(text: string): boolean {
  if (!isQuestionLike(text)) return false;
  const raw = normalizeIntent(text).replace(/^(?:kio|kioku)[, ]+/u, "").replace(/^por favor[, ]+/u, "");
  if (!raw) return false;
  // Si la pregunta pide una acción («¿Puedes crear…?», «¿Me ayudas a organizar…?») puede ser un encargo en borrador.
  if (/\b(?:crea\w*|apunta\w*|anad\w*|marca\w*|muev\w*|cancel\w*|renombr\w*|registr\w*|convert\w*|bloque\w*|reserv\w*|recordar|recuerd\w*|guard\w*|actualiz\w*|cambi\w*|edit\w*|reescrib\w*|sustitu\w*|quit\w*|borr\w*|elimin\w*|archiv\w*|complet\w*|program\w*|organiz\w*|orden\w*|prepar\w*|planific\w*|arregl\w*|haz\w*|hacer|hazme|dame|poner|pon\w*|usa(?:r)?|utiliza(?:r)?|propone\w*|sugier\w*|decid\w*)\b/u.test(raw)) return false;
  return true;
}

/** ¿Parece una orden concreta y pequeña (no una respuesta de disponibilidad ni un ajuste conversacional)? */
export function isConcreteSmallOrder(text: string): boolean {
  if (!text || isQuestionLike(text)) return false;
  return isDirectOrder(normalizeIntent(text));
}

/** Órdenes concretas reconocidas que sí pueden ejecutarse directamente (bajo impacto). */
function isDirectOrder(raw: string): boolean {
  if (!raw) return false;
  // Procesos explícitos y conocidos sobre «Sin organizar»: se mantienen directos.
  if (/\b(?:organiza|ordena|clasifica)\s+(?:la\s+)?bandeja\b/u.test(raw) || /\b(?:ordena|organiza)\s+lo que tengo sin organizar\b/u.test(raw)) return true;
  if (/^(?:por favor[, ]+)?(?:kio[, ]+)?ordena\s+(?:la|el)\s+(?:vista|tabla|lista)\s+de\s+la\s+base\b/u.test(raw)) return true;
  const base = raw.replace(/^(?:por favor[, ]+|kio[, ]+|kioku[, ]+)+/u, "");
  // Preferencia o regla explícita de fuentes para la memoria («usa solo jw.org…»): directa y acotada.
  if (/\b(?:usa|usar|utiliza|utilizar)\s+(?:solo|solamente|unicamente|exclusivamente)\b/u.test(base)) return true;
  // Hechos personales claros en primera persona que acompañan una petición pequeña («Soy celíaco, hazme una cena»).
  if (/^(?:soy|somos|me llamo|vivo|trabajo|estudio)\b/u.test(base)) return true;
  // Órdenes concretas sobre la memoria del usuario («corrige la preferencia…», «olvida el dato…»).
  if (/^(?:corrige|corregir)\s+(?:la\s+|el\s+|mi\s+|mis\s+)?(?:preferencia|recuerdo|dato)/u.test(base)) return true;
  if (/^(?:olvida|olvidar)\s+(?:la\s+|el\s+|esta\s+|este\s+|mi\s+|mis\s+)?(?:preferencia|recuerdo|dato)/u.test(base)) return true;
  // Órdenes imperativas concretas de bajo impacto (con o sin pronombre enclítico).
  if (/^(?:crea|apunta|anade|marca|mueve|cancela|renombra|registra|convierte|bloquea|reserva|recuerdame|recuerda|guarda|actualiza|cambia|edita|reescribe|sustituye|quita|borra|elimina|archiva|completa|programa)(?:me|lo|la|los|las|le|les)?\b/u.test(base)) return true;
  // Hechos inequívocos del día que ya se registraban como captura de bajo impacto.
  if (/^(?:he|hemos)\s+(?:leido|terminado|empezado|comenzado|hecho|meditado|practicado|ido|corrido|nadado|completado|visto|acabado|comprado|pagado|llamado|reservado|enviado)\b/u.test(base)) return true;
  if (/^(?:hoy|ayer|esta manana|esta tarde|anoche)\s+(?:he|me|ya|fui|hice|lei|medite|practique|corri|nade|vi|termine|empece|acabe)\b/u.test(base)) return true;
  if (/^(?:ya|acabo de)\s+(?:he|termine|empece|acabe|lei|hice|medite|practique|corri|nade|vi|compre|pague|llame)\b/u.test(base)) return true;
  return false;
}

/**
 * Clasifica el encargo del usuario antes de dejar escribir al modelo.
 * `direct`: solo captura rápida o una orden concreta de bajo impacto reconocida; se aplica con Deshacer.
 * `confirm`: por defecto para preguntas, peticiones no reconocidas, encargos exploratorios, ambiguos,
 * con lotes o que mezclan secciones; no se toca el espacio hasta una confirmación explícita.
 */
export function classifyWriteRequest(message: string, o: { capture?: boolean; origin?: string } = {}): { mode: WriteMode; reason: string } {
  if (o.capture || (o.origin && o.origin !== "user" && o.origin !== "computer")) return { mode: "direct", reason: "captura o encargo automático" };
  const raw = normalizeIntent(message);
  const direct = { mode: "direct" as const, reason: "orden concreta y pequeña" };
  const confirm = (reason: string) => ({ mode: "confirm" as const, reason });
  if (!raw) return confirm("mensaje sin orden concreta");
  if (isGoalStatement(message)) return confirm("meta o plan abierto: se prepara en borrador");
  if (isReadOnlyQuery(message)) return { mode: "readonly", reason: "consulta de solo lectura" };
  if (isQuestionLike(message)) return confirm("pregunta: no permite escrituras directas");

  // 1. Invitación a pensar, planificar u organizar (no es una orden de guardar).
  if (/\b(?:ayudame|ayudar(?:me)?|me ayudas|nos ayudas|ayudanos|me ayudarias)\b/u.test(raw)
      || /\b(?:quiero|necesito|vamos a|podemos|me gustaria|te pido)\s+(?:organizar|planificar|preparar|ordenar|estructurar|montar|disenar|pensar|hacer un plan)\b/u.test(raw)
      || /\b(?:como|de que manera)\s+(?:organizo|planifico|ordeno|preparo|estructuro|enfoco|lo hago)\b/u.test(raw)
      || /\b(?:prepara(?:me|r)?|planifica(?:me|r)?|planea(?:me)?|organiza(?:me|r)?|ordena(?:me)?|estructura(?:me)?|propon(?:me)?|sugiere(?:me)?|dame|busca(?:me)?|crea(?:me)?|haz(?:me)?|hacer(?:me)?|genera(?:me)?|elabora(?:me)?|escribe(?:me)?|arma(?:me)?|monta(?:me)?|disena(?:me)?)\s+(?:un|una|el|la|mis|mi|lo|las|los)?\s*(?:plan(?:es)?|planificacion|horario|agenda|semana|rutina|calendario|ideas?|opciones|alternativas|propuesta|borrador|reorganizacion|orden|huecos?|metas?|objetivos?)\b/u.test(raw)
      || /\b(?:planificar|organizar|ordenar|reorganizar)\s+(?:mi|mis|la|las|el|los|lo)\b/u.test(raw)
      || /\bprepara(?:me|r)?\s+(?:la|el|mi|mis|un|una|los|las)\b/u.test(raw)
      || /\b(?:poner orden|pongas orden|tengo que organizar|quiero organizar|necesito organizar|necesito planificar|quisiera organizar)\b/u.test(raw)
      || /\b(?:revisa(?:r)?|revisame)\s+(?:mi|el|lo)\s+espacio\b/u.test(raw)
      || /\b(?:arregla(?:r)?|deja(?:\s+lista?)?)\s+(?:todo|lo que)\b/u.test(raw)) {
    return confirm("petición exploratoria o de planificación");
  }

  // 2. Lotes y plurales que piden más de un cambio.
  if (/\b(?:todas?|todos?)\s+(?:mis|las|los|estas|esos|esas|el resto)\b/u.test(raw)
      || /\b(?:varias?|varios?)\s+(?:notas|tareas|eventos?|citas?|cosas|filas|entradas|registros|cambios|secciones?|libros|capitulos?)\b/u.test(raw)
      || /\b(?:estas|esas)\s+(?:notas|tareas|cosas)\b/u.test(raw)
      || /\b(?:el resto de|en bloque|por lotes?|cada una de|cada uno de)\b/u.test(raw)
      || /\b(?:todas?|todos?)\s+(?:las|los)\s+(?:notas|tareas|eventos?|citas?|filas|libros|capitulos?|habitos?|proyectos?)\b/u.test(raw)
      || /\b(?:dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|\d+)\s+(?:notas?|tareas?|eventos?|citas?|filas|cosas|cambios|secciones?|libros)\b/u.test(raw)) {
    return confirm("lote de cambios");
  }

  // 3. Varias acciones encadenadas o varias secciones con una conjunción.
  const action = String.raw`(?:crea\w*|anad\w*|apunt\w*|pon\w*|muev\w*|cambi\w*|actualiz\w*|marc\w*|registr\w*|conviert\w*|bloque\w*|reserv\w*|recuerd\w*|organiz\w*|orden\w*|prepar\w*|planific\w*|haz|hacer|dame|arregl\w*)`;
  if (new RegExp(`\\b${action}\\b[^.;!?\\n]{0,140}(?:,|\\by\\b|\\be\\b)[^.;!?\\n]{0,100}\\b${action}\\b`, "u").test(raw)) {
    return confirm("varias acciones en el mismo encargo");
  }
  const section = String.raw`(?:notas?|tareas?|agenda|calendario|eventos?|citas?|bases?|habitos?|proyectos?)`;
  if (new RegExp(`\\b${section}\\b[^.;!?\\n]{0,60}\\b(?:y|e|o|,)\\b[^.;!?\\n]{0,60}\\b${section}\\b`, "u").test(raw)) {
    return confirm("varias secciones en el mismo encargo");
  }

  // 4. Datos que faltan, referencias vagas o encargos abiertos.
  if (/\b(?:eso|esto|aquello|lo de (?:antes|ayer|la otra vez)|lo que (?:falta|haga falta|veas|creas|quieras|tenia|quedo)|lo que sea|algo|alguna|algun|unas|unos|varias|varios|muchas?|muchos?|cualquier(?:a)?|cosas?|asuntos?|encargos?|todo|toda|todos|todas)\b/u.test(raw)
      || /\b(?:arreglalo|organizalo|ordenalo|resuelvelo|ocupate|encargate|hazte cargo)\b/u.test(raw)
      || /\b(?:deja(?:r)?|pon(?:er)?)\s+(?:todo\s+)?(?:listo|en orden|arreglado)\b/u.test(raw)
      || /\b(?:sin (?:fecha|hora|decir|saber|datos)|cuando puedas|no se (?:cuando|como|donde|que)|donde (?:creas|veas|corresponda)|por ahi|mas o menos|un poco)\b/u.test(raw)) {
    return confirm("encargo ambiguo o con datos pendientes");
  }
  // 5. Por defecto, solo una orden concreta reconocida puede escribir directamente.
  if (isDirectOrder(raw)) return direct;
  return confirm("no se reconoce como orden concreta");
}

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const WEEKDAYS = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];

/** Cualquier fecha concreta: `AAAA-MM-DD`, «15 de junio (de 2027)», «15/6(/2027)» o un día relativo. «En junio» no es una. */
const DATE_TOKEN = new RegExp(
  `\\b(?:(?<iso>\\d{4}-\\d{2}-\\d{2})`
  + `|(?:(?:${WEEKDAYS.join("|")}),? )?(?:(?<day>\\d{1,2}) (?:de )?(?<month>${MONTHS.join("|")})(?: (?:de |del )?(?<year>\\d{4}))?|(?<d>\\d{1,2})/(?<m>\\d{1,2})(?:/(?<y>\\d{4}))?)`
  + `|(?<rel>hoy|pasado manana|manana|${WEEKDAYS.join("|")}))\\b`, "gu");
const DUE_NOUN = String.raw`(?:fecha (?:limite|tope|maxima)|(?:fecha de )?(?:entrega|vencimiento)|deadline)`;
/** Expresión de plazo justo antes de la fecha: «fecha límite (del curso) es el», «vence el», «antes del», «para el», «tengo hasta el»… */
const DUE_BEFORE = new RegExp(
  `\\b(?:(?:${DUE_NOUN}|(?<!(?:corto|medio|largo) )plazo|entreg\\w*|vence(?:n|ra|ran)?|venzan?)(?<between>(?: (?:de|del|el|la|los|las|mi)(?: \\w+){1,4}?)?)[:,]?(?: (?:es|sera|hasta|para))?`
  + `|(?:tengo|tenemos|hay)(?: de)?(?: plazo| tiempo)? hasta|a mas tardar|como (?:muy tarde|maximo)|no (?:mas tarde|despues) de|(?<weak>para|antes de))(?:l| del| el)?(?: dia)? ?$`, "u");
/** La expresión de plazo puede ir detrás: «el 15 de junio como muy tarde», «el 15 de junio es la fecha límite». */
const DUE_AFTER = new RegExp(`^,? (?:(?:ya )?(?<no>no) )?(?:a mas tardar|como (?:muy tarde|maximo|${DUE_NOUN})|(?:es|sera) (?:la |el |mi )?${DUE_NOUN})\\b`, "u");
const START = /\b(?:empiez|empez|empec|comien[zc]|comen[zc]|inici|arran[cq])\w*/u;
const NEGATION = /\b(?:no|ni|nunca|tampoco|sin(?! falta))\b/u;

/** Fechas dichas como plazo (o negadas como tal): `AAAA-MM-DD`, o `MM-DD` si no dijo el año. Inicio y disponibilidad no cuentan. */
function statedDeadlines(t: string, today: string): { date: string; negated: boolean }[] {
  const two = (n: number | string) => String(n).padStart(2, "0");
  const date = (d: string, m: number, y?: string) => `${y ? `${y}-` : ""}${two(m)}-${two(d)}`;
  const [year, month, day] = today.split("-").map(Number);
  const resolve = (g: Record<string, string | undefined>): string => {
    if (g.iso) return g.iso;
    if (g.day) return date(g.day, MONTHS.indexOf(g.month!) + 1, g.year);
    if (g.d) return date(g.d, Number(g.m), g.y);
    const weekday = WEEKDAYS.indexOf(g.rel!);
    const days = weekday >= 0 ? (weekday - new Date(year, month - 1, day).getDay() + 7) % 7 || 7 : ["hoy", "manana", "pasado manana"].indexOf(g.rel!);
    const d = new Date(year, month - 1, day + days);
    return date(String(d.getDate()), d.getMonth() + 1, String(d.getFullYear()));
  };
  const out: { date: string; negated: boolean }[] = [];
  let from = 0;
  for (const m of t.matchAll(DATE_TOKEN)) {
    const lead = t.slice(from, m.index);
    from = m.index + m[0].length;
    const before = DUE_BEFORE.exec(lead);
    const after = DUE_AFTER.exec(t.slice(from));
    if (!before && !after) continue;
    // La negación y el inicio solo cuentan en la misma frase que el plazo.
    const clause = (before ? lead.slice(0, before.index) : lead).split(/[.,;:!?¿¡()]| (?:y|e|pero|aunque|sino|porque) /u).at(-1)!;
    const between = before?.groups?.between ?? "";
    if (START.test(between) || (before?.groups?.weak && START.test(clause))) continue;
    out.push({ date: resolve(m.groups!), negated: !!after?.groups?.no || NEGATION.test(clause) || NEGATION.test(between) });
  }
  return out;
}

/**
 * Si se está preparando un plan para una meta, los únicos vencimientos admitidos son los plazos que indicó el usuario.
 * Negar después una fecha («no vence el 15 de junio») la retira. `undefined`: no es un plan y no se restringe nada.
 */
export function planDeadlines(userMessages: string[], today: string): string[] | undefined {
  const lines = userMessages.flatMap((m) => m.split(/[\r\n]+/)).map(normalizeIntent);
  if (!lines.some((t) => /\b(?:plan(?:es)?|metas?|objetivos?)\b/u.test(t))) return undefined;
  let allowed: string[] = [];
  for (const { date, negated } of lines.flatMap((t) => statedDeadlines(t, today))) {
    allowed = allowed.filter((d) => !d.endsWith(date) && !date.endsWith(d));
    if (!negated) allowed.push(date);
  }
  return allowed;
}

export interface Choice { number: number; label: string }

function plainInline(s: string): string {
  return s
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, a: string, b?: string) => b ?? a)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extrae las opciones tocables de una respuesta que siga la convención:
 * una línea `Opciones:` (o **Opciones** / ### Opciones) y una lista numerada de 2–3 elementos.
 * El texto original se conserva para clientes que solo muestran Markdown.
 */
export function extractChoices(text: string): Choice[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const header = /^\s*(?:#{1,4}\s*)?(?:\*\*|__)?opciones(?:\*\*|__)?\s*:?\s*$/iu;
  for (let h = lines.length - 1; h >= 0; h--) {
    if (!header.test(lines[h])) continue;
    const raw: string[] = [];
    let i = h + 1;
    while (i < lines.length && !lines[i].trim()) i++;
    while (i < lines.length) {
      const m = /^\s*(\d+)[.)]\s+(.+)$/u.exec(lines[i]);
      if (!m) break;
      let label = m[2].trim();
      i++;
      while (i < lines.length) {
        if (/^\s*\d+[.)]\s+/u.test(lines[i])) break;
        if (!lines[i].trim()) {
          let j = i;
          while (j < lines.length && !lines[j].trim()) j++;
          if (j < lines.length && /^\s*\d+[.)]\s+/u.test(lines[j])) { i = j; continue; }
          break;
        }
        if (/^\s+/.test(lines[i]) && !/^\s*(?:[-*•>]|#{1,6}\s)/u.test(lines[i])) { label += ` ${lines[i].trim()}`; i++; continue; }
        break;
      }
      raw.push(plainInline(label));
      while (i < lines.length && !lines[i].trim()) {
        let j = i;
        while (j < lines.length && !lines[j].trim()) j++;
        if (j < lines.length && /^\s*\d+[.)]\s+/u.test(lines[j])) { i = j; break; }
        break;
      }
    }
    if (raw.length < 2 || raw.length > 3) return [];
    return raw.map((label, n) => ({ number: n + 1, label }));
  }
  return [];
}

function formatValue(v: unknown): string {
  if (v === null || v === undefined) return "(quitar)";
  if (typeof v === "string") return `«${v.length > 80 ? `${v.slice(0, 77)}…` : v}»`;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return `[${v.map(formatValue).join(", ")}]`;
  return JSON.stringify(v);
}

function bodyPreview(text: string): string {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "").trim();
  const line = body.split("\n").find((l) => l.trim()) ?? "";
  const clean = plainInline(line.replace(/^#{1,6}\s+/, ""));
  return clean.length > 110 ? `${clean.slice(0, 107)}…` : clean;
}

/** Vencimiento que dejará guardado el texto de una nota, con el anterior si cambia. */
function duePreview(text: string, path: string, before?: unknown): string {
  const due = parseNote(text, path).frontmatter.due ?? null;
  const old = before ?? null;
  if (due === null && old === null) return "";
  return ` (vencimiento: ${old !== null && old !== due ? `${formatValue(old)} → ` : ""}${formatValue(due)})`;
}

/** Propiedades simples que cambia un `update`: al acumular un borrador, ahí van también las de `set_props`. El vencimiento lo dice `duePreview`; `id`, `type` y `created` no se cambian. */
function propsPreview(text: string, path: string, current?: Record<string, unknown>): string {
  if (!current) return "";
  const next = parseNote(text, path).frontmatter;
  const simple = (v: unknown) => v === null || typeof v !== "object" || (Array.isArray(v) && v.every((x) => x === null || typeof x !== "object"));
  const changes = [...new Set([...Object.keys(current), ...Object.keys(next)])]
    .filter((k) => !["due", "id", "type", "created"].includes(k) && simple(current[k]) && simple(next[k]) && JSON.stringify(current[k]) !== JSON.stringify(next[k]))
    .map((k) => `${k}: ${k in current ? formatValue(current[k]) : "—"} → ${formatValue(next[k])}`);
  return changes.length ? ` (${changes.join(" · ")})` : "";
}

/** Una línea legible y exacta por operación de una propuesta. */
export function describeOp(op: Op, currentFm?: (path: string) => Record<string, unknown> | undefined): string {
  switch (op.op) {
    case "create": {
      const preview = bodyPreview(op.text);
      try {
        const parsed = parseNote(op.text, op.path);
        const fm = parsed.frontmatter;
        if ((fm.kind === "event" || fm.kind === "block") && typeof fm.title === "string") {
          const when = typeof fm.start === "string" && typeof fm.end === "string" ? ` (${fm.start.replace("T", " ")} – ${fm.end.slice(-5)})` : "";
          return `Crear ${fm.kind === "event" ? "evento" : "bloque"} «${fm.title}»${when} en «${op.path}»`;
        }
      } catch { /* sin frontmatter legible */ }
      return `Crear «${op.path}»${duePreview(op.text, op.path)}${preview ? `: ${preview}` : ""}`;
    }
    case "update": {
      const current = currentFm?.(op.path);
      return `Modificar el contenido de «${op.path}»${duePreview(op.text, op.path, current?.due)}${propsPreview(op.text, op.path, current)}`;
    }
    case "move": return `Mover «${op.from}» → «${op.to}»`;
    case "trash": return `Mover a la papelera «${op.path}»`;
    case "setProp": {
      const fm = currentFm?.(op.path);
      const changes = Object.entries(op.props).map(([k, v]) => {
        const before = fm && k in fm ? formatValue(fm[k]) : "—";
        return `${k}: ${before} → ${formatValue(v)}`;
      });
      return `Cambiar propiedades de «${op.path}» (${changes.join(" · ")})`;
    }
  }
}

export function describeOps(ops: Op[], currentFm?: (path: string) => Record<string, unknown> | undefined): string[] {
  return ops.map((op) => describeOp(op, currentFm));
}

export function stagedPreviewText(ops: Op[], currentFm?: (path: string) => Record<string, unknown> | undefined): string {
  const lines = describeOps(ops, currentFm);
  return `\n\n${DRAFT_HEADING} (no se ha cambiado nada todavía):\n${lines.map((l) => `- ${l}`).join("\n")}\n\nSi es lo que quieres, responde «sí» o «aplícalo» para aplicar solo estos cambios; si no, dime qué ajusto.`;
}
