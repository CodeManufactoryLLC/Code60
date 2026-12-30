import { useEffect, useState } from "react";
import {
  type ApplicationClient,
  presentRevisions,
  type Review,
  revisionLabel,
  type ShownRevision,
  type TaskView,
} from "../bridge/index.js";
import { randomId } from "./browser-platform.js";
import { Button as AppButton } from "./carbon/button.js";
import { Select as CarbonSelect } from "./carbon/fields.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { type ReviewScope, reviewRequest } from "./review-actions.js";
import { ReviewPanel } from "./review-panel.js";
import { reviewSession } from "./review-session.js";

/** Keeps a selection that is still shown; a stale or hidden one moves to the newest shown. */
export function snapshotSelection(shown: readonly ShownRevision[], value: string): string {
  return shown.some((revision) => revision.id === value) ? value : (shown.at(-1)?.id ?? "");
}

/** Lists only shown snapshots, numbered as shown; a review with none shows that instead. */
export function SnapshotSelect({
  shown,
  value,
  onSelect,
}: {
  shown: readonly ShownRevision[];
  value: string;
  onSelect(revisionId: string): void;
}) {
  return shown.length ? (
    <div>
      <CarbonSelect
        labelText={<>Snapshot</>}
        value={value}
        onChange={(event) => onSelect(event.target.value)}
      >
        {shown.map((revision) => (
          <option key={revision.id} value={revision.id}>
            {revisionLabel("Snapshot", revision)}
          </option>
        ))}
      </CarbonSelect>
    </div>
  ) : (
    <p className="file-panel-empty">No changes yet.</p>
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
  const [loaded, setLoaded] = useState<{ review: Review; task: TaskView }>();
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
        setLoaded({ review: review.review, task: task.task });
        select((value) => snapshotSelection(presentRevisions(review.review.revisions), value));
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
  const shown = loaded ? presentRevisions(loaded.review.revisions) : [];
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
          <SnapshotSelect shown={shown} value={revisionId} onSelect={select} />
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
          {revisionId && shown.length > 0 && (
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
