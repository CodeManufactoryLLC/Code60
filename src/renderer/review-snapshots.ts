import type { ReviewSummary } from "../bridge/index.js";

type Summary = Pick<ReviewSummary["revisions"][number], "id" | "fileCount" | "incomplete">;

/** An empty capture is meaningful only when it clears files or errors. A legacy
 * summary without a count is unknown, so keep that revision reachable. */
export function shownReviewSnapshots(revisions: readonly Summary[]) {
  const shown: { id: string; label: string }[] = [];
  let hadChanges = false;
  for (const { id, fileCount, incomplete } of revisions) {
    const empty = fileCount === 0 && !incomplete;
    if (!empty || hadChanges) {
      const number = shown.length + 1;
      shown.push({ id, label: `Snapshot ${number}${empty ? " · Changes reverted" : ""}` });
    }
    hadChanges = !empty;
  }
  const latest = shown.at(-1);
  if (latest) latest.label += " · Latest";
  return shown;
}
