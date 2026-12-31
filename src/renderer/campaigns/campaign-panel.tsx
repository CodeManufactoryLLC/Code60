import {
  Add,
  ArrowRight,
  Branch,
  CheckmarkFilled,
  CloseOutline,
  Commit,
  ErrorFilled,
  Information,
  InProgress,
  Launch,
  LogoGithub,
  Merge,
  Pending,
  PullRequest,
  Time,
  TrashCan,
  WarningAltFilled,
} from "@carbon/icons-react";
import { IconButton } from "@carbon/react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  CAMPAIGN_LIMITS,
  CAMPAIGN_TASK_STATUSES,
  type CampaignFile,
  type CampaignPull,
  type CampaignTask,
  type CampaignTaskChanges,
  type CampaignTaskStatus,
} from "../../bridge/index.js";
import { Button } from "../carbon/button.js";
import { Checkbox } from "../carbon/choices.js";
import { Select, TextInput } from "../carbon/fields.js";
import { Textarea } from "../carbon/textarea.js";
import { ChatMarkdown } from "../chat-markdown.js";
import { formatDateTime } from "../date-format.js";
import { errorMessage } from "../error-message.js";
import { ErrorNotice } from "../error-notice.js";
import { Modal } from "../modal.js";
import { type AgentView, checkCounts, fileName, taskOwnerText } from "./campaign-model.js";

const STATUS: Record<CampaignTaskStatus, string> = {
  open: "Open",
  in_progress: "In progress",
  blocked: "Blocked",
  done: "Done",
  cancelled: "Cancelled",
};

/** Fills the work area under the tab strip; the tab names it and closes it. */
function DocumentFrame({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section className="campaign-document" aria-label={`Document: ${label}`}>
      {children}
    </section>
  );
}

/** Unsaved edits by task or file, so leaving one and coming back never loses typing. */
export interface Drafts {
  get(): unknown;
  set(value: unknown): void;
}

interface TaskDraft {
  title: string;
  status: CampaignTaskStatus;
  notes: string;
  steps: { key: number; text: string; done: boolean; agent?: string | undefined }[];
}

export interface TaskEdit {
  base: CampaignTask | undefined;
  draft: TaskDraft;
  pending?: PendingWrite;
}

/** Follows the retained edit through unmounts, including the refresh after a write. */
interface PendingWrite {
  receive?: (edit: TaskEdit, error: string) => void;
  /** The last draft of the submitting form, before a replacement could edit it. */
  inherited?: TaskDraft;
}

let stepKey = 0;
const draftOf = (saved: CampaignTask | undefined): TaskDraft => ({
  title: saved?.task.title ?? "",
  status: saved?.task.status ?? "open",
  notes: saved?.task.notes ?? "",
  steps: (saved?.task.steps ?? []).map((step) => ({
    key: ++stepKey,
    text: step.text,
    done: step.done === true,
    agent: step.agent,
  })),
});

/** Only what the person changed, so an edit never writes back a field it did not touch. */
export function taskChanges(
  draft: Omit<TaskDraft, "steps"> & { steps: readonly Omit<TaskDraft["steps"][number], "key">[] },
  saved: CampaignTask | undefined,
): CampaignTaskChanges {
  const steps = draft.steps
    .filter((step) => step.text.trim())
    .map(({ text, done, agent }) => ({
      text: text.trim(),
      ...(done ? { done } : {}),
      ...(agent ? { agent } : {}),
    }));
  const before = (saved?.task.steps ?? []).map(({ text, done, agent }) => ({
    text,
    ...(done ? { done } : {}),
    ...(agent ? { agent } : {}),
  }));
  return {
    ...(draft.title.trim() !== (saved?.task.title ?? "") ? { title: draft.title.trim() } : {}),
    ...(draft.status !== (saved?.task.status ?? "open") ? { status: draft.status } : {}),
    ...(draft.notes !== (saved?.task.notes ?? "") ? { notes: draft.notes } : {}),
    ...(JSON.stringify(steps) !== JSON.stringify(before) ? { steps } : {}),
  };
}

