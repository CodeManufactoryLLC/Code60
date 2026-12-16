import { PROJECT_TASK_STATUSES, type ProjectTaskStatus } from "../../../bridge/index.js";

/** Where the Factory line remembers which stages' stacks are open, in this browser. */
export const LINE_OPEN_KEY = "code60.factoryLineOpen";

/** The stages whose stacks are open. */
export type LineOpen = ReadonlySet<ProjectTaskStatus>;

/** The stored open stages; text that is missing, unreadable or names no stage reads as none. */
export function parseLineOpen(stored: string | null | undefined): LineOpen {
  if (!stored) return new Set();
  try {
    const value: unknown = JSON.parse(stored);
    if (!Array.isArray(value)) return new Set();
    const stages: readonly string[] = PROJECT_TASK_STATUSES;
    return new Set(
      value.filter((entry): entry is ProjectTaskStatus => stages.includes(String(entry))),
    );
  } catch {
    return new Set();
  }
}

/** The open stages with one stage opened if it was closed, and closed if it was open. */
export function toggleLineOpen(open: LineOpen, stage: ProjectTaskStatus): LineOpen {
  const next = new Set(open);
  if (!next.delete(stage)) next.add(stage);
  return next;
}

/** The open stages this browser remembers; none where it keeps no storage. */
export function loadLineOpen(): LineOpen {
  try {
    return parseLineOpen(globalThis.localStorage?.getItem(LINE_OPEN_KEY));
  } catch {
    return new Set();
  }
}

/** Remembers the open stages; a browser that refuses storage keeps them for this visit only. */
export function saveLineOpen(open: LineOpen): void {
  try {
    globalThis.localStorage?.setItem(LINE_OPEN_KEY, JSON.stringify([...open].sort()));
  } catch {
    // Nothing to do: the stages stay open until the page is closed.
  }
}
