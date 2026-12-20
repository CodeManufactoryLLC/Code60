import { type ReactNode, useEffect, useState } from "react";
import type { FactoryReviewStream, ProjectTaskStatus } from "../../../bridge/index.js";
import { ErrorNotice, errorMessage, Modal } from "../../kit.js";
import type { FactoryApi } from "./factory-api.js";
import type { LineRow } from "./factory-line.js";

/**
 * The stages whose specs have a stream to watch: a build, its review, repairs, merge and the checks
 * after it are all recorded on the workflow that built the spec, and a spec run by hand has its own
 * workflow. Draft, Ready and Queued run nothing.
 */
const STREAM_STAGES: ReadonlySet<ProjectTaskStatus> = new Set([
  "factory-building",
  "factory-review",
  "factory-deploying",
  "factory-attention",
  "running",
  "done",
]);

/** Whether a spec on the line has a stream that Watch can open. */
export const hasStream = (stage: ProjectTaskStatus, row: LineRow): boolean =>
  STREAM_STAGES.has(stage) && (stage !== "running" || row.run !== undefined);

/** The full view of one workflow, as the Specs page's Building tab shows it. */
export type FactoryWorkflowView = (
  workflowId: string,
  active: boolean,
  presentation?: "spec",
) => ReactNode;

type Found =
  | { state: "loading" }
  | { state: "none" }
  | { state: "failed"; error: string }
  | { state: "ready"; workflowId: string };

/**
 * The workflow that records a spec's stream: the one the line already read for it, or else the one
 * its project's Factory last built it with.
 */
export async function streamWorkflow(
  api: Pick<FactoryApi, "get">,
  databaseEpoch: number,
  row: LineRow,
): Promise<string | undefined> {
  if (row.run) return row.run.id;
  const factory = await api.get({ databaseEpoch, projectId: row.projectId });
  return factory.items.find((item) => item.taskId === row.task.id)?.workflowId;
}

/**
 * Stages from which a spec can be in a running review while its dialog is open: a build goes on
 * to review, and a base update sends a spec in Deploying back to it. The backend answers with the
 * reviewer's text only while the spec's review runs.
 */
const REVIEW_STAGES: ReadonlySet<ProjectTaskStatus> = new Set([
  "factory-building",
  "factory-review",
  "factory-deploying",
]);

/** How often an open dialog reads the reviewer's text. */
export const REVIEW_STREAM_REFRESH_MS = 1_500;

/** The reviewer's text so far while the spec's review runs; null when none runs. */
function useReviewStream(
  api: Pick<FactoryApi, "reviewStream">,
  databaseEpoch: number,
  row: LineRow,
): FactoryReviewStream {
  const [stream, setStream] = useState<FactoryReviewStream>(null);
  const watching = REVIEW_STAGES.has(row.task.status);
  const { projectId } = row;
  const taskId = row.task.id;
  useEffect(() => {
    setStream(null);
    if (!watching) return;
    let live = true;
    const read = async () => {
      try {
        const next = await api.reviewStream({ databaseEpoch, projectId, taskId });
        if (live) setStream(next);
      } catch {
        // The next read tries again.
      }
    };
    void read();
    const timer = setInterval(() => void read(), REVIEW_STREAM_REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api, databaseEpoch, projectId, taskId, watching]);
  return stream;
}

/**
 * What the reviewer has written so far. It is untrusted model output, so it is shown as plain
 * text only, never as markdown or links, and the dialog stays the only scrolling surface.
 */
export function ReviewStreamText({ stream }: { stream: NonNullable<FactoryReviewStream> }) {
  return (
    <section className="factory-review-stream" aria-label="Reviewer's output">
      <p className="factory-review-stream-label">
        The reviewer is reading the change.
        {stream.truncated ? " Only its latest text is shown." : ""}
      </p>
      <pre className="factory-review-stream-text">{stream.text}</pre>
    </section>
  );
}

/**
 * A spec's stream in a dialog: the reviewer's text while its review runs, above the live view of
 * the workflow that built it, with its tasks, activity and every step the Factory took after the
 * build (review, repairs, merge, checks).
 */
export function FactoryStream({
  api,
  databaseEpoch,
  row,
  workflow,
  onClose,
}: {
  api: Pick<FactoryApi, "get" | "reviewStream">;
  databaseEpoch: number;
  row: LineRow;
  workflow: FactoryWorkflowView;
  onClose(): void;
}) {
  const [found, setFound] = useState<Found>({ state: "loading" });
  const review = useReviewStream(api, databaseEpoch, row);
  // The line rebuilds its rows on every read; the workflow is looked up again only for another spec.
  const key = `${row.projectId}:${row.task.id}:${row.run?.id ?? ""}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: key names the row's identity.
  useEffect(() => {
    let live = true;
    setFound({ state: "loading" });
    streamWorkflow(api, databaseEpoch, row).then(
      (workflowId) =>
        live && setFound(workflowId ? { state: "ready", workflowId } : { state: "none" }),
      (cause: unknown) =>
        live &&
        setFound({
          state: "failed",
          error: `Could not read the spec's workflow. ${errorMessage(cause, "Try again.")}`,
        }),
    );
    return () => {
      live = false;
    };
  }, [api, databaseEpoch, key]);
  return (
    <Modal
      title={`${row.project}: ${row.title}`}
      busy={false}
      passive
      size="lg"
      className="factory-stream-modal"
      closeLabel="Close"
      onClose={onClose}
    >
      {review && <ReviewStreamText stream={review} />}
      {found.state === "loading" && <p className="empty">Reading the spec's workflow…</p>}
      {found.state === "failed" && <ErrorNotice message={found.error} />}
      {found.state === "none" && <p className="empty">No workflow has run for this spec yet.</p>}
      {found.state === "ready" && workflow(found.workflowId, true)}
    </Modal>
  );
}