/** Move edits made during this submission to the created task's version. */
export function createdTaskEdit(submitted: unknown, retained: unknown, saved: CampaignTask) {
  const original = submitted as TaskEdit | undefined;
  const latest = retained as TaskEdit | undefined;
  if (!original?.pending || latest?.pending !== original.pending) return undefined;
  const draft = original.pending.inherited ?? latest.draft;
  return draft === original.draft ? undefined : { base: saved, draft };
}

/** A task's own editor. A person changes it without an agent turn (REQ-5.6). */
export function TaskDialog({
  saved,
  agents,
  kept,
  onSave,
  onAgent,
  onFile,
  pullRequests,
  openLink,
  onClose,
}: {
  /** The task as last read; undefined for a new one. */
  saved: CampaignTask | undefined;
  agents: readonly AgentView[];
  kept: Drafts & {
    /** A New form may finish while this task is already on screen. */
    onTransfer?(receive: (edit: TaskEdit) => void): () => void;
  };
  onSave(changes: CampaignTaskChanges, base: CampaignTask | undefined): Promise<CampaignTask>;
  onAgent(id: string): void;
  onFile(path: string): void;
  pullRequests: readonly CampaignPull[];
  openLink(link: { url: string }): Promise<boolean>;
  onClose(): void;
}) {
  const form = useId();
  type PullLink = Pick<CampaignPull, "repository" | "number">;
  const [linked, setLinked] = useState<PullLink>();
  const findPull = ({ repository, number }: PullLink) =>
    pullRequests.find((pull) => pull.repository === repository && pull.number === number);
  const pull = linked && findPull(linked);
  const retained = () => kept.get() as TaskEdit | undefined;
  const [current, setCurrent] = useState<TaskEdit>(
    () => retained() ?? { base: saved, draft: draftOf(saved) },
  );
  useLayoutEffect(() => kept.onTransfer?.(setCurrent), [kept]);
  const { base, draft, pending } = current;
  const busy = !!pending;
  const [error, setError] = useState("");
  const changes = taskChanges(draft, base);
  const dirty = Object.keys(changes).length > 0;
  const load = useCallback((task: CampaignTask | undefined) => {
    setCurrent({ base: task, draft: draftOf(task) });
    setError("");
  }, []);
  useEffect(() => {
    if (!dirty && !busy && saved?.digest !== base?.digest) load(saved);
  }, [saved, base, dirty, busy, load]);
  // Reverting to the old base while a write is pending is still an edit against
  // the version being written. Keep it until we know whether the write succeeded.
  useLayoutEffect(() => {
    kept.set(dirty || pending ? current : undefined);
  }, [kept, dirty, pending, current]);
  const receive = useCallback((next: TaskEdit, message: string) => {
    setCurrent(next);
    setError(message);
  }, []);
  useLayoutEffect(() => {
    if (!pending) return;
    pending.receive = receive;
    return () => {
      delete pending.receive;
    };
  }, [pending, receive]);
  const stale =
    !busy && dirty && base !== undefined && saved !== undefined && saved.digest !== base.digest;
  const edit = (change: Partial<TaskDraft>) =>
    setCurrent((now) => ({
      ...now,
      draft: { ...now.draft, ...change },
    }));
  const step = (key: number, change: Partial<TaskDraft["steps"][number]>) =>
    edit({
      steps: draft.steps.map((entry) => (entry.key === key ? { ...entry, ...change } : entry)),
    });
  const added = useRef<number>(undefined);
  const save = async () => {
    if (busy || retained()?.pending || stale || !dirty || !draft.title.trim()) return;
    const write: PendingWrite = { receive };
    const submission = { base, draft, pending: write };
    // Claim the draft synchronously, even before React next renders the form.
    kept.set(submission);
    setCurrent(submission);
    setError("");
    let written: CampaignTask | undefined;
    let message = "";
    try {
      written = await onSave(changes, base);
    } catch (cause) {
      message = errorMessage(cause);
    }
    const latest = retained();
    // A completed New dialog, an explicit discard or a replacement has its own lifetime.
    if (latest?.pending !== write) return;
    // Only a replacement form can still hold the New submission after success.
    // Clear inherited text, but keep independent typing even if the text matches.
    const nextBase = base && written ? written : base;
    const next: TaskEdit = {
      base: nextBase,
      draft:
        written && latest.draft === (write.inherited ?? draft) ? draftOf(nextBase) : latest.draft,
    };
    const changed = Object.keys(taskChanges(next.draft, next.base)).length > 0;
    // A late completion may update a reopened editor but never dismiss it.
    if (written && base && !changed && write.receive === receive) {
      kept.set(undefined);
      onClose();
      return;
    }
    kept.set(changed || write.receive ? next : undefined);
    write.receive?.(next, message);
  };
  const links = base?.task.agents ?? [];
  const files = base?.task.files ?? [];
  const pulls = base?.task.pullRequests ?? [];
  const editor = (
    <Modal
      title={base ? "Edit Task" : "New Task"}
      busy={false}
      onClose={onClose}
      footer={
        <>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={dirty && !stale ? () => load(saved) : onClose}
          >
            {dirty && !stale ? "Discard Changes" : "Close"}
          </Button>
          <Button
            type="submit"
            form={form}
            variant="primary"
            disabled={busy || stale || !dirty || !draft.title.trim()}
          >
            {base ? "Save" : "Add"}
          </Button>
        </>
      }
    >
      <form
        id={form}
        aria-busy={busy}
        className="campaign-task"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <TextInput
          labelText="Title"
          value={draft.title}
          maxLength={CAMPAIGN_LIMITS.taskTitle}
          onChange={(event) => edit({ title: event.target.value })}
        />
        <div className="campaign-task-status">
          <Select
            labelText="Status"
            value={draft.status}
            onChange={(event) => edit({ status: event.target.value as CampaignTaskStatus })}
          >
            {CAMPAIGN_TASK_STATUSES.map((status) => (
              <option key={status} value={status}>
                {STATUS[status]}
              </option>
            ))}
          </Select>
          {/* Always shown, so a claim arriving while the person reads moves nothing. */}
          {base && (
            <dl>
              <dt>Owner</dt>
              <dd>{(saved && taskOwnerText(saved.task)) ?? "No agent"}</dd>
            </dl>
          )}
        </div>
        <fieldset className="campaign-task-steps">
          <legend>Steps</legend>
          {draft.steps.map((entry, index) => (
            <div key={entry.key} className="campaign-task-step">
              <Checkbox
                id={`campaign-step-${entry.key}`}
                labelText={`Step ${index + 1} done`}
                hideLabel
                checked={entry.done}
                onChange={(event) => step(entry.key, { done: event.target.checked })}
              />
              <TextInput
                aria-label={`Step ${index + 1}`}
                size="sm"
                value={entry.text}
                maxLength={CAMPAIGN_LIMITS.step}
                autoFocus={added.current === entry.key}
                onChange={(event) => step(entry.key, { text: event.target.value })}
              />
              <IconButton
                type="button"
                kind="ghost"
                size="sm"
                align="left"
                label="Delete"
                onClick={() =>
                  edit({ steps: draft.steps.filter((other) => other.key !== entry.key) })
                }
              >
                <TrashCan />
              </IconButton>
            </div>
          ))}
          <Button
            type="button"
            variant="quiet"
            className="small"
            disabled={draft.steps.length >= CAMPAIGN_LIMITS.steps}
            onClick={() => {
              added.current = ++stepKey;
              edit({ steps: [...draft.steps, { key: added.current, text: "", done: false }] });
            }}
          >
            <Add />
            Add step
          </Button>
        </fieldset>
        <Textarea
          labelText="Notes"
          hideLabel={false}
          rows={4}
          value={draft.notes}
          maxLength={CAMPAIGN_LIMITS.notes}
          onChange={(event) => edit({ notes: event.target.value })}
        />
        {links.length > 0 && (
          <div className="campaign-task-links">
            <h3>Agents</h3>
            {links.map((agent) => {
              const label = agent.label ?? agent.id;
              // An agent whose run is gone keeps its name but opens nothing.
              return agents.some(({ id }) => id === agent.id) ? (
                <Button
                  key={agent.id}
                  className="small"
                  disabled={busy}
                  onClick={() => onAgent(agent.id)}
                >
                  {label}
                </Button>
              ) : (
                <p key={agent.id}>{label}</p>
              );
            })}
          </div>
        )}
        {files.length > 0 && (
          <div className="campaign-task-links">
            <h3>Files</h3>
            {files.map(({ path }) => (
              <Button key={path} className="small" disabled={busy} onClick={() => onFile(path)}>
                {path}
              </Button>
            ))}
          </div>
        )}
        {pulls.length > 0 && (
          <div className="campaign-task-links">
            <h3>Pull requests</h3>
            {pulls.map(({ repository, number }) => (
              <Button
                key={`${repository}#${number}`}
                className="small"
                disabled={busy || !findPull({ repository, number })}
                onClick={() => setLinked({ repository, number })}
              >
                Pull request {number}
              </Button>
            ))}
          </div>
        )}
        {(error || stale) && (
          <ErrorNotice
            message={stale ? "This task changed while you were editing it." : error}
            action={
              stale ? { label: "Show Current Version", onClick: () => load(saved) } : undefined
            }
          />
        )}
      </form>
    </Modal>
  );
  // Keep the editor mounted so a linked pull returns to the same field and scroll position.
  return (
    <>
      {editor}
      {pull && <PullDialog pull={pull} openLink={openLink} onClose={() => setLinked(undefined)} />}
    </>
  );
}

