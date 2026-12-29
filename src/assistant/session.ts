// Sesiones del asistente: una por consulta. El token solo vale mientras la sesión está abierta.
import type { KioPermissions } from "./permissions.ts";
import { randomBytes } from "node:crypto";

/** Quién consulta: el escritorio (clave completa) o el móvil (con su privacidad atada a cada llamada de la sesión). */
export type AssistantRole = "full" | "mobile";

/** El identificador de una sesión del móvil lo fija el servidor: así Deshacer y las propuestas saben de qué rol salieron. */
export const MOBILE_SESSION_PREFIX = "mobile-";
export const MOBILE_PROPOSAL_PREFIX = "mobile:";
export const isMobileSessionId = (id: string): boolean => id.startsWith(MOBILE_SESSION_PREFIX);

/** Marca de origen de las propuestas hechas desde una sesión del móvil (clave de la propuesta; el modelo no la elige). */
export const proposalOrigin = (s: AssistantSession): { key?: string } => (s.role === "mobile" ? { key: `${MOBILE_PROPOSAL_PREFIX}${s.id}` } : {});

export type SessionOrigin = "user" | "computer" | "routine" | "organize" | "initiative";

export interface AssistantSession {
  id: string;
  token: string;
  role: AssistantRole;
  /** Huella de la credencial del móvil que encargó la consulta: solo ese dispositivo puede deshacerla entera. */
  owner?: string;
  /** Huella de las exclusiones con que se abrió una consulta del móvil: si cambian, el motor debe empezar de cero (memoria y conversación). */
  scope: string;
  /** Notas modificadas en esta consulta (es el «trabajo» que se puede deshacer entero). */
  touched: Set<string>;
  /**
   * Quién encargó la consulta: el usuario en el ordenador principal, otro ordenador emparejado (`computer`) o algo
   * automático (`routine`: una rutina; `organize`: el ordenado de capturas). Solo `user` puede crear o cambiar rutinas.
   */
  origin: SessionOrigin;
  /** Notas leídas en esta consulta (se muestran al usuario). */
  reads: Set<string>;
  /** Direcciones web que esta consulta puede abrir: las que se han visto tal cual, nunca una que componga el modelo. */
  urls: Set<string>;
  /** Adjuntos de su conversación: los únicos que puede releer. */
  attachments: Set<string>;
  /** Puede usar internet (si el usuario lo tiene activado). El ordenado automático de capturas no lo necesita y no lo tiene. */
  internet: boolean;
  /** Ya ha leído algo de internet en esta consulta: desde ahí no puede crear ni cambiar rutinas. */
  web: boolean;
  /** Peticiones a internet hechas en esta consulta. */
  webCalls: number;
  /** Mensaje real del usuario en esta consulta: lo fija el servidor para comprobar que una preferencia compartida se pide de verdad. */
  request?: string;
  /** La consulta traía adjuntos: sus textos son datos y no pueden ordenar cambios en preferencias compartidas. */
  hasAttachments?: boolean;
  /** Conversación a la que pertenece esta consulta (para enlazar borradores y confirmaciones). */
  conversation?: string;
  /** `direct`: las escrituras pequeñas se aplican con Deshacer; `confirm`: se preparan como borrador sin escribir; `readonly`: no se permite ninguna escritura ni propuesta. */
  writeMode?: "direct" | "confirm" | "readonly";
  /** Permisos elegidos por el usuario para esta consulta. Sin ellos (capturas, rutinas), borrar siempre queda en Propuestas. */
  permissions?: KioPermissions;
  /** El mensaje es una orden concreta: con «Preguntar», sus recuerdos y rutinas se guardan igual (no caben en un borrador). */
  concreteOrder?: boolean;
  /** Borrador que esta respuesta deja obsoleto en cuanto Kio cambie algo. */
  replacesDraft?: string;
  /** Ha leído un adjunto: desde ahí, los cambios esperan aprobación. */
  attachmentRead?: boolean;
  /** Preparando un plan: únicos vencimientos de tarea que se admiten (los dichos por el usuario). */
  planDeadlines?: string[];
  /** Borrador pendiente de confirmación que acumula las escrituras de esta consulta. */
  stagedProposalId?: string;
  stagedSummaries?: string[];
  /** Llamadas que ya están en ese borrador: si el modelo repite una, no se acumula dos veces. */
  stagedCalls?: { proposalId: string; results: Map<string, unknown> };
  /** Captura rápida: se mantiene directa como hasta ahora, aunque el modelo prepare varias cosas. */
  capture?: boolean;
  /** Entrevista «Que Kio te conozca»: solo existe la herramienta note_answer y no se toca nada más. */
  interview?: boolean;
  openedAt: number;
}

export class SessionRegistry {
  private byId = new Map<string, AssistantSession>();

  open(role: AssistantRole = "full", scope = "", origin: SessionOrigin = "user"): AssistantSession {
    const s: AssistantSession = {
      id: (role === "mobile" ? MOBILE_SESSION_PREFIX : "") + randomBytes(8).toString("hex"), token: randomBytes(32).toString("hex"), role, scope, origin,
      touched: new Set(), reads: new Set(), urls: new Set(), attachments: new Set(), internet: true, web: false, webCalls: 0, openedAt: Date.now(),
    };
    this.byId.set(s.id, s);
    return s;
  }

  /** La sesión abierta con ese identificador (su consulta sigue en marcha). */
  get(id: string): AssistantSession | undefined {
    return this.byId.get(id);
  }

  byToken(token: string | undefined): AssistantSession | null {
    if (!token) return null;
    for (const s of this.byId.values()) if (s.token === token) return s;
    return null;
  }

  close(id: string): void {
    this.byId.delete(id);
  }
}
