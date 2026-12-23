import { useMemo } from "react";
import type { ReviewSummary } from "../bridge/index.js";
import { Button } from "./carbon/button.js";
import {
  type ChangedFilesStore,
  type ChangeTotals,
  changesTagLabel,
  changeTotals,
  fileCount,
  useChangedFileRows,
} from "./changed-files.js";
import type { FileTabAction } from "./file-tabs.js";

/** Selecting the tag selects (or adds) the Changes tab and opens the right sidebar. */
export function openChanges(
  fileAction: (action: FileTabAction) => void,
  setPanelOpen: (open: boolean) => void,
): void {
  fileAction({ type: "changes" });
  setPanelOpen(true);
}

/** Presentation only: the conversation's file and line totals; nothing when no file changed. */
export function ChangesTagButton({ totals, onOpen }: { totals: ChangeTotals; onOpen(): void }) {
  if (!totals.files) return null;
  return (
    <div className="chat-changes-tag">
      <Button
        variant="quiet"
        type="button"
        className="small chat-changes-tag-button"
        aria-label={changesTagLabel(totals)}
        onClick={onOpen}
      >
        <span className="chat-changes-tag-files">{fileCount(totals.files)}</span>
        {totals.counted && (
          <>
            <span className="chat-changes-tag-added">+{totals.additions}</span>
            <span className="chat-changes-tag-removed">−{totals.deletions}</span>
            {totals.uncountedFiles > 0 && (
              <span className="chat-changes-tag-uncounted">
                {fileCount(totals.uncountedFiles)} not counted
              </span>
            )}
          </>
        )}
      </Button>
    </div>
  );
}

/**
 * The whole conversation's changes, above the composer. It reads the same store and rows as the
 * Changes tab, so the two always agree; selecting it opens that tab.
 */
export function ChangesTag({
  store,
  reviews,
  project,
  active,
  onOpen,
}: {
  store: ChangedFilesStore;
  reviews: readonly ReviewSummary[];
  project: string;
  active: boolean;
  onOpen(): void;
}) {
  const { rows } = useChangedFileRows(store, reviews, project, active);
  const totals = useMemo(() => changeTotals(rows), [rows]);
  return <ChangesTagButton totals={totals} onOpen={onOpen} />;
}
