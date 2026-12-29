import { useEffect, useState } from "react";
import type { ApplicationClient, Review, TaskView } from "../bridge/index.js";
import { randomId } from "./browser-platform.js";
import { Button as AppButton } from "./carbon/button.js";
import { Select as CarbonSelect } from "./carbon/fields.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { type ReviewScope, reviewRequest } from "./review-actions.js";
import { ReviewPanel } from "./review-panel.js";
import { reviewSession } from "./review-session.js";
import { shownReviewSnapshots } from "./review-snapshots.js";

type Snapshots = ReturnType<typeof shownReviewSnapshots>;

export function SnapshotPicker({
  snapshots,
  value,
  select,
}: {
  snapshots: Snapshots;
  value: string;
  select: (id: string) => void;
}) {
  if (!snapshots.length) return <p role="status">No changes yet.</p>;
  return (
    <div>
      <CarbonSelect
        labelText="Snapshot"
        value={value}
        onChange={(event) => select(event.target.value)}
      >
        {snapshots.map(({ id, label }) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </CarbonSelect>
    </div>
  );
}

/** Changes is read-only history. Only interrupted legacy writes expose recovery. */
export function ReviewFlow(props: {
  api: ApplicationClient;
  scope: ReviewScope;
  active: boolean;
  hint: number;
}) {
  return <SavedChanges key={JSON.stringify(props.scope)} {...props} />;
}
function SavedChanges({ api, scope, active, hint }: Parameters<typeof ReviewFlow>[0]) {
  const [loaded, setLoaded] = useState<{ review: Review; task: TaskView; snapshots: Snapshots }>();
  const [revisionId, select] = useState("");
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [busy, setBusy] = useState(false);
  const owner = JSON.stringify(scope);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The canonical owner and pushed hint scope this evidence read.
  useEffect(() => {
    if (!active) return;
    let current = true;
    const requestId = randomId();
    void (async () => {
      const review = await reviewRequest(api, scope, { type: "read", requestId });
      const task = await reviewRequest(api, scope, { type: "task", action: { type: "status" } });
      if (current && review.type === "review" && task.type === "task") {
        const snapshots = shownReviewSnapshots(
          review.review.revisions.map(({ id, files, errors }) => ({
            id,
            fileCount: files.length,
            incomplete: errors.length > 0,
          })),
        );
        setLoaded({ review: review.review, task: task.task, snapshots });
        select((value) =>
          snapshots.some(({ id }) => id === value) ? value : (snapshots.at(-1)?.id ?? ""),
        );
        setError("");
      }
    })().catch((cause: unknown) => {
      if (current) setError(errorMessage(cause));
    });
    return () => {
      current = false;
      void reviewRequest(api, scope, { type: "cancel", requestId }).catch(() => {});
    };
  }, [api, owner, active, hint, attempt]);
  return (
    <section className="relay-review" aria-label="Saved changes">
      {error && (
        <ErrorNotice
          message={error}
          action={{ label: "Retry", onClick: () => retry((value) => value + 1) }}
        />
      )}
      {!loaded && !error && <p role="status">Loading changes…</p>}
      {loaded && (
        <>
          <SnapshotPicker snapshots={loaded.snapshots} value={revisionId} select={select} />
          {loaded.task.operation &&
            ["applying", "undoing", "recovery"].includes(loaded.task.operation.status) && (
              <div role="alert">
                A file operation was interrupted.
                <AppButton
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    const operationId = loaded.task.operation?.id;
                    if (!operationId) return;
                    setBusy(true);
                    void reviewSession(api, scope)
                      .run(() =>
                        reviewRequest(api, scope, {
                          type: "task",
                          action: { type: "recover", operationId },
                        }),
                      )
                      .then(
                        () => retry((value) => value + 1),
                        (cause: unknown) => setError(errorMessage(cause)),
                      )
                      .finally(() => setBusy(false));
                  }}
                >
                  Recover
                </AppButton>
              </div>
            )}
          {revisionId && (
            <ReviewPanel
              api={api}
              review={loaded.review}
              revisionId={revisionId}
              project={scope.kind === "relay" ? scope.conversationId : scope.project}
              {...(scope.kind === "relay" ? { relay: scope } : {})}
            />
          )}
        </>
      )}
    </section>
  );
}
