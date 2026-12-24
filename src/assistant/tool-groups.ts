// Qué herramientas recibe Kio en cada encargo (JARV-33). Mandar las 45 en cada vuelta cuesta unos 5.700 tokens; aquí se
// eligen por grupos según el mensaje (y los mensajes anteriores del hilo). Si falta alguna, el modelo la pide con
// `more_tools` y la tiene en la vuelta siguiente: equivocarse cuesta una vuelta, nunca deja a Kio sin poder hacerlo.
// Elegir herramientas no da permisos: Kioku sigue decidiendo qué se ejecuta y con qué nivel.

/** El modelo pide más grupos con esta herramienta (la resuelve el motor, no el daemon). */
export const MORE_TOOLS = "more_tools";

/** Siempre: buscar, leer, qué hay hoy, las skills y pedir más herramientas. */
export const CORE_TOOLS = ["search", "read_note", "today", "skill_view", MORE_TOOLS];

export interface ToolGroup { label: string; tools: string[]; when: RegExp }

const DAYS = "lunes|martes|miercoles|jueves|viernes|sabado|domingo";

// Las expresiones se aplican al texto en minúsculas y sin tildes.
export const TOOL_GROUPS: Record<string, ToolGroup> = {
  tareas: {
    label: "tareas (listar, crear, completar, posponer, cambiar fecha o prioridad)",
    tools: ["list_tasks", "create_task", "postpone_task", "set_task_status", "set_props"],
    when: /\b(tareas?|pendientes?|recuerdame|recordar|urgente|hech[oa]s?|termin\w*|complet\w*|pospon\w*|aplaz\w*|pasa (lo|la|el)|comprar|compra|llamar|pagar|enviar|hacer|he comprado|ya he|marca\w*|prioridad|vence|plazo)\b/,
  },
  agenda: {
    label: "agenda (eventos, citas, reuniones y bloques de tiempo)",
    tools: ["list_events", "plan_day", "create_event", "update_event", "complete_event", "delete_event", "create_meeting"],
    when: new RegExp(`\\b(planific\\w*|mi (?:dia|plan)|citas?|agenda|reunion\\w*|eventos?|calendario|manana|hoy|semana|${DAYS}|a las \\d|de \\d+ a \\d+|del? \\d+ al? \\d+|todo el dia|cumpleanos|vacaciones|aniversario|festiv\\w*|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre|cancel\\w*|mueve|reserv\\w*|bloque|cuando|cena|comida|quedada|horario)\\b`),
  },
  bases: {
    label: "bases de datos (filas, columnas, vistas, hábitos y progreso)",
    tools: ["list_databases", "query_database", "create_database", "create_rows", "create_row", "edit_database", "log_habit", "log_progress", "set_props"],
    when: /\b(bases?|tablas?|libros?|leyendo|leido|leer|lectura|habitos?|ejercicio|medit\w*|columnas?|filas?|vistas?|biblia|capitulos?|gastos?|ordena la vista|estado|deporte|correr|nadar|gimnasio|practicad\w*|he hecho|he ido)\b/,
  },
  notas: {
    label: "notas (crear, editar, añadir, mover, renombrar, borrar con aprobación)",
    tools: ["list_notes", "list_templates", "create_note", "append_to_note", "edit_note", "replace_in_note", "update_notes", "move_note", "move_notes", "delete_notes", "propose", "related_notes"],
    when: /\b(notas?|ideas?|apunta\w*|anota\w*|anade\w*|escribe|resume\w*|resumen|renombr\w*|mueve|mover|carpeta|borra\w*|elimin\w*|receta|lista|guarda\w*|enlaza\w*|reescrib\w*|corrige|cambia|plantillas?)\b/,
  },
  proyectos: {
    label: "proyectos (estado, decisiones, hitos y sus tareas)",
    tools: ["get_project", "create_project", "add_decision", "add_checkpoint", "stale_projects", "list_tasks", "create_task"],
    when: /\b(proyectos?|decisi\w*|decidi\w*|objetivos?|hitos?|se quedo|avance|empaquetad\w*|mudanza)\b/,
  },
  conversaciones: {
    label: "conversaciones anteriores (buscar en chats pasados)",
    tools: ["search_conversations"],
    when: /\b(?:que (?:hablamos|dijimos|comentamos|decidimos|quedamos|acordamos|te dije|dijiste|me dijiste|me contaste|contaste)|lo que (?:hablamos|dijimos|comentamos|decidimos|quedamos|acordamos|te dije|me dijiste|contaste)|(?:en )?(?:otra|otro|una|un) (?:conversacion|chat)|(?:conversaciones?|chats?) (?:anteriores|pasadas?|viejas?)|(?:la )?(?:semana|mes|vez) pasad[ao] (?:me |te )?(?:dijiste|dije|hablamos|comentamos|contaste|conte)|me dijiste que|contaste que)\b/,
  },
  memoria: {
    label: "memoria sobre el usuario (recordar, corregir, olvidar)",
    tools: ["recall", "remember", "forget"],
    when: /\b(soy|vivo|me llamo|mi (cumpleanos|pareja|mujer|marido|novi[oa]|hij[oa]s?|trabajo|perro|gato)|prefiero|me gusta|no me gusta|odio|alergic\w*|celiac\w*|intoleran\w*|olvida\w*|acuerdate|recuerda que|que sabes de mi|ya no|sobre mi|trabajo en|tengo \d+ anos)\b/,
  },
  rutinas: {
    label: "rutinas programadas",
    tools: ["list_routines", "create_routine", "update_routine", "delete_routine"],
    when: new RegExp(`\\b(cada (manana|dia|noche|tarde|semana|mes|hora|${DAYS})|todos los|todas las|rutinas?|a diario|diariamente|semanalmente|programa\\w*)\\b`),
  },
  bandeja: {
    label: "bandeja de capturas sin organizar",
    tools: ["inbox", "convert_capture", "list_notes"],
    when: /\b(bandeja|capturas?|sin organizar|clasifica\w*|ordena\w*|organiza\w*)\b/,
  },
  mantenimiento: {
    label: "revisión del espacio (enlaces rotos, duplicados, actividad, proyectos parados)",
    tools: ["find_broken_links", "find_duplicates", "recent_activity", "stale_projects", "neighbors", "related_notes"],
    when: /\b(revisa\w*|enlaces?|rotos?|duplicad\w*|limpi\w*|actividad|que (he|hice) hecho|relacionad\w*|parad[oa]s?)\b/,
  },
  internet: {
    label: "internet (buscar y leer páginas)",
    tools: ["web_search", "read_web_page"],
    when: /(\b(internet|web|online|noticias?|busca en|buscame en|precio actual|que tiempo hace)\b|https?:\/\/)/,
  },
};

