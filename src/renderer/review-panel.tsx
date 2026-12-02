import { lazy, Suspense, useEffect, useState } from "react";
import type { ApplicationClient, Review, ReviewSummary } from "../bridge/index.js";
import { randomId } from "./browser-platform.js";
import { Button as AppButton } from "./carbon/button.js";
import { TextInput as CarbonTextInput } from "./carbon/fields.js";
import { attachToChat, MAX_CHAT_ATTACHMENTS } from "./chat-draft.js";
import { errorMessage } from "./error-message.js";
import { useReviewFile } from "./review-content.js";

const MonacoDiff = lazy(() => import("./monaco-diff.js"));

export function ReviewPanel({
  api,
  review,
  project,
  revisionId,
  relay,
  onFile,
}: {
  api: ApplicationClient;
  review: Review;
  project: string;
  revisionId: string;
  relay?: { conversationId: string; generation: number; targetId: string };
  onFile?(key: string): void;
}) {
  const owner = review.projectId ? `${review.projectId}:${review.databaseEpoch}:` : "";
  const storageKey = `code60.review:${project}:${owner}${review.id}:${revisionId}`;
  const [fileKey, setFileKey] = useState(() => sessionStorage.getItem(`${storageKey}:file`) ?? "");
  const [fileFilter, setFileFilter] = useState("");
  const [attachmentNotice, setAttachmentNotice] = useState<{
    text: string;
    tone: "status" | "error";
  } | null>(null);
  const revision = review.revisions.find((item) => item.id === revisionId);
  useEffect(() => {
    sessionStorage.setItem(`${storageKey}:file`, fileKey);
  }, [fileKey, storageKey]);
  useEffect(() => {
    if (!attachmentNotice || attachmentNotice.tone !== "status") return;
    const timer = setTimeout(() => setAttachmentNotice(null), 3_000);
    return () => clearTimeout(timer);
  }, [attachmentNotice]);
  const files = revision?.files ?? [];
  const file = files.find((entry) => entry.key === fileKey) ?? files[0];
  useEffect(() => {
    if (file) onFile?.(file.key);
  }, [file, onFile]);
  const label = (runId: string) =>
    review.workers.find((worker) => worker.runId === runId)?.label ?? runId;
  const needle = fileFilter.trim().toLowerCase();
  const visibleFiles =
    files.length > 5 && needle
      ? files.filter(
          (entry) =>
            entry.path.toLowerCase().includes(needle) ||
            label(entry.runId).toLowerCase().includes(needle),
        )
      : files;
  const content = useReviewFile(
    api,
    project,
    file && revision
      ? {
          reviewId: review.id,
          ...(review.projectId
            ? {
                projectId: review.projectId,
                databaseEpoch: review.databaseEpoch,
              }
            : {}),
          revisionId: revision.id,
          fileKey: file.key,
          label: label(file.runId),
          ...(relay ? { relay } : {}),
        }
      : undefined,
  );

  return (
    <section className="review-panel" aria-label="Revision diff">
      {!revision && <p role="status">Revision unavailable.</p>}
      {review.error && <p role="alert">{review.error}</p>}
      {revision?.errors.map((entry) => (
        <p role="alert" key={entry.runId}>
          {label(entry.runId)}: Diff unavailable: {entry.message}
        </p>
      ))}
      {file && (
        <div className="review-workspace">
          <nav className="review-files" aria-label="Changed files">
            {files.length > 5 && (
              <div className="review-files-filter">
                <CarbonTextInput
                  labelText="Filter changed files"
                  placeholder="Filter by file path"
                  value={fileFilter}
                  onChange={(event) => setFileFilter(event.target.value)}
                />
              </div>
            )}
            {visibleFiles.length > 0 ? (
              visibleFiles.map((entry) => (
                <AppButton
                  key={entry.key}
                  type="button"
                  aria-current={entry.key === file.key ? "true" : undefined}
                  onClick={() => setFileKey(entry.key)}
                >
                  <span>{entry.path}</span>
                  <span>
                    {label(entry.runId)}: {entry.status}
                  </span>
                </AppButton>
              ))
            ) : (
              <p className="muted">No matching files.</p>
            )}
          </nav>
          <div className="review-file">
            {attachmentNotice && (
              <p role={attachmentNotice.tone === "error" ? "alert" : "status"}>
                {attachmentNotice.text}
              </p>
            )}
            {content.error ? (
              <div role="alert">
                {content.error}
                <AppButton type="button" onClick={content.retry}>
                  Retry file
                </AppButton>
              </div>
            ) : !content.content ? (
              <p role="status">Loading file…</p>
            ) : content.content.file.limitation ? (
              <p role="status">{content.content.file.limitation}</p>
            ) : (
              <Suspense fallback={<p role="status">Loading diff editor…</p>}>
                <MonacoDiff
                  address={`${storageKey}:${file.key}`}
                  path={content.content.file.path}
                  original={content.content.original}
                  modified={content.content.modified}
                  onAddToChat={(selection) => {
                    const chatKey = review.relay
                      ? `code60.orchestrationDraft:${review.relay.conversationId}`
                      : `code60.orchestrationDraft:${review.chatId}`;
                    const result = attachToChat(chatKey, {
                      reference: {
                        reviewId: review.id,
                        revisionId,
                        fileKey: file.key,
                        side: selection.side,
                        start: selection.start,
                        end: selection.end,
                      },
                      label: `${file.path}:${selection.start}-${selection.end} (${selection.side})`,
                    });
                    if (result.ok) {
                      setAttachmentNotice({
                        text: result.duplicate ? "Already attached to chat." : "Added to chat.",
                        tone: "status",
                      });
                    } else if (result.reason === "limit-reached") {
                      setAttachmentNotice({
                        text: `Attachment limit reached (${result.limit ?? MAX_CHAT_ATTACHMENTS} max). Remove an attached reference in the composer before adding another.`,
                        tone: "error",
                      });
                    } else {
                      setAttachmentNotice({
                        text: "Open the owning chat to attach this code reference.",
                        tone: "error",
                      });
                    }
                  }}
                />
              </Suspense>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export function ReviewPanelLoader({
  review: summary,
  ...props
}: Omit<Parameters<typeof ReviewPanel>[0], "review"> & { review: ReviewSummary }) {
  const [review, setReview] = useState<Review>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const version = `${summary.projectId}:${summary.databaseEpoch}:${summary.id}:${summary.version}:${attempt}`;
  useEffect(() => {
    let current = true;
    if (!version) return;
    setError("");
    void props.api
      .readReview({
        project: props.project,
        projectId: summary.projectId,
        databaseEpoch: summary.databaseEpoch,
        reviewId: summary.id,
        requestId: randomId(),
      })
      .then(
        (review) => {
          if (current) setReview(review);
        },
        (cause: unknown) => {
          if (current) setError(errorMessage(cause));
        },
      );
    return () => {
      current = false;
    };
  }, [props.api, props.project, summary.projectId, summary.databaseEpoch, summary.id, version]);
  if (error)
    return (
      <div role="alert">
        {error}
        <AppButton type="button" onClick={() => setAttempt((value) => value + 1)}>
          Retry review
        </AppButton>
      </div>
    );
  if (
    !review ||
    review.id !== summary.id ||
    review.projectId !== summary.projectId ||
    review.databaseEpoch !== summary.databaseEpoch
  )
    return <p role="status">Loading review…</p>;
  return <ReviewPanel {...props} review={review} />;
}
