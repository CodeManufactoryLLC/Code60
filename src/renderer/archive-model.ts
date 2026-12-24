import { ARCHIVE_KIND_LABELS, type ArchivedItem } from "../bridge/index.js";
import { pathLabel } from "./path-label.js";

/** The project filter's value that shows every project. */
export const ALL_PROJECTS = "";

/** The projects the filter offers: those of the listed items, by name. */
export function projectChoices(items: readonly ArchivedItem[]): { id: string; name: string }[] {
  const seen = new Map<string, string>();
  for (const { project } of items) if (project) seen.set(project.id, pathLabel(project.path));
  return [...seen]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/**
 * The items the page shows (REQ-005, REQ-014): with a project chosen, that project's items and
 * those of no project; with search text, only names that contain it, ignoring letter case.
 */
export function shownItems(
  items: readonly ArchivedItem[],
  project: string,
  query: string,
): ArchivedItem[] {
  const text = query.trim().toLocaleLowerCase();
  return items.filter(
    (item) =>
      (project === ALL_PROJECTS || item.project === null || item.project.id === project) &&
      (!text || item.name.toLocaleLowerCase().includes(text)),
  );
}

export const kindLabel = (item: Pick<ArchivedItem, "kind">) => ARCHIVE_KIND_LABELS[item.kind];

export const projectName = (item: Pick<ArchivedItem, "project">) =>
  item.project ? pathLabel(item.project.path) : "None";

/** An item that comes back only together with its archived campaign (REQ-017). */
export const needsCampaign = (item: ArchivedItem) =>
  item.kind !== "campaign" && item.campaign?.archived === true;

/** The words of the delete confirmation (REQ-010). */
export function deleteText(item: ArchivedItem): string {
  const also =
    item.kind === "campaign"
      ? " Its chats, assistants, workspace folder and its workers' worktrees are deleted too."
      : item.kind === "chat"
        ? " Its transcript and its workers' worktrees are deleted too."
        : "";
  return `${item.name} is deleted for good.${also} This cannot be undone. Nothing on GitHub changes.`;
}

/** The words of the restore-both confirmation (REQ-017). */
export function bothText(item: ArchivedItem): string {
  return `${item.name} belongs to the archived campaign ${item.campaign?.name ?? ""}. Restore both?`;
}

/** The words of the empty list. */
export function emptyText(total: number): string {
  return total === 0 ? "Nothing is archived." : "No archived items match.";
}
