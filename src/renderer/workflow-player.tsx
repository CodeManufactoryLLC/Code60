import { DirectionStraightRight, Pause, Play, Stop } from "@carbon/icons-react";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  type ApplicationClient,
  asSentence,
  buildOwnerReview,
  isReviewRoundDecision,
  isSignInRequired,
  type WorkflowEvent,
  type WorkflowRecord,
  type WorkflowRequest,
  workflowActions,
} from "../bridge/index.js";
import { useAskPage } from "./ask-store.js";
import { Button as AppButton } from "./carbon/button.js";
import { Textarea as CarbonTextArea } from "./carbon/textarea.js";
import { formatDateTime } from "./date-format.js";
import { EntityMetadataCard } from "./entity-metadata-card.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { Modal } from "./modal.js";
import { useOpenChat, useOpenPage, useOpenWorkflow } from "./open-page.js";
import {
  type emptyWorkflowClock,
  workflowActivityRows,
  workflowHandedBack,
  workflowTime,
} from "./workflow-activity.js";
import { ReviewRoundDecision, WorkflowChoiceQuestion } from "./workflow-choices.js";
import {
  workflowDeliveryRows,
  workflowLimitRows,
  workflowTaskIsCurrent,
  workflowTaskPlace,
  workflowWaitingText,
  workflowWaitsForAnswer,
} from "./workflow-task-list.js";

const statusLabel = (value: string) =>
  ({
    message: "Waiting",
    task_accepted: "Task accepted",
    pause_requested: "Pause requested",
    preparing: "Preparing worktree",
    preparation_failed: "Preparation failed",
    uncertain: "Starting",
    needs_input: "Waiting for an answer",
  })[value] ?? value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");

type Activity = { events: WorkflowEvent[]; trimmed: boolean; clock: typeof emptyWorkflowClock };
type WorkflowModal =
  | { kind: "configuration" | "results"; task: number }
  | { kind: "stop" | "steer" };
type DiffPage = { content: string; nextOffset: number | null; revision?: string };

function eventDescription(event: WorkflowEvent) {
  const { detail } = event;
  if (detail.incomplete === true && typeof detail.excerpt === "string")
    return `${detail.excerpt} [excerpt]`;
  if (event.kind === "collaboration_sent")
    return `${detail.role} → ${detail.to}\n${detail.message}`;
  if (event.kind === "collaboration_reply")
    return `${detail.to} → ${detail.role}\n${detail.reply ?? detail.status}`;
  for (const field of [
    "reason",
    "summary",
    "message",
    "text",
    "result",
    "task",
    "detail",
    "answer",
  ]) {
    if (typeof detail[field] === "string") return detail[field];
  }
  return Object.keys(detail).length ? JSON.stringify(detail, null, 2) : "";
}

/** The chat behind an event a chat's Workflow tool caused (REQ-6.3), with a link to it. */
function ChatActor({ event }: { event: WorkflowEvent }) {
  const openChat = useOpenChat();
  const actor = event.detail.actor ?? event.detail.origin;
  const chatId =
    actor && typeof actor === "object" && (actor as { kind?: unknown }).kind === "chat"
      ? (actor as { chatId?: unknown }).chatId
      : undefined;
  if (typeof chatId !== "string") return null;
  return openChat ? (
    <AppButton variant="quiet" type="button" onClick={() => openChat(chatId)}>
      From chat
    </AppButton>
  ) : (
    <span>From chat</span>
  );
}

