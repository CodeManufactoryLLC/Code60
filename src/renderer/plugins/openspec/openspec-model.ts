import type { OpenSpecOverview, OpenSpecTaskList } from "../../../bridge/index.js";

export type OpenSpecView = "changes" | "specs" | "archive";
export const OPENSPEC_VIEWS: readonly OpenSpecView[] = ["changes", "specs", "archive"];
export const OPENSPEC_VIEW_LABELS = {
  changes: "Changes",
  specs: "Specs",
  archive: "Archive",
} as const satisfies Record<OpenSpecView, string>;

/** One row of the list beside the details pane. */
export interface OpenSpecItem {
  name: string;
  /** Second line: task progress, requirement count or archive date. */
  detail: string;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Task progress as people read it; "No tasks" when the change has none. */
export function taskProgress({ done, total }: { done: number; total: number }): string {
  return total === 0 ? "No tasks" : `${done} of ${total} tasks done`;
}

export function openSpecItems(overview: OpenSpecOverview, view: OpenSpecView): OpenSpecItem[] {
  if (view === "changes")
    return overview.changes.map((change) => ({ name: change.name, detail: taskProgress(change) }));
  if (view === "specs")
    return overview.specs.map((spec) => ({
      name: spec.name,
      detail: plural(spec.requirements, "requirement"),
    }));
  return overview.archived.map((change) => ({
    name: change.name,
    detail: /^\d{4}-\d{2}-\d{2}/.exec(change.name)?.[0] ?? "Archived",
  }));
}

/** The chosen item while it is listed, otherwise the first. */
export function selectedItem(
  items: readonly OpenSpecItem[],
  chosen: string | undefined,
): OpenSpecItem | undefined {
  return items.find((item) => item.name === chosen) ?? items[0];
}

/** Tasks grouped under their `##` headings, in file order. */
export function taskSections(
  list: OpenSpecTaskList,
): { section: string | null; tasks: OpenSpecTaskList["tasks"] }[] {
  const sections: { section: string | null; tasks: OpenSpecTaskList["tasks"] }[] = [];
  for (const task of list.tasks) {
    const last = sections.at(-1);
    if (last && last.section === task.section) last.tasks.push(task);
    else sections.push({ section: task.section, tasks: [task] });
  }
  return sections;
}

export const DELTA_LABELS = {
  added: { text: "Added", type: "green" },
  modified: { text: "Modified", type: "blue" },
  removed: { text: "Removed", type: "red" },
  renamed: { text: "Renamed", type: "purple" },
} as const;

/** Stable React keys from names, numbering repeats ("Sign in", "Sign in#1") instead of positions. */
export function keyed<T>(
  items: readonly T[],
  name: (item: T) => string,
): { key: string; item: T }[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const base = name(item);
    const repeat = seen.get(base) ?? 0;
    seen.set(base, repeat + 1);
    return { key: repeat ? `${base}#${repeat}` : base, item };
  });
}
