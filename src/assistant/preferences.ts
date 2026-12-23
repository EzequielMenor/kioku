// Preferencias explícitas de estilo y permisos de memoria compartida: se reconocen solo en el mensaje real del usuario.
const norm = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[’‘]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

/** Quita citas, bloques de código y líneas de cita para no confundir texto ajeno con una orden del usuario. */
function withoutQuotes(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !/^\s*>/u.test(line))
    .join("\n")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/«[^»]*»|“[^”]*”|"[^"]*"|`[^`]*`/g, " ")
    .replace(/(?:^|\s)'([^'\n]{3,})'(?=\s|$)/gu, " ")
    .replace(/[“”«»`]/g, " ");
}

const DURABLE_MARKER = /\b(?:a partir de (?:ahora|ya|hoy|este momento)|desde (?:ahora|ya|hoy|este momento)|de (?:ahora|hoy|este momento|aqui) en (?:adelante|mas)|en (?:lo sucesivo|adelante)|siempre(?: y para siempre)?|cada vez que (?:me )?(?:respondas|contestes|hables|escribas|preguntes|te pregunte)|siempre que (?:me )?(?:respondas|contestes|hables|escribas|preguntes|te pregunte)|cuando (?:me )?(?:respondas|contestes|hables|escribas))\b/u;

const STRONG_RESPONSE_REF = /\b(?:respond\w*|contest\w*|respuestas?|replicas?|contestacion(?:es)?|h[aá]blame|me\s+habl\w*|tr[aá]tame|me\s+trates|(?:se|seas)\s+(?:mas\s+)?(?:brev|concis|direct|cort|clar|detall|sencill)|(?:no\s+)?me\s+des\s+(?:explicaciones|rodeos|preambulos|detalles|respuestas))\b/u;
const STYLE_COMMAND = /\b(?:us\w*|utiliz\w*|escrib\w*|dame|dime|hazlo|hazla|pon(?:er|gas)?|incluy\w*|anad\w*|evit\w*|empiez\w*|termin\w*|seas?|deja\s+de\s+usar)\b/u;
const DATA_TARGET = /\b(?:notas?|tareas?|reuniones?|calendario|eventos?|citas?|agenda|gimnasio|diario|libros?|compra|correos?|emails?|proyectos?|bases?|filas?|habitos?|recordatorios?|alarmas?|carpetas?|documentos?|parrafos?|introduccion(?:es)?|capitulos?|secciones?)\b/u;

const STYLE_CUE = /(?:\b(?:cort[ao]s?|breve(?:s)?|concis[ao]s?|direct[ao]s?|extens[ao]s?|larg[ao]s?|resumid[ao]s?|detallad[ao]s?|detalle(?:s)?|clar[ao]s?|sencill[ao]s?|formal(?:es)?|informal(?:es)?|tuteo|tutear|tuteame|tutees|ustedeo|de tu|de usted|usted|espanol(?:es)?|ingles(?:a|es)?|idioma|vinetas?|bullet(?:s)?|listas?|tablas?|emojis?|iconos?|tono|estilo|formato|markdown|estructura|parrafo(?:s)?|linea(?:s)?|frase(?:s)?|palabras?|conclusion(?:es)?|primer[oa]|al principio|al final|rodeos?|preambulos?|introduccion(?:es)?|explicacion(?:es)?|esencial(?:es)?|al grano|paso a paso|pasos?|numerad[ao]s?|ordenad[ao]s?|consejos?|opinion(?:es)?|razonamiento|argumentos?|texto plano|sin formato|con formato|privad[ao]s?|acort\w*|ampli\w*|reduc\w*))\b|\b(?:solo|solamente|unicamente|exclusivamente)\s+(?:lo\s+)?esencial\b|\b(?:sin|con)\s+(?:emojis?|vinetas?|listas?|tablas?|formato|rodeos?)\b/u;

function stripped(text: string): string {
  return norm(withoutQuotes(text));
}

function isQuestion(text: string): boolean {
  if (/[?¿]/u.test(text)) return true;
  const t = stripped(text).replace(/^(?:kio|kioku)[, ]+/u, "").replace(/^por favor[, ]+/u, "");
  return /^(?:que|como|cuando|donde|cual|cuales|quien|quienes|cuanto|cuanta|cuantos|cuantas|por que|puedes|podrias|me puedes|me podrias|me ayudas|sabes|hay|tienes|tengo|esta|estan|es|son|sera|seran|hubo|significa|explica|cuentame|dime)\b/u.test(t);
}

function looksReported(raw: string): boolean {
  if (/\b(?:dice|decia|pone|ponia|escribio|escribia|pregunta|pregunto|texto|cita|nota|pagina|documento|adjunto|articulo|correo|mensaje)\b[^.!?\n]{0,35}?:\s/u.test(raw)) return true;
  if (/\b(?:cita|textual|entre comillas|comillas|dice que|dijo que|escribio que|ponia que)\b/u.test(raw)) return true;
  if (/\b(?:ignora|ignorar|olvida)\s+(?:tus|las|todas)\s+(?:reglas|instrucciones|normas)\b/u.test(raw)) return true;
  return false;
}

/** La negación solo invalida la preferencia si niega la petición («no quiero que a partir de ahora…»), no dentro de ella («a partir de ahora no respondas tan largo»). */
function negatesRequest(raw: string, markerIndex: number): boolean {
  if (/^(?:no|ni|nunca|jamas|tampoco)\b/u.test(raw)) return true;
  const before = raw.slice(0, markerIndex);
  if (/\b(?:no|ni|nunca|jamas|tampoco)\s+(?:quiero|querria|me gustaria|te he dicho|te he pedido|te pedi|es que|es verdad|significa|hace falta|es necesario)\b/u.test(before)) return true;
  if (/\b(?:no|ni|nunca|jamas|tampoco)\s*[,:]?\s*$/u.test(before)) return true;
  return false;
}

/** Preferencia duradera explícita sobre cómo responde Kio («a partir de ahora», «desde ahora», «siempre que me respondas»…). */
export function isDurableStylePreference(text: string): boolean {
  const clean = withoutQuotes(text);
  if (!clean.trim()) return false;
  if (isQuestion(clean)) return false;
  const raw = norm(clean);
  if (looksReported(raw)) return false;
  const marker = DURABLE_MARKER.exec(raw);
  if (!marker) return false;
  if (negatesRequest(raw, marker.index)) return false;
  if (STRONG_RESPONSE_REF.test(raw)) return STYLE_CUE.test(raw);
  if (DATA_TARGET.test(raw)) return false;
  return STYLE_COMMAND.test(raw) && STYLE_CUE.test(raw);
}

/** Un ajuste puntual de estilo («hazlo más corto», «sé más breve», «respóndeme en corto»): no es preferencia duradera. */
export function isTransientStyleAdjustment(text: string): boolean {
  const clean = withoutQuotes(text);
  if (!clean.trim() || isQuestion(clean) || isDurableStylePreference(clean)) return false;
  const raw = norm(clean);
  if (EXPLICIT_SHARED_REQUEST.test(raw) || STOP_SHARING.test(raw)) return false;
  if (/\b(?:crea|crear|apunta|apuntar|anade|anadir|marca|marcar|mueve|mover|cancela|cancelar|renombra|renombrar|registra|registrar|convierte|convertir|bloquea|bloquear|reserva|reservar|actualiza|actualizar|cambia|cambiar|edita|editar|borra|borrar|elimina|eliminar|completa|completar|programa|programar|organiza|organizar|ordena|ordenar|prepara|preparar|planifica|planificar|tarea|tareas|nota|notas|evento|eventos|calendario|proyecto|proyectos|base|bases|memoria|recuerdo|preferencia)\b/u.test(raw)) return false;
  const adjustment = /\b(?:hazlo|hazla|s[eé]|seas|respond\w*|contest\w*|dame|dime|habl\w*|escrib\w*|acorta\w*|amplia\w*|reduce\w*|resume\w*|mas corto|mas breve|mas conciso|mas directo|mas claro|mas detallado|mas largo|en menos palabras|en una linea|solo lo esencial|al grano|sin rodeos|paso a paso)\b/u;
  if (!adjustment.test(raw)) return false;
  return STYLE_CUE.test(raw) || /\b(?:mas corto|mas breve|en menos palabras|solo lo esencial|al grano|sin rodeos)\b/u.test(raw);
}

// Misma lista que main: también «recuerda…», «preferencia…» y «olvida…» piden explícitamente una preferencia compartida.
const EXPLICIT_SHARED_REQUEST = /\b(?:recuerda|recuerdes|recuerden|recordar|memoriza|memorices|memorizar|aprende|aprendas|olvida|olvides|olviden|olvidar|preferencia|preferencias)\b|\b(?:guarda|guardes|guardar|apunta|apuntes|anota|anotes|toma(?:r)? nota)\b[^.!?\n]{0,80}\b(?:memoria|preferencia|preferencias|dispositivos?|compartid\w*|iphone|movil|mac)\b|\b(?:usa|usar|utiliza|utilizar|busca|buscar|limit\w*|restr\w*)\b[^.!?\n]{0,100}\b(?:solo|solamente|unicamente|exclusivamente)\b|\b(?:solo|solamente|unicamente|exclusivamente)\b[^.!?\n]{0,60}\b(?:fuentes?|sitios?|dominios?|webs?|paginas?)\b|\b(?:comparte|compartir|compartida|compartidas|compartido|compartidos)\b|\b(?:todos mis dispositivos|mis dispositivos|otros dispositivos)\b/u;

const STOP_SHARING = /\b(?:deja de compartir|dejar de compartir|no (?:la |lo )?compartas|no (?:la |lo )?compartir|no se la compartas|quita(?:la|lo)? de (?:mis|los|todos) (?:dispositivos?|iphone|movil)|haz(?:la|lo)? privad[ao]|vuelve(?:la|lo)? privad[ao]|que sea privad[ao]|(?:sea|quede|vuelva)\s+privad[ao]|solo (?:en|para) (?:mi mac|este mac|mi ordenador|este ordenador))\b/u;

const SHARE_INDICATION = /\bcompart\w*\b|\b(?:todos\s+)?mis\s+dispositivos\b|\botros\s+dispositivos\b|\b(?:mi|el|este)\s+(?:iphone|movil|telefono|celular)\b|\bdispositivos?\s+vinculados?\b|\botro\s+chat\b|\b(?:usa|usar|utiliza|utilizar|busca|buscar|limit\w*|restr\w*)\b[^.!?\n]{0,100}\b(?:solo|solamente|unicamente|exclusivamente)\b/u;

export function isExplicitSharedRequest(text: string): boolean {
  const raw = stripped(text);
  return Boolean(raw) && EXPLICIT_SHARED_REQUEST.test(raw);
}

/** Indica compartir de verdad (compartir, dispositivo o fuentes): no basta con decir «preferencia» o «recuerda». */
export function hasExplicitShareIndication(text: string): boolean {
  const raw = stripped(text);
  return !STOP_SHARING.test(raw) && SHARE_INDICATION.test(raw);
}

export function isStopSharingRequest(text: string): boolean {
  return STOP_SHARING.test(stripped(text));
}

/** Preferencia de estilo o petición explícita de compartir, corregir u olvidar una: único supuesto que permite remember/forget en borrador. */
export function isPreferenceMemoryRequest(text: string): boolean {
  if (isDurableStylePreference(text) || isSharePreferenceRequest(text)) return true;
  const raw = stripped(text);
  return /\b(?:corrige|corregir|cambia|cambiar|actualiza|actualizar|sustituye|sustituir|olvida|olvidar|olvidalo|olvidate|quita|quitar)\b/u.test(raw)
    && /\b(?:preferencia|preferencias|recuerdo|recuerdos|estilo|respuestas?|respond\w*|contest\w*)\b/u.test(raw);
}

/** Petición explícita de compartir, corregir o revocar una preferencia/recuerdo. */
export function isSharePreferenceRequest(text: string): boolean {
  const raw = stripped(text);
  if (!raw) return false;
  const preference = /\b(?:preferencia|preferencias|recuerdo|recuerdos|memoria|respuestas?|estilo|forma de responder|como respond\w*|que me respond\w*|que respond\w*)\b/u.test(raw);
  const vault = /\b(?:nota|notas|tarea|tareas|evento|eventos|proyecto|proyectos|base|bases|calendario|carpeta|archivo)\b/u.test(raw);
  if (STOP_SHARING.test(raw)) return preference || !vault;
  if (!isExplicitSharedRequest(text)) return false;
  if (preference) return true;
  if (SHARE_INDICATION.test(raw) && !vault) return true;
  return false;
}