function ActivityStream({ events, trimmed }: Activity) {
  const [expanded, setExpanded] = useState(false);
  const logId = useId();
  const log = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ sequence: string; offset: number } | null>(null);
  function remember() {
    const element = log.current;
    if (!element || element.scrollTop < 2) {
      anchor.current = null;
      return;
    }
    const top = element.getBoundingClientRect().top;
    const first = Array.from(element.querySelectorAll<HTMLElement>("[data-sequence]")).find(
      (row) => row.getBoundingClientRect().bottom > top,
    );
    anchor.current = first?.dataset.sequence
      ? { sequence: first.dataset.sequence, offset: first.getBoundingClientRect().top - top }
      : null;
  }
  // Keep the same event at the same offset while new rows arrive above the reader.
  useLayoutEffect(() => {
    const element = log.current;
    const saved = anchor.current;
    if (!element || !events.length) return;
    if (!saved) {
      element.scrollTop = 0;
      return;
    }
    const row = element.querySelector<HTMLElement>(`[data-sequence="${saved.sequence}"]`);
    if (row)
      element.scrollTop +=
        row.getBoundingClientRect().top - element.getBoundingClientRect().top - saved.offset;
  }, [events]);
  return (
    <section className="workflow-activity-box">
      <div className="workflow-activity-heading">
        <h3>Activity</h3>
        <AppButton
          type="button"
          aria-expanded={expanded}
          aria-controls={logId}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Collapse tool calls" : "Expand tool calls"}
        </AppButton>
      </div>
      <div
        className="workflow-live-log"
        id={logId}
        role="log"
        aria-label="Workflow activity"
        aria-live="polite"
        aria-relevant="additions"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: The scrollable log needs independent keyboard scrolling.
        tabIndex={0}
        ref={log}
        onScroll={remember}
      >
        <ol>
          {workflowActivityRows(events, expanded).map(({ event, firstSequence, toolUpdates }) => (
            <li key={firstSequence} data-sequence={firstSequence}>
              <time dateTime={event.time}>
                {formatDateTime(event.time, { empty: event.time, invalid: event.time })}
              </time>
              <strong>
                {toolUpdates
                  ? toolUpdates === 1
                    ? "Tool call"
                    : `${toolUpdates} tool updates`
                  : statusLabel(event.kind)}
              </strong>
              {!toolUpdates && <ChatActor event={event} />}
              {!toolUpdates && Object.keys(event.detail).length > 0 && (
                <pre>{eventDescription(event)}</pre>
              )}
            </li>
          ))}
        </ol>
        {!events.length && <p>No recorded activity</p>}
        {trimmed && <p>Showing recent events</p>}
      </div>
    </section>
  );
}

