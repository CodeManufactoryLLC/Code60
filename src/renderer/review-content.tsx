import { lazy, Suspense, useEffect, useState } from "react";
import type { ApplicationClient, ProjectRequestIdentity, ReviewContent } from "../bridge/index.js";
import { randomId } from "./browser-platform.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import type { PreviewViewState } from "./monaco-preview.js";

const MonacoPreview = lazy(() => import("./monaco-preview.js"));
export interface ReviewAddress extends ProjectRequestIdentity {
  reviewId: string;
  revisionId: string;
  fileKey: string;
  label: string;
  relay?: { conversationId: string; generation: number; targetId: string };
}
export function useReviewFile(
  api: ApplicationClient,
  project: string,
  address: ReviewAddress | undefined,
) {
  const { reviewId, revisionId, fileKey, projectId, databaseEpoch } = address ?? {};
  const { conversationId, generation, targetId } = address?.relay ?? {};
  const [attempt, retry] = useState(0);
  const key = reviewId
    ? `${project}:${projectId}:${databaseEpoch}:${conversationId}:${generation}:${targetId}:${reviewId}:${revisionId}:${fileKey}:${attempt}`
    : "";
  const [result, setResult] = useState<{
    key: string;
    fileKey: string;
    content?: ReviewContent;
    error?: string;
  }>();
  useEffect(() => {
    if (!reviewId || !revisionId || !fileKey) return;
    let current = true;
    const requestId = randomId();
    const read =
      conversationId && generation !== undefined && targetId
        ? api
            .relayReview({
              type: "file",
              conversationId,
              generation,
              targetId,
              reviewId,
              requestId,
              revisionId,
              fileKey,
            })
            .then((result) => {
              if (result.type !== "file") throw new Error("Unexpected Relay review file response");
              return result.content;
            })
        : api.readReviewFile({
            requestId,
            project,
            projectId,
            databaseEpoch,
            reviewId,
            revisionId,
            fileKey,
          });
    void read.then(
      (content) => {
        if (current) setResult({ key, fileKey, content });
      },
      (cause: unknown) => {
        if (current) setResult({ key, fileKey, error: errorMessage(cause) });
      },
    );
    return () => {
      current = false;
      const cancel =
        conversationId && generation !== undefined && targetId
          ? api.relayReview({
              type: "cancel",
              conversationId,
              generation,
              targetId,
              reviewId,
              requestId,
            })
          : api.cancelDiff({ requestId });
      void cancel.catch(() => {});
    };
  }, [
    api,
    project,
    projectId,
    databaseEpoch,
    conversationId,
    generation,
    targetId,
    reviewId,
    revisionId,
    fileKey,
    key,
  ]);
  const loaded = result?.key === key ? result : undefined;
  return {
    ...(loaded?.content ? { content: loaded.content } : {}),
    ...(loaded?.error !== undefined ? { error: loaded.error } : {}),
    // The last file loaded, still shown while the next one loads so its editor stays mounted.
    ...(!loaded && result?.content
      ? { previous: { fileKey: result.fileKey, content: result.content } }
      : {}),
    retry: () => retry((value) => value + 1),
  };
}
export function ReviewFilePreview({
  api,
  project,
  address,
  viewState,
}: {
  api: ApplicationClient;
  project: string;
  address: ReviewAddress;
  viewState?: { current: PreviewViewState | null } | undefined;
}) {
  const result = useReviewFile(api, project, address);
  if (result.error)
    return (
      <ErrorNotice message={result.error} action={{ label: "Retry", onClick: result.retry }} />
    );
  if (!result.content) return <p role="status">Loading…</p>;
  if (result.content.file.limitation) return <p role="status">{result.content.file.limitation}</p>;
  return (
    <section className="review-file-preview" aria-label="Reviewed file version">
      <p>
        {address.label}: {result.content.file.path}
      </p>
      <Suspense fallback={<p role="status">Loading editor…</p>}>
        <MonacoPreview
          text={
            result.content.file.status === "deleted"
              ? result.content.original
              : result.content.modified
          }
          path={result.content.file.path}
          document={`review:${address.reviewId}:${address.revisionId}:${address.fileKey}`}
          viewState={viewState}
        />
      </Suspense>
    </section>
  );
}