/** Lo que se guarda desde una captura rápida: cualquier cosa que el usuario dicte. */
const CAPTURE_GROUPS = ["tareas", "agenda", "bases", "notas", "proyectos", "memoria"];

export interface ToolChoice {
  message: string;
  /** Mensajes anteriores del usuario en el hilo (los más recientes al final). */
  history?: string[];
  /** Captura rápida: abre todos los grupos de guardar. */
  capture?: boolean;
  attachments?: boolean;
  /** Grupos que el modelo pidió con more_tools. */
  extra?: string[];
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Grupos que activa el encargo. */
export function groupsFor(c: ToolChoice): string[] {
  const text = fold([c.message, ...(c.history ?? []).slice(-2)].join("\n"));
  const out = new Set<string>(c.capture ? CAPTURE_GROUPS : []);
  for (const [id, g] of Object.entries(TOOL_GROUPS)) if (g.when.test(text)) out.add(id);
  for (const id of c.extra ?? []) if (Object.hasOwn(TOOL_GROUPS, id)) out.add(id);
  return [...out];
}

/** Nombres de las herramientas que se ofrecen, entre las disponibles en la sesión (`available`), en su orden. */
export function toolsFor(available: string[], c: ToolChoice): string[] {
  const want = new Set([...CORE_TOOLS, ...(c.attachments ? ["read_attachment"] : []), ...groupsFor(c).flatMap((g) => TOOL_GROUPS[g].tools)]);
  return available.filter((n) => want.has(n));
}

/** La herramienta para pedir más grupos (esquema «chat completions»). */
export function moreToolsSpec(active: string[]) {
  const rest = Object.entries(TOOL_GROUPS).filter(([id]) => !active.includes(id));
  return {
    type: "function",
    function: {
      name: MORE_TOOLS,
      description: `Si para este encargo te falta una herramienta de Kioku, pide su grupo y la tendrás en la siguiente vuelta. Grupos: ${rest.map(([id, g]) => `${id}: ${g.label}`).join("; ")}.`,
      parameters: { type: "object", properties: { groups: { type: "array", items: { type: "string", enum: rest.map(([id]) => id) } } }, required: ["groups"] },
    },
  };
}
