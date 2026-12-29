import { DEFAULT_PERMISSIONS, isPermissions, type KioPermissions } from "../assistant/permissions.ts";
import { createHmac, timingSafeEqual } from "node:crypto";
import { credentialDigest } from "./devices.ts";
import type { EngineInfo } from "../assistant/engine.ts";
import type { Vault } from "../core/vault.ts";

/** Solo se autoriza el proveedor, modelo y origen que se enseñaron al usuario. */
export function captureModelID(engine: EngineInfo | null): string | null {
  if (!engine?.model || !engine.origin || engine.local) return null;
  return credentialDigest(JSON.stringify([engine.engine, engine.provider, engine.model, engine.origin]));
}

/** Identificador estable incluso si se pierde el acuse o reinicia el Mac antes de escribir el registro de operaciones. */
export function mobileCaptureID(owner: string, operation: string): string {
  return "0" + credentialDigest(`mobile-capture:${owner}:${operation}`).slice(0, 25).toUpperCase();
}

export function signMobileCapture(key: string, owner: string, noteID: string): string {
  const signature = createHmac("sha256", key).update(`mobile-capture:${owner}:${noteID}`).digest("hex");
  return `${owner}.${signature}`;
}

export function mobileCaptureOwner(key: string, noteID: unknown, marker: unknown): string | null {
  if (typeof noteID !== "string" || typeof marker !== "string" || !/^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(marker)) return null;
  const owner = marker.slice(0, 64);
  return timingSafeEqual(Buffer.from(marker), Buffer.from(signMobileCapture(key, owner, noteID))) ? owner : null;
}

const consentFile = (owner: string) => `mobile-capture-consent/${owner}.txt`;

export async function savedCaptureConsent(vault: Vault, owner: string): Promise<string | null> {
  const saved = (await vault.readInternal(consentFile(owner)))?.trim();
  return saved && /^[a-f0-9]{64}$/.test(saved) ? saved : null;
}

export async function allowedCaptureModel(vault: Vault, owner: string, engine: EngineInfo | null): Promise<boolean> {
  if (engine?.local && engine.model) return true;
  const id = captureModelID(engine);
  return id !== null && await savedCaptureConsent(vault, owner) === id;
}

export async function setCaptureConsent(vault: Vault, owner: string, model: string | null): Promise<void> {
  await vault.writeInternal(consentFile(owner), model ?? "");
}

const permissionsFile = (owner: string) => `mobile-permissions/${owner}.txt`;

/** Cuánto pregunta Kio en ese móvil antes de cambiar algo. */
export async function mobilePermissions(vault: Vault, owner: string): Promise<KioPermissions> {
  const saved = (await vault.readInternal(permissionsFile(owner)))?.trim();
  return isPermissions(saved) ? saved : DEFAULT_PERMISSIONS;
}

export async function setMobilePermissions(vault: Vault, owner: string, permissions: KioPermissions): Promise<void> {
  await vault.writeInternal(permissionsFile(owner), permissions);
}
