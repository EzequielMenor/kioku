// Diferencia legible por líneas para el historial (D-31). Sin dependencias; se carga en el fragmento diferido del historial.
export type DiffKind = "same" | "add" | "del";

export interface DiffLine {
  kind: DiffKind;
  text: string;
}

const MAX_CELLS = 1_000_000;

/** Líneas de `before` (actual) → `after` (versión elegida). Un añadido es texto que pondría la restauración. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB--; }

  const out: DiffLine[] = [];
  for (let i = 0; i < start; i++) out.push({ kind: "same", text: a[i]! });
  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);
  if (midA.length && midB.length && midA.length * midB.length <= MAX_CELLS) {
    const n = midA.length, m = midB.length;
    const w = m + 1;
    const dp = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * w + j] = midA[i] === midB[j] ? dp[(i + 1) * w + j + 1]! + 1 : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
      }
    }
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) { out.push({ kind: "same", text: midA[i]! }); i++; j++; }
      else if (dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!) { out.push({ kind: "del", text: midA[i]! }); i++; }
      else { out.push({ kind: "add", text: midB[j]! }); j++; }
    }
    while (i < n) out.push({ kind: "del", text: midA[i++]! });
    while (j < m) out.push({ kind: "add", text: midB[j++]! });
  } else {
    for (const line of midA) out.push({ kind: "del", text: line });
    for (const line of midB) out.push({ kind: "add", text: line });
  }
  for (let i = endA + 1; i < a.length; i++) out.push({ kind: "same", text: a[i]! });
  return out;
}
