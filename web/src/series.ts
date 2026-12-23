// Lo que la web cuenta de una serie de tareas (D-25): lo decide el servidor, aquí solo se dice.
import type { RepeatOutcome } from "../../src/core/task-series.ts";

export const repeatOf = (response: unknown): RepeatOutcome | undefined => (response as { repeat?: RepeatOutcome } | null | undefined)?.repeat;

export const undoneText = (response: unknown): string => ["Deshecho.", ...((response as { warnings?: string[] } | null | undefined)?.warnings ?? [])].join(" ");
