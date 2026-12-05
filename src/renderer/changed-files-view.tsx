import { Accordion, AccordionItem } from "@carbon/react";
import {
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { ApplicationClient, ReviewSummary } from "../bridge/index.js";
import {
  type ChangedFileRow,
  type ChangedFilesStore,
  changedFileLabel,
  changedFileRows,
  changeSources,
  type FileChange,
  pathParts,
} from "./changed-files.js";
import { ErrorNotice } from "./error-notice.js";
import { useReviewFile } from "./review-content.js";
import { type AttachmentNotice, attachDiffSelection } from "./review-panel.js";

const MonacoDiff = lazy(() => import("./monaco-diff.js"));

function ChangedFileHeading({ row }: { row: ChangedFileRow }) {
  const { directory, name } = pathParts(row.path);
  const counted = row.changes.length > row.uncounted;
  return (
    <span className="changed-file-heading">
      <span className="changed-file-path" title={row.path}>
        {directory && <span className="changed-file-directory">{directory}</span>}
        <span className="changed-file-name">{name}</span>
      </span>
      <span className="changed-file-stats" aria-hidden="true">
        {counted && (
          <>
            <span className="changed-file-added">+{row.additions}</span>
            <span className="changed-file-removed">−{row.deletions}</span>
          </>
        )}
        {row.uncounted > 0 && (
          <span className="changed-file-uncounted" title="Line counts unavailable">
            {counted ? "+?" : "No line counts"}
          </span>
        )}
      </span>
    </span>
  );
}

/** Presentation only: one collapsed row per changed path; open rows render `renderChange`. */
export function ChangedFileList({
  rows,
  open,
  loading,
  errors,
  onToggle,
  onRetry,
  renderChange,
}: {
  rows: readonly ChangedFileRow[];
  open: ReadonlySet<string>;
  loading: boolean;
  errors: readonly string[];
  onToggle(path: string, open: boolean): void;
  onRetry(): void;
  renderChange(change: FileChange, shared: boolean): ReactNode;
}) {
  return (
    <section className="changed-files" aria-label="Changed files">
      {errors.length > 0 && (
        <ErrorNotice
          title="Some changes could not be read."
          message={[...new Set(errors)].join(" ")}
          action={{ label: "Retry", onClick: onRetry }}
        />
      )}
      {rows.length > 0 && (
        <Accordion className="changed-file-list" size="sm">
          {rows.map((row) => {
            const expanded = open.has(row.path);
            return (
              <AccordionItem
                key={row.path}
                className="changed-file"
                aria-label={changedFileLabel(row)}
                open={expanded}
                onHeadingClick={({ isOpen }) => onToggle(row.path, isOpen)}
                title={<ChangedFileHeading row={row} />}
              >
                {expanded &&
                  row.changes.map((change) => (
                    <div className="changed-file-change" key={change.id}>
                      {renderChange(change, row.changes.length > 1)}
                    </div>
                  ))}
              </AccordionItem>
            );
          })}
        </Accordion>
      )}
      {loading && <p role="status">Loading changes…</p>}
      {!loading && !rows.length && !errors.length && (
        <p className="file-panel-empty">No changes yet.</p>
      )}
    </section>
  );
}

/** One worker's full diff of one file; mounted only while its row is open. */
function FileChangeDiff({
  api,
  project,
  change,
  shared,
}: {
  api: ApplicationClient;
  project: string;
  change: FileChange;
  shared: boolean;
}) {
  const { review, revisionId, file, worker } = change;
  const [notice, setNotice] = useState<AttachmentNotice | null>(null);
  useEffect(() => {
    if (notice?.tone !== "status") return;
    const timer = setTimeout(() => setNotice(null), 3_000);
    return () => clearTimeout(timer);
  }, [notice]);
  const content = useReviewFile(api, project || review.project, {
    reviewId: review.id,
    ...(review.projectId === undefined || review.databaseEpoch === undefined
      ? {}
      : { projectId: review.projectId, databaseEpoch: review.databaseEpoch }),
    revisionId,
    fileKey: file.key,
    label: worker,
    ...(review.relay
      ? {
          relay: {
            conversationId: review.relay.conversationId,
            generation: review.relay.generation,
            targetId: review.relay.targetId,
          },
        }
      : {}),
  });
  return (
    <>
      {shared && (
        <p className="changed-file-source">
          {review.title}: {worker}
        </p>
      )}
      {notice && <p role={notice.tone === "error" ? "alert" : "status"}>{notice.text}</p>}
      {content.error ? (
        <ErrorNotice message={content.error} action={{ label: "Retry", onClick: content.retry }} />
      ) : !content.content ? (
        <p role="status">Loading diff…</p>
      ) : content.content.file.limitation ? (
        <p role="status">{content.content.file.limitation}</p>
      ) : (
        <Suspense fallback={<p role="status">Loading diff editor…</p>}>
          <MonacoDiff
            address={`code60.changes:${change.id}`}
            path={content.content.file.path}
            original={content.content.original}
            modified={content.content.modified}
            onAddToChat={(selection) =>
              setNotice(attachDiffSelection(review, revisionId, file, selection))
            }
          />
        </Suspense>
      )}
    </>
  );
}

/** The Changes tab: every file the listed reviews changed, read only while `active`. */
export function ChangedFiles({
  api,
  store,
  reviews,
  project,
  active,
}: {
  api: ApplicationClient;
  store: ChangedFilesStore;
  reviews: readonly ReviewSummary[];
  project: string;
  active: boolean;
}) {
  const sources = useMemo(() => changeSources(reviews), [reviews]);
  const identity = sources.map((source) => source.key).join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: Source keys are the identity; summaries change on every capture.
  useEffect(() => {
    if (active) store.sync(project, sources);
  }, [store, project, identity, active]);
  const state = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const rows = useMemo(
    () =>
      changedFileRows(
        sources.flatMap((source) => {
          const entry = state.entries.get(source.key);
          return entry && "review" in entry
            ? [{ review: entry.review, revisionId: source.revisionId }]
            : [];
        }),
      ),
    [sources, state.entries],
  );
  const entries = sources.map((source) => state.entries.get(source.key));
  return (
    <ChangedFileList
      rows={rows}
      open={state.open}
      loading={entries.some((entry) => !entry || "pending" in entry)}
      errors={entries.flatMap((entry) => (entry && "error" in entry ? [entry.error] : []))}
      onToggle={(path, open) => store.toggle(path, open)}
      onRetry={() => store.retry()}
      renderChange={(change, shared) => (
        <FileChangeDiff api={api} project={project} change={change} shared={shared} />
      )}
    />
  );
}
