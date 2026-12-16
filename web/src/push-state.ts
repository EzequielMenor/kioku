export type PushState = "unsupported" | "denied" | "off" | "on";

export function urlBase64ToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export function pushState(supported: boolean, permission: NotificationPermission, subscribed: boolean): PushState {
  if (!supported) return "unsupported";
  if (permission === "denied") return "denied";
  return subscribed ? "on" : "off";
}

/** Solo un iPhone o iPad (incluido iPadOS, que se presenta como Mac táctil) tiene Ajustes de iOS. */
export function pushDeniedLabel(userAgent: string, platform = "", maxTouchPoints = 0): string {
  const ios = /iPad|iPhone|iPod/.test(userAgent) || (platform === "MacIntel" && maxTouchPoints > 1);
  return ios ? "Bloqueados en Ajustes de iOS" : "Bloqueados en los ajustes del navegador";
}