const PULL_STATE = {
  open: { label: "Open", icon: PullRequest },
  queued: { label: "In merge queue", icon: Time },
  merged: { label: "Merged", icon: Merge },
  closed: { label: "Closed", icon: CloseOutline },
};

const REVIEW = {
  approved: { label: "Approved", icon: CheckmarkFilled },
  changes: { label: "Changes requested", icon: WarningAltFilled },
  earlier: { label: "Reviewed an earlier commit", icon: WarningAltFilled },
  none: { label: "No review", icon: Pending },
};

function PullChecks({ pull }: { pull: CampaignPull }) {
  const { checks } = pull;
  const counts = checkCounts(pull);
  if (!checks || checks.state === "none" || !counts) {
    return (
      <div>
        <dt>Checks</dt>
        <dd>{checks ? "No checks" : "Not reported"}</dd>
      </div>
    );
  }
  const outcomes = [
    { label: "passed", count: counts.passed, icon: CheckmarkFilled },
    { label: "failed", count: checks.failed, icon: ErrorFilled },
    { label: "running", count: checks.pending, icon: InProgress },
  ].filter(({ count }) => count > 0);
  return (
    <div>
      <dt>
        Checks <span>({counts.total})</span>
      </dt>
      <dd className="campaign-check-counts">
        {outcomes.map(({ label, count, icon: Icon }) => (
          <span key={label}>
            <Icon data-outcome={label} aria-hidden="true" />
            {count} {label}
          </span>
        ))}
      </dd>
      <dd className="campaign-check-bar" aria-hidden="true">
        {outcomes.map(({ label, count }) => (
          <span key={label} data-outcome={label} style={{ flexGrow: count }} />
        ))}
      </dd>
    </div>
  );
}

