import { Add, TrashCan } from "@carbon/icons-react";
import { IconButton } from "@carbon/react";
import { useCallback, useEffect, useRef, useState } from "react";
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
import { errorMessage } from "../error-message.js";
import { ErrorNotice } from "../error-notice.js";
import { type AgentView, fileName, pullStatus, taskOwnerText } from "./campaign-model.js";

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
    ...(draft.title.trim() !== saved?.task.title ? { title: draft.title.trim() } : {}),
    ...(draft.status !== (saved?.task.status ?? "open") ? { status: draft.status } : {}),
    ...(draft.notes !== (saved?.task.notes ?? "") ? { notes: draft.notes } : {}),
    ...(JSON.stringify(steps) !== JSON.stringify(before) ? { steps } : {}),
  };
}

/** A task's own editor. A person changes it without an agent turn (REQ-5.6). */
export function TaskView({
  saved,
  agents,
  kept,
  onSave,
  onAgent,
  onFile,
  onPull,
}: {
  /** The task as last read; undefined for a new one. */
  saved: CampaignTask | undefined;
  agents: readonly AgentView[];
  kept: Drafts;
  onSave(changes: CampaignTaskChanges, base: CampaignTask | undefined): Promise<CampaignTask>;
  onAgent(id: string): void;
  onFile(path: string): void;
  onPull(number: number): void;
}) {
  // The version this edit was made from. It follows the saved task until the person types.
  const [initial] = useState(
    () =>
      (kept.get() as { base: CampaignTask | undefined; draft: TaskDraft } | undefined) ?? {
        base: saved,
        draft: draftOf(saved),
      },
  );
  const [base, setBase] = useState(initial.base);
  const [draft, setDraft] = useState(initial.draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const changes = taskChanges(draft, base);
  const dirty = Object.keys(changes).length > 0;
  const load = useCallback((task: CampaignTask | undefined) => {
    setBase(task);
    setDraft(draftOf(task));
    setError("");
  }, []);
  useEffect(() => {
    if (!dirty && !busy && saved?.digest !== base?.digest) load(saved);
  }, [saved, base, dirty, busy, load]);
  useEffect(() => kept.set(dirty ? { base, draft } : undefined), [kept, dirty, base, draft]);
  const stale = dirty && base !== undefined && saved !== undefined && saved.digest !== base.digest;
  const edit = (change: Partial<TaskDraft>) => setDraft((now) => ({ ...now, ...change }));
  const step = (key: number, change: Partial<TaskDraft["steps"][number]>) =>
    setDraft((now) => ({
      ...now,
      steps: now.steps.map((entry) => (entry.key === key ? { ...entry, ...change } : entry)),
    }));
  const added = useRef<number>(undefined);
  const save = async () => {
    if (busy || !dirty || !draft.title.trim()) return;
    setBusy(true);
    setError("");
    try {
      load(await onSave(changes, base));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const links = base?.task.agents ?? [];
  const files = base?.task.files ?? [];
  const pulls = base?.task.pullRequests ?? [];
  return (
    <DocumentFrame label={base?.task.title ?? "Add task"}>
      <form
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
          autoFocus={!base}
          onChange={(event) => edit({ title: event.target.value })}
        />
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
          <dl className="campaign-facts">
            <div>
              <dt>Owner</dt>
              <dd>{(saved && taskOwnerText(saved.task)) ?? "No agent"}</dd>
            </div>
          </dl>
        )}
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
          rows={5}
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
                <Button key={agent.id} className="small" onClick={() => onAgent(agent.id)}>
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
              <Button key={path} className="small" onClick={() => onFile(path)}>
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
                onClick={() => onPull(number)}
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
        <div className="campaign-document-actions">
          <Button
            type="submit"
            variant="primary"
            disabled={busy || stale || !dirty || !draft.title.trim()}
          >
            {base ? "Save" : "Add"}
          </Button>
          {dirty && !stale && (
            <Button type="button" variant="quiet" disabled={busy} onClick={() => load(saved)}>
              Discard Changes
            </Button>
          )}
        </div>
      </form>
    </DocumentFrame>
  );
}

const REVIEW: Record<CampaignPull["review"], string> = {
  approved: "Approved",
  changes: "Changes requested",
  earlier: "Of an earlier commit",
  none: "None",
};

/** What was done with one of the campaign's pull requests (REQ-3.5). */
export function PullView({
  pull,
  openLink,
}: {
  pull: CampaignPull;
  openLink(link: { url: string }): Promise<boolean>;
}) {
  const { checks } = pull;
  const unreviewed = pull.state === "merged" && ["none", "earlier"].includes(pull.review);
  const facts: [string, string][] = [
    ["Status", pullStatus(pull)],
    ["Branch", `${pull.branch} into ${pull.base}`],
    [
      "Checks",
      !checks || checks.state === "none"
        ? "None"
        : checks.failed
          ? `${checks.failed} of ${checks.total} failed`
          : checks.pending
            ? `${checks.pending} of ${checks.total} running`
            : `${checks.total} passed`,
    ],
    ["Independent review", REVIEW[pull.review]],
  ];
  return (
    <DocumentFrame label={`PR ${pull.number}`}>
      <h2>{pull.title}</h2>
      {unreviewed && <p>Merged without an independent review of this commit.</p>}
      {(pull.openedOutside || pull.mergedOutside) && (
        <p>
          {pull.openedOutside && pull.mergedOutside
            ? "Opened and merged"
            : pull.openedOutside
              ? "Opened"
              : "Merged"}{" "}
          outside Code60's tools.
        </p>
      )}
      <dl className="campaign-facts">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="campaign-document-actions">
        <Button
          variant="secondary"
          onClick={() =>
            void openLink({ url: `https://github.com/${pull.repository}/pull/${pull.number}` })
          }
        >
          Open on GitHub
        </Button>
      </div>
    </DocumentFrame>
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
