import type { RunEvent } from "../core/index.js";

/** A run's recorded events, followed by the live ones its event log does not hold yet. */
export function mergeRunEvents(
  recorded: readonly RunEvent[],
  live: Iterable<RunEvent>,
): RunEvent[] {
  const merged = [...recorded];
  const counts = new Map<string, number>();
  for (const event of recorded) {
    const key = JSON.stringify(event);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const event of live) {
    const key = JSON.stringify(event);
    const count = counts.get(key) ?? 0;
    if (count > 0) counts.set(key, count - 1);
    else merged.push(event);
  }
  return merged;
}