/** What was done with one of the campaign's pull requests (REQ-3.5). */
export function PullDialog({
  pull,
  openLink,
  onClose,
}: {
  pull: CampaignPull;
  onClose(): void;
  openLink(link: { url: string }): Promise<boolean>;
}) {
  const { label, icon: StateIcon } = PULL_STATE[pull.state];
  const { label: review, icon: ReviewIcon } = REVIEW[pull.review];
  const unreviewed = pull.state === "merged" && ["none", "earlier"].includes(pull.review);
  const mergedAt = pull.state === "merged" && pull.mergedAt;
  const at = mergedAt || pull.updatedAt;
  return (
    <Modal title={`Pull Request #${pull.number}`} busy={false} passive onClose={onClose}>
      <article className="campaign-pull">
        <div className="campaign-pull-header">
          <div className="campaign-pull-repo">
            <LogoGithub size={20} aria-hidden="true" />
            <span>{pull.repository}</span>
          </div>
          <Button
            className="small"
            onClick={() =>
              void openLink({ url: `https://github.com/${pull.repository}/pull/${pull.number}` })
            }
          >
            Open on GitHub
            <Launch aria-hidden="true" />
          </Button>
        </div>
        <h2>{pull.title}</h2>
        <div className="campaign-pull-refs">
          <span>
            <Branch aria-hidden="true" />
            <code>{pull.branch}</code>
          </span>
          <span>
            <ArrowRight aria-hidden="true" />
            <span className="sr-only">into </span>
            <code>{pull.base}</code>
          </span>
          {pull.head && (
            <span className="campaign-pull-commit">
              <Commit aria-hidden="true" />
              <span className="sr-only">Commit </span>
              <code title={pull.head}>{pull.head.slice(0, 7)}</code>
            </span>
          )}
        </div>
        <dl className="campaign-pull-summary">
          <div className="campaign-pull-state" data-state={pull.state}>
            <dt className="sr-only">Status</dt>
            <dd>
              <StateIcon size={20} aria-hidden="true" />
              {label}
            </dd>
            {at && (
              <dd className="campaign-pull-time">
                {!mergedAt && "Updated "}
                <time dateTime={at}>{formatDateTime(at)}</time>
              </dd>
            )}
          </div>
          <PullChecks pull={pull} />
          <div>
            <dt>Independent review</dt>
            <dd data-review={pull.review}>
              <ReviewIcon aria-hidden="true" />
              {review}
            </dd>
          </div>
        </dl>
        {unreviewed && (
          <p>
            <WarningAltFilled className="campaign-review-warning" aria-hidden="true" />
            Merged without an independent review of this commit.
          </p>
        )}
        {(pull.openedOutside || pull.mergedOutside) && (
          <p>
            <Information aria-hidden="true" />
            {pull.openedOutside && pull.mergedOutside
              ? "Opened and merged"
              : pull.openedOutside
                ? "Opened"
                : "Merged"}{" "}
            outside Code60's tools.
          </p>
        )}
      </article>
    </Modal>
  );
}

