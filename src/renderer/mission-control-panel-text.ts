import type { MissionControlEventRecord, MissionControlSnapshot } from "../bridge/index.js";

/** Text for the Monaco panels. Both show only what Mission Control already displays. */

export function snapshotJson(snapshot: MissionControlSnapshot | null): string {
  return snapshot ? `${JSON.stringify(snapshot, null, 2)}\n` : "";
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** Local wall-clock time with milliseconds, so lines sort and search by time. */
export function logTimestamp(atMs: number): string {
  const at = new Date(atMs);
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}.${pad(at.getMilliseconds(), 3)}`;
}

/** One line per event, oldest first, like a log file that grows at the bottom. */
export function eventLogText(events: readonly MissionControlEventRecord[]): string {
  return [...events]
    .sort((a, b) => a.atMs - b.atMs || a.id - b.id)
    .map((event) => {
      const source = [event.agent, event.surface].filter(Boolean).join("/") || "-";
      const status = event.status ? ` [${event.status}]` : "";
      return `${logTimestamp(event.atMs)}  ${event.kind.padEnd(13)} ${source}${status}  ${event.summary}`.trimEnd();
    })
    .join("\n");
}
