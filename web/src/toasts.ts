// Turno de los avisos: lo que cuenta Kio de una captura (`keep`) no tapa lo que hay en pantalla ni se pierde si otro aviso lo tapa.
export interface ToastTurn<T> { current: T | null; pending: T[] }

export function pushToast<T extends { keep?: boolean }>(s: ToastTurn<T>, t: T): ToastTurn<T> {
  if (!s.current) return { current: t, pending: s.pending };
  if (t.keep) return { current: s.current, pending: [...s.pending, t] };
  return { current: t, pending: s.current.keep ? [s.current, ...s.pending] : s.pending };
}

export function nextToast<T>(s: ToastTurn<T>): ToastTurn<T> {
  return { current: s.pending[0] ?? null, pending: s.pending.slice(1) };
}