/** One workspace file, filling the work area under the tab strip: read as Markdown, or edited as text. */
export function WorkspaceFileView({
  path,
  version,
  kept,
  readFile,
  onSave,
  openLink,
}: {
  path: string;
  /** Read again when this goes up. */
  version: number;
  kept: Drafts;
  readFile(path: string): Promise<CampaignFile>;
  onSave(path: string, text: string, expected: string): Promise<CampaignFile>;
  openLink(link: { url: string }): Promise<boolean>;
}) {
  const [initial] = useState(() => kept.get() as { file: CampaignFile; draft: string } | undefined);
  const [file, setFile] = useState(initial?.file);
  const [draft, setDraft] = useState(initial?.draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const read = useRef(readFile);
  read.current = readFile;
  const editing = draft !== undefined;
  useEffect(
    () => kept.set(file && draft !== undefined ? { file, draft } : undefined),
    [kept, file, draft],
  );
  const load = useCallback(() => {
    let current = true;
    read.current(path).then(
      (value) => {
        if (!current) return;
        setFile(value);
        setError("");
      },
      (cause) => current && setError(errorMessage(cause)),
    );
    return () => {
      current = false;
    };
  }, [path]);
  useEffect(() => {
    void version;
    // An open edit keeps the version it was made from, so saving it can never hide a change.
    if (!editing) return load();
  }, [load, version, editing]);
  const save = async () => {
    if (busy || draft === undefined || !file) return;
    setBusy(true);
    setError("");
    try {
      setFile(await onSave(path, draft, file.digest));
      setDraft(undefined);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <DocumentFrame label={fileName(path)}>
      {error && (
        <ErrorNotice
          message={error}
          action={
            editing
              ? { label: "Show Current Version", onClick: () => setDraft(undefined) }
              : { label: "Try Again", onClick: load }
          }
        />
      )}
      {file && !editing && (
        <>
          {/\.md$/i.test(path) ? (
            <ChatMarkdown text={file.text} openLink={openLink} />
          ) : (
            <pre className="campaign-file-text">{file.text}</pre>
          )}
          <div className="campaign-document-actions">
            <Button variant="secondary" onClick={() => setDraft(file.text)}>
              Edit
            </Button>
          </div>
        </>
      )}
      {editing && (
        <>
          <Textarea
            aria-label={path}
            className="campaign-file-editor"
            rows={24}
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="campaign-document-actions">
            <Button variant="primary" disabled={busy} onClick={() => void save()}>
              Save
            </Button>
            <Button variant="quiet" disabled={busy} onClick={() => setDraft(undefined)}>
              Cancel
            </Button>
          </div>
        </>
      )}
    </DocumentFrame>
  );
}
