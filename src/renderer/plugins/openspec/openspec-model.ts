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
  /** The folder name, which the backend reads the item by. */
  name: string;
  /** What the row shows: the folder name without an archive date prefix. */
  label: string;
  /** Second line: task progress, requirement count or archive date. */
  detail: string;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const ordinal = (day: number) => {
  const tens = day % 100;
  if (tens >= 11 && tens <= 13) return `${day}th`;
  return `${day}${{ 1: "st", 2: "nd", 3: "rd" }[day % 10] ?? "th"}`;
};

/**
 * A calendar date from an archive folder name, as "November 2nd, 2026" (UX-3.2.3). The date has
 * no time or zone, so it is read as written rather than converted.
 */
export function formatDay(isoDay: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDay);
  const month = MONTHS[Number(match?.[2]) - 1];
  const day = Number(match?.[3]);
  if (!match || !month || day < 1 || day > 31) return null;
  return `${month} ${ordinal(day)}, ${match[1]}`;
}

/** Splits `2026-11-02-add-sign-in` into its change name and the day it was archived. */
function archivedItem(name: string): OpenSpecItem {
  const match = /^(\d{4}-\d{2}-\d{2})-(.+)$/.exec(name);
  const day = match?.[1] && formatDay(match[1]);
  return match?.[2] && day
    ? { name, label: match[2], detail: `Archived ${day}` }
    : { name, label: name, detail: "Archived" };
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Task progress as people read it; "No tasks" when the change has none. */
export function taskProgress({ done, total }: { done: number; total: number }): string {
  return total === 0 ? "No tasks" : `${done} of ${total} tasks done`;
}

export function openSpecItems(overview: OpenSpecOverview, view: OpenSpecView): OpenSpecItem[] {
  if (view === "changes")
    return overview.changes.map((change) => ({
      name: change.name,
      label: change.name,
      detail: taskProgress(change),
    }));
  if (view === "specs")
    return overview.specs.map((spec) => ({
      name: spec.name,
      label: spec.name,
      detail: plural(spec.requirements, "requirement"),
    }));
  return overview.archived.map((change) => archivedItem(change.name));
}

/** A list item and the project whose folder it is in. */
export interface ProjectOpenSpecItem extends OpenSpecItem {
  /** The project's stored ID. */
  projectId: string;
}

/** Changes, specs and archived changes in every listed folder, added up for the view switcher. */
export function openSpecCounts(
  overviews: readonly OpenSpecOverview[],
): Record<OpenSpecView, number> {
  const sum = (count: (overview: OpenSpecOverview) => number) =>
    overviews.reduce((total, overview) => total + count(overview), 0);
  return {
    changes: sum((overview) => overview.changes.length),
    specs: sum((overview) => overview.specs.length),
    archive: sum((overview) => overview.archived.length),
  };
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

/** Spec changes are grouped under these headings, as OpenSpec's own delta files are. */
export const DELTA_HEADINGS = {
  added: "Added requirements",
  modified: "Modified requirements",
  removed: "Removed requirements",
  renamed: "Renamed requirements",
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