function MetricClock({
  clock,
  record,
  live,
}: {
  clock: Activity["clock"];
  record: WorkflowRecord;
  live: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  const ticking = live && clock.since !== null;
  useEffect(() => {
    if (!ticking) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const sync = () => {
      clearInterval(timer);
      if (!document.hidden) {
        setNow(Date.now());
        timer = setInterval(() => setNow(Date.now()), 1000);
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [ticking]);
  const verified = Date.parse(record.updatedAt ?? "");
  const text = workflowTime(
    clock,
    record.snapshot?.eventCursor,
    ticking ? Math.max(now, verified) : verified,
  );
  return (
    <div className="workflow-metric">
      <span role="timer" aria-live="off" aria-label="Execution Time">
        {text}
      </span>
      <span>Execution Time</span>
    </div>
  );
}

function Progress({ accepted, total }: { accepted: number | undefined; total: number }) {
  const percent = accepted === undefined ? undefined : Math.round((100 * accepted) / total);
  return (
    <div className="workflow-metric">
      <div
        className="workflow-donut"
        role="img"
        aria-label={
          percent === undefined
            ? "Progress unconfirmed"
            : `${percent}% complete, ${accepted} of ${total} tasks accepted`
        }
      >
        <svg viewBox="0 0 140 140" aria-hidden="true">
          <circle cx="70" cy="70" r="62" className="donut-base" />
          <circle
            cx="70"
            cy="70"
            r="52"
            fill="none"
            stroke="var(--primary)"
            strokeWidth="20"
            pathLength="100"
            strokeDasharray={`${percent ?? 0} 100`}
            transform="rotate(-90 70 70)"
          />
          <circle cx="70" cy="70" r="42" className="donut-center" />
        </svg>
        <div aria-hidden="true">
          <strong>{percent === undefined ? "—" : `${percent}%`}</strong>
          <small>
            {accepted ?? "—"} of {total}
          </small>
        </div>
      </div>
      <span>Progress</span>
    </div>
  );
}

const transportIcons = { play: Play, pause: Pause, stop: Stop, steer: DirectionStraightRight };
function Transport({
  icon,
  label,
  disabled,
  reason,
  onClick,
}: {
  icon: keyof typeof transportIcons;
  label: string;
  disabled: boolean;
  reason?: string | undefined;
  onClick(): void;
}) {
  const Glyph = transportIcons[icon];
  return (
    <AppButton
      className="workflow-transport icon-button"
      data-icon={icon}
      type="button"
      disabled={disabled}
      title={reason}
      aria-label={label}
      aria-haspopup={icon === "stop" || icon === "steer" ? "dialog" : undefined}
      onClick={onClick}
    >
      <Glyph size={20} aria-hidden="true" />
    </AppButton>
  );
}

function WorkflowDialog({
  title,
  task,
  children,
  footer,
  close,
}: {
  title: string;
  task?: string | undefined;
  children: ReactNode;
  footer?: ReactNode;
  close(): void;
}) {
  return (
    <Modal
      passive={!footer}
      footer={footer}
      title={title}
      busy={false}
      onClose={close}
      className={task ? "workflow-task-modal" : "workflow-control-modal"}
      wide={!!task}
    >
      {task && <p>{task}</p>}
      <div className="workflow-modal-body">{children}</div>
    </Modal>
  );
}

function AcceptedDiff({
  api,
  record,
  connected,
}: {
  api: ApplicationClient;
  record: WorkflowRecord;
  connected: boolean;
}) {
  const [diff, setDiff] = useState("");
  const [offset, setOffset] = useState<number | null>(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const revision = useRef<string | undefined>(undefined);
  const decoder = useRef(new TextDecoder("utf-8", { fatal: true }));
  const load = async () => {
    if (busy || offset === null) return;
    setBusy(true);
    setError("");
    try {
      const page = (await api.workflow({ action: "diff", id: record.id, offset })) as DiffPage;
      if (revision.current && revision.current !== page.revision) {
        setDiff("");
        setOffset(0);
        revision.current = undefined;
        decoder.current = new TextDecoder("utf-8", { fatal: true });
        throw new Error("Accepted revision changed. Read the diff again.");
      }
      if (diff.length + page.content.length * 0.75 > 2_000_000) throw new Error("Diff truncated");
      const chunk = decoder.current.decode(
        Uint8Array.from(atob(page.content), (c) => c.charCodeAt(0)),
        { stream: page.nextOffset !== null },
      );
      setDiff((previous) => previous + chunk);
      revision.current = page.revision;
      setOffset(page.nextOffset);
    } catch (cause) {
      setError(errorMessage(cause, "Could not load the accepted diff."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details>
      <summary>Accepted diff</summary>
      <AppButton
        type="button"
        disabled={!connected || busy || offset === null}
        onClick={() => void load()}
      >
        Load accepted diff
      </AppButton>
      {error && <ErrorNotice message={error} />}
      <pre>{diff}</pre>
    </details>
  );
}

export function WorkflowPlayer({
  specView = false,
  api,
  record,
  providerLabel,
  roles = [],
  active,
  polling,
  connected,
  actionError,
  recordNote,
  activity,
  busy,
  act,
  factoryItem,
  onOpenFactorySpec,
}: {
  specView?: boolean;
  api: ApplicationClient;
  record: WorkflowRecord;
  providerLabel: string;
  /** Who verifies and coordinates, and how many tasks run at once. */
  roles?: readonly { label: string; value: string }[];
  active: boolean;
  polling: boolean;
  connected: boolean;
  actionError: string;
  /** Why this workflow's record could not be saved, while it is held at its last saved copy. */
  recordNote?: string | undefined;
  activity: Activity;
  busy: string;
  act(request: WorkflowRequest): Promise<boolean>;
  /** A Factory build's item in its project's Factory, once read; absent, it shows Completed. */
  factoryItem?: { asked?: boolean | undefined } | undefined;
  /** Opens the spec's row on the Factory line; absent, the handed-back status has no link. */
  onOpenFactorySpec?: ((specId: string) => void) | undefined;
}) {
  const openPage = useOpenPage();
  const openWorkflow = useOpenWorkflow();
  const [modal, setModal] = useState<WorkflowModal | null>(null);
  const [message, setMessage] = useState("");
  const snapshot = record.snapshot;
  const waiting = workflowWaitsForAnswer(record);
  useAskPage(
    {
      label: `Workflow: ${record.definition.name}`,
      page: { kind: "workflow", project: record.repository, workflowId: record.id },
      ...(record.origin?.kind === "factory" ? { specId: record.origin.specId } : {}),
    },
    active,
  );
  const status = snapshot?.status;
  const terminal = status === "completed" || status === "failed" || status === "cancelled";
  const handedBack = workflowHandedBack(record, factoryItem);
  // The chat tools allow the same actions (workflowActions), so both always agree.
  const allowed = connected && !busy ? workflowActions(record) : [];
  const controllable = connected && !terminal && !!snapshot && !busy && !record.stopPending;
  const canStop = allowed.includes("stop");
  const openChat = useOpenChat();
  const command = (action: "pause" | "resume" | "cancel" | "recover") =>
    act({ action, id: record.id });
  useEffect(() => {
    if (!active) setModal(null);
  }, [active]);
  const index = modal && "task" in modal ? modal.task : -1;
  const task = record.definition.tasks[index];
  const verdictFor = (taskIndex: number) =>
    snapshot?.accepted[taskIndex]?.verdict ??
    (activity.clock.accepted === taskIndex && activity.clock.cursor === snapshot?.eventCursor
      ? activity.clock.verdict
      : null);
  const evidence = verdictFor(index);
  const acceptedTask = snapshot?.accepted[index];
  const skippedVerification = acceptedTask && !acceptedTask.verifier;
  const close = () => setModal(null);
  const ownerQuestion = snapshot?.decisions?.some((d) => buildOwnerReview(snapshot, d));
  const notices = (
    <>
      {waiting && (
        <p role="status" className="workflow-waiting">
          {workflowWaitingText(record)}
          {record.origin?.kind === "factory" &&
            (!snapshot?.budget || (ownerQuestion && !snapshot.budget.extensionId)) &&
            openWorkflow && (
              <AppButton
                variant="quiet"
                type="button"
                onClick={(event) => {
                  const owner = event.currentTarget
                    .closest(".specs-workspace")
                    ?.querySelector<HTMLElement>(".specs-chat");
                  if (owner)
                    (owner.querySelector<HTMLElement>("textarea:not([disabled])") ?? owner).focus();
                  else openWorkflow({ workflowId: record.id });
                }}
              >
                Open Work Owner
              </AppButton>
            )}
        </p>
      )}
      {waiting &&
        (snapshot?.decisions ?? []).map((decision) => {
          const review = buildOwnerReview(snapshot, decision);
          if (review) {
            if (snapshot?.budget?.extensionId || review.status === "reviewing") return null;
            if (isReviewRoundDecision(decision))
              return (
                <ReviewRoundDecision
                  key={decision.id}
                  workflowId={record.id}
                  decision={decision}
                  disabled={!allowed.includes("answer") || status === "paused"}
                  act={act}
                />
              );
            if (review.status === "unavailable")
              return (
                <AppButton
                  key={decision.id}
                  variant="secondary"
                  type="button"
                  disabled={!controllable || !allowed.includes("answer") || status === "paused"}
                  onClick={() =>
                    void act({
                      action: "answer",
                      id: record.id,
                      questionId: decision.id,
                      choice: "retry_owner",
                      answer: "Retry Work Owner",
                    })
                  }
                >
                  Retry Work Owner
                </AppButton>
              );
            return (
              <section
                key={decision.id}
                className="workflow-choice-question"
                aria-label="Work Owner"
              >
                <p className="workflow-question">{review.question}</p>
                <p>{review.recommendation}</p>
              </section>
            );
          }
          // A Factory build's stop is the Work Owner's to settle in its chat, never asked here.
          // Its budget is the one thing only a person extends, and nothing else shows that ask.
          return decision.kind === "choice" &&
            decision.choices?.length &&
            (record.origin?.kind !== "factory" || decision.id === snapshot?.budget?.extensionId) ? (
            <section key={decision.id} className="workflow-choice-question" aria-label="Choices">
              <p className="workflow-question">{decision.text}</p>
              <WorkflowChoiceQuestion
                workflowId={record.id}
                questionId={decision.id}
                choices={decision.choices}
                disabled={!controllable || !allowed.includes("answer")}
                act={act}
              />
            </section>
          ) : null;
        })}
      {snapshot?.reason &&
        (status === "failed" ? (
          <ErrorNotice
            title="Could not finish the workflow."
            message={asSentence(snapshot.reason)}
            action={
              isSignInRequired(snapshot.reason) && openPage
                ? { label: "Open Providers", onClick: () => openPage("providers") }
                : undefined
            }
          />
        ) : (
          <p role="status">{snapshot.reason}</p>
        ))}
    </>
  );
  return (
    <section aria-label="Workflow status">
      {actionError && modal?.kind !== "steer" && <ErrorNotice message={actionError} />}
      {recordNote && <ErrorNotice message={recordNote} />}
      {!snapshot && ["starting", "uncertain"].includes(record.state) && (
        <AppButton type="button" disabled={!!busy} onClick={() => void command("recover")}>
          Retry start
        </AppButton>
      )}
      {specView && notices}
      <section className="workflow-player">
        {!specView && <h2>Execution status</h2>}
        {snapshot?.budget && (!specView || snapshot.budget.extensionId) && (
          <>
            <EntityMetadataCard
              compact
              label="Build budget"
              fields={[
                {
                  label: "Agent-minutes left",
                  value: String(Math.ceil(snapshot.budget.remainingMs / 6000) / 10),
                },
                ...Object.entries(snapshot.budget.spent).map(([role, ms]) => ({
                  label:
                    role === "owner" ? "Work Owner" : role.charAt(0).toUpperCase() + role.slice(1),
                  value:
                    ms < 60000 ? `${Math.ceil(ms / 1000)} sec` : `${(ms / 60000).toFixed(1)} min`,
                })),
              ]}
            />
            {snapshot.budget.workerChange && <p>{snapshot.budget.workerChange}</p>}
          </>
        )}
        {record.origin?.kind === "scheduled" && (
          <EntityMetadataCard
            compact
            label="Execution origin"
            className="workflow-scheduled-origin"
            fields={[
              { label: "Origin", value: "Scheduled" },
              { label: "Schedule", value: record.origin.automationName },
              record.baseBranch
                ? { label: "Base branch", value: record.baseBranch, mono: true }
                : false,
            ]}
          />
        )}
        {record.origin?.kind === "chat" && (
          <EntityMetadataCard
            compact
            label="Execution origin"
            className="workflow-scheduled-origin"
            fields={[
              { label: "Origin", value: "Chat" },
              record.baseBranch
                ? { label: "Base branch", value: record.baseBranch, mono: true }
                : false,
            ]}
          />
        )}
        {record.origin?.kind === "chat" && openChat && (
          <AppButton
            variant="quiet"
            type="button"
            onClick={() => record.origin?.kind === "chat" && openChat(record.origin.chatId)}
          >
            Open the chat that started it
          </AppButton>
        )}
        <div className="workflow-player-panels">
          <div className="workflow-player-left">
            <div className="workflow-transport-row">
              <Transport
                icon="play"
                label="Resume workflow"
                disabled={!!snapshot?.budget?.extensionId || !allowed.includes("resume")}
                onClick={() => void command("resume")}
              />
              <Transport
                icon="pause"
                label="Pause workflow"
                disabled={!allowed.includes("pause")}
                onClick={() => void command("pause")}
              />
              <Transport
                icon="stop"
                label="Stop workflow"
                disabled={!canStop}
                onClick={() => setModal({ kind: "stop" })}
              />
              <Transport
                icon="steer"
                label="Steer"
                disabled={!allowed.includes("steer")}
                onClick={() => setModal({ kind: "steer" })}
              />
            </div>
            <MetricClock
              clock={activity.clock}
              record={record}
              live={active && polling && connected && !terminal}
            />
            <Progress accepted={snapshot?.accepted.length} total={record.definition.tasks.length} />
          </div>
          <ActivityStream {...activity} />
        </div>
        {!specView && (
          <>
            {(!snapshot ||
              terminal ||
              record.stopPending ||
              busy === "cancel" ||
              busy === "pause") && (
              <p role="status">
                {busy === "cancel"
                  ? "Stopping workflow…"
                  : record.stopPending
                    ? "Stopping…"
                    : busy === "pause"
                      ? "Pausing…"
                      : (handedBack?.text ?? statusLabel(status ?? record.state))}
              </p>
            )}
            {handedBack && onOpenFactorySpec && !busy && !record.stopPending && (
              <AppButton
                variant="quiet"
                type="button"
                onClick={() => onOpenFactorySpec(handedBack.specId)}
              >
                Open in the Factory
              </AppButton>
            )}
            <ol className="workflow-task-list">
              {record.definition.tasks.map((item, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: Approved task order is immutable.
                <li key={i}>
                  <details
                    data-current={
                      snapshot?.activeTaskIndex === i ||
                      workflowTaskIsCurrent(snapshot?.tasks[i]?.state)
                    }
                  >
                    <summary>
                      <b>{i + 1}</b>
                      <strong>{item.name}</strong>
                      {workflowTaskPlace(item) && <span>{workflowTaskPlace(item)}</span>}
                      <span>{statusLabel(snapshot?.tasks[i]?.state ?? "Unconfirmed")}</span>
                    </summary>
                    <div>
                      <AppButton
                        type="button"
                        onClick={() => setModal({ kind: "configuration", task: i })}
                      >
                        View Configuration
                      </AppButton>
                      {verdictFor(i) && (
                        <AppButton
                          type="button"
                          onClick={() => setModal({ kind: "results", task: i })}
                        >
                          View Results
                        </AppButton>
                      )}
                    </div>
                  </details>
                </li>
              ))}
            </ol>
          </>
        )}
      </section>
      {!specView && (
        <>
          {notices}
          {!!snapshot?.attempts.length && (
            <details>
              <summary>Repair and retry feedback</summary>
              <pre>{snapshot.attempts.join("\n\n")}</pre>
            </details>
          )}
          <details>
            <summary>Workflow details</summary>
            <dl>
              <dt>Provider</dt>
              <dd>{providerLabel}</dd>
              {roles.map((row) => (
                <div key={row.label} className="workflow-review-value">
                  <dt>{row.label}</dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
              <dt>Repository</dt>
              <dd>{record.repository}</dd>
              <dt>Execution worktree</dt>
              <dd>{record.worktree}</dd>
              <dt>Permission approvals</dt>
              <dd>{record.definition.autoApprove ? "Automatic" : "Denied"}</dd>
              <dt>When a limit is reached</dt>
              <dd>{record.definition.askAtLimits ? "Ask its owner" : "The workflow decides"}</dd>
              {[
                ...workflowLimitRows(snapshot, record.definition.tasks),
                ...workflowDeliveryRows(snapshot),
              ].map((row) => (
                <div key={row.label} className="workflow-review-value">
                  <dt>{row.label}</dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
            </dl>
          </details>
          <AcceptedDiff api={api} record={record} connected={connected} />
        </>
      )}
      {active && modal?.kind === "configuration" && task && (
        <WorkflowDialog title={`Task ${index + 1} configuration`} task={task.name} close={close}>
          <h3>Instructions</h3>
          <pre>{task.instructions}</pre>
          <h3>Verification Criteria</h3>
          <pre>{task.verify}</pre>
          <h3>Checks</h3>
          <pre>{task.checks.join("\n") || "No explicit commands"}</pre>
        </WorkflowDialog>
      )}
      {active && modal?.kind === "results" && task && evidence && (
        <WorkflowDialog title={`Task ${index + 1} results`} task={task.name} close={close}>
          <h3>{skippedVerification ? "Task result" : "Verifier verdict"}</h3>
          <strong>{evidence.decision === "accept" ? "Accepted" : "Rejected"}</strong>
          <p>{evidence.reason}</p>
          <h3>{skippedVerification ? "Project checks" : "Reported checks"}</h3>
          {skippedVerification ? (
            evidence.ran?.length ? (
              evidence.ran.map((c) => (
                <section key={c.command}>
                  <code>{c.command}</code>
                  <p>{c.exitCode === 0 && !c.timedOut ? "Passed" : "Failed"}</p>
                </section>
              ))
            ) : (
              <p>No project check configured</p>
            )
          ) : evidence.checks?.length ? (
            evidence.checks.map((c, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: Immutable, ordered evidence may repeat.
              <section key={i}>
                <code>{c.command}</code>
                <p>{c.passed ? "Passed" : "Failed"}</p>
                <pre>{c.evidence}</pre>
              </section>
            ))
          ) : (
            <p>No checks reported</p>
          )}
        </WorkflowDialog>
      )}
      {active && modal?.kind === "stop" && (
        <WorkflowDialog
          title="Stop workflow?"
          close={close}
          footer={
            <>
              <AppButton variant="secondary" type="button" onClick={close}>
                Cancel
              </AppButton>
              <AppButton
                className="destructive"
                type="button"
                disabled={!canStop}
                onClick={() => {
                  close();
                  void command("cancel");
                }}
              >
                Stop workflow
              </AppButton>
            </>
          }
        >
          <p>It cannot be resumed.</p>
        </WorkflowDialog>
      )}
      {active && modal?.kind === "steer" && (
        <WorkflowDialog
          title="Steer workflow"
          close={close}
          footer={
            <>
              <AppButton variant="secondary" type="button" onClick={close}>
                Cancel
              </AppButton>
              <AppButton
                variant="primary"
                type="submit"
                form="workflow-steer"
                disabled={!controllable || !message.trim()}
              >
                Queue guidance
              </AppButton>
            </>
          }
        >
          <form
            id="workflow-steer"
            onSubmit={async (event) => {
              event.preventDefault();
              if (await act({ action: "message", id: record.id, message })) {
                setMessage("");
                close();
              }
            }}
          >
            {actionError && <ErrorNotice message={actionError} />}
            <div>
              <CarbonTextArea
                labelText={<>Guidance for a subsequent turn</>}
                value={message}
                maxLength={65536}
                onChange={(e) => setMessage(e.target.value)}
              />
            </div>
          </form>
        </WorkflowDialog>
      )}
    </section>
  );
}
