import { lazy, Suspense, useEffect, useState } from "react";
import type { ApplicationClient, Review, ReviewSummary } from "../bridge/index.js";
import { randomId } from "./browser-platform.js";
import { Button as AppButton } from "./carbon/button.js";
import { TextInput as CarbonTextInput } from "./carbon/fields.js";
import { attachToChat, MAX_CHAT_ATTACHMENTS } from "./chat-draft.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { useReviewFile } from "./review-content.js";

const MonacoDiff = lazy(() => import("./monaco-diff.js"));

export type DiffSelection = { side: "original" | "modified"; start: number; end: number };
export type AttachmentNotice = { text: string; tone: "status" | "error" };

/** Attaches an exact review/revision/file line range to the owning chat's draft. */
export function attachDiffSelection(
  review: Pick<Review, "id" | "chatId" | "relay">,
  revisionId: string,
  file: { key: string; path: string },
  selection: DiffSelection,
): AttachmentNotice {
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
  if (result.ok)
    return {
      text: result.duplicate ? "Already attached to chat." : "Added to chat.",
      tone: "status",
    };
  if (result.reason === "too-large")
    return { text: "Remove an attachment to make room for this selection.", tone: "error" };
  if (result.reason === "limit-reached")
    return {
      text: `Attachment limit reached (${result.limit ?? MAX_CHAT_ATTACHMENTS} max)`,
      tone: "error",
    };
  return { text: "Open the chat to attach this", tone: "error" };
}

/** The file a diff selection belongs to: the one on screen, and none while the next one loads. */
export function shownDiffFile<File extends { key: string }>(
  files: readonly File[],
  shown: { fileKey: string } | undefined,
  loading: boolean,
): File | undefined {
  return loading || !shown ? undefined : files.find((entry) => entry.key === shown.fileKey);
}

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
  const [attachmentNotice, setAttachmentNotice] = useState<AttachmentNotice | null>(null);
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

  // A file switch keeps the diff editor mounted on the last file until the next one loads.
  const shown =
    content.content && file ? { fileKey: file.key, content: content.content } : content.previous;
  const loadingNext = !content.content && !!content.previous;
  const target = shownDiffFile(files, shown, loadingNext);
  return (
    <section className="review-panel" aria-label="Revision diff">
      {!revision && <p role="status">Revision unavailable.</p>}
      {revision && !files.length && !revision.errors.length && (
        <p role="status">No file changes.</p>
      )}
      {review.error && <ErrorNotice message={review.error} />}
      {revision?.errors.map((entry) => (
        <ErrorNotice
          key={entry.runId}
          title={`${label(entry.runId)}: Diff unavailable.`}
          message={entry.message}
        />
      ))}
      {file && (
        <div className="review-workspace">
          <nav className="review-files" aria-label="Changed files">
            {files.length > 5 && (
              <div className="review-files-filter">
                <CarbonTextInput
                  labelText="Filter changed files"
                  hideLabel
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
              <ErrorNotice
                message={content.error}
                action={{ label: "Retry file", onClick: content.retry }}
              />
            ) : !shown ? (
              <p role="status">Loading file…</p>
            ) : shown.content.file.limitation ? (
              <p role="status">{shown.content.file.limitation}</p>
            ) : (
              <Suspense fallback={<p role="status">Loading diff editor…</p>}>
                <MonacoDiff
                  address={`${storageKey}:${shown.fileKey}`}
                  path={shown.content.file.path}
                  original={shown.content.original}
                  modified={shown.content.modified}
                  loading={loadingNext}
                  onAddToChat={(selection) => {
                    if (target)
                      setAttachmentNotice(
                        attachDiffSelection(review, revisionId, target, selection),
                      );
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
      <ErrorNotice
        message={error}
        action={{ label: "Retry review", onClick: () => setAttempt((value) => value + 1) }}
      />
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
