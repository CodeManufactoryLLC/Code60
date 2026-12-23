import {
  type CustomAgentSummary,
  type DesktopRun,
  isFinishedTask,
  type OrchestrationChat,
  taskProgress,
  timeReached,
  WORKSTREAM_LIMITS,
  type WorkstreamFileEntry,
  type WorkstreamPull,
  type WorkstreamSummary,
  type WorkstreamTaskFile,
} from "../../bridge/index.js";
import { conversationId, workerLabel } from "../chats.js";

/** What a person can open beside a workstream's chat. */
export type WorkstreamItem =
  | { kind: "task"; workstreamId: string; taskId: string }
  | { kind: "new-task"; workstreamId: string }
  | { kind: "file"; workstreamId: string; path: string }
  | { kind: "pull"; workstreamId: string; number: number };

/** What choosing a row does. Row ids are its JSON, so a path or label never needs parsing. */
export type WorkstreamRow =
  | { kind: "workstream"; workstreamId: string }
  | {
      kind: "group";
      workstreamId: string;
      group:
        | "workspace"
        | "assistants"
        | "archived-assistants"
        | "agents"
        | "archived-agents"
        | "tasks"
        | "pulls"
        | "finished";
    }
  | { kind: "folder"; workstreamId: string; path: string }
  | { kind: "agent"; workstreamId: string; runId: string }
  | { kind: "assistant"; workstreamId: string; assistantId: string }
  | { kind: "archived-assistant"; workstreamId: string; assistantId: string }
  | { kind: "new-assistant"; workstreamId: string }
  | { kind: "unreadable"; workstreamId: string; taskId: string }
  | { kind: "quiet" }
  | { kind: "archive" }
  | { kind: "archived"; workstreamId: string }
  | WorkstreamItem;

export const rowKey = (row: WorkstreamRow): string => JSON.stringify(row);
export const parseRow = (id: string): WorkstreamRow => JSON.parse(id) as WorkstreamRow;

export interface AgentView {
  id: string;
  label: string;
  state: "working" | "waiting" | "idle";
  /** A subagent whose work is over, listed apart; it comes back when it is given more. */
  archived?: boolean;
}

interface AssistantView {
  agent: CustomAgentSummary;
  state: AgentView["state"];
}

export interface WorkstreamView {
  summary: WorkstreamSummary;
  owner: OrchestrationChat | undefined;
  agents: AgentView[];
  assistants: AssistantView[];
  /** Questions and approvals that wait on the person. */
  waiting: number;
  /** Today's agent time is used up. */
  held: boolean;
}

/** The Work Owner of a workstream: its open chat, else its closed one. */
const ownerChat = (chats: readonly OrchestrationChat[], id: string) => {
  const own = chats.filter((chat) => chat.workstream?.id === id);
  return own.find((chat) => !chat.archived) ?? own[0];
};

const stateOf = (view: { status: string; pending: readonly unknown[] } | null | undefined) =>
  view?.pending.length
    ? "waiting"
    : view?.status === "running" || view?.status === "queued"
      ? "working"
      : "idle";

/** A paused run waits to be resumed, so it is not over. */
const GOING_ON: ReadonlySet<string> = new Set(["queued", "running", "waiting", "paused"]);

/**
 * Whether a subagent's work is over: it was discarded, or it is not at work and every task it is
 * linked to is finished. Its tasks decide and not its status, because a restart of Code60 ends an
 * idle subagent as finished or cancelled in the middle of a task. One without a task is over once
 * it finished or was cancelled. One with a message waiting goes on.
 */
function workOver(run: DesktopRun, tasks: readonly WorkstreamTaskFile[]): boolean {
  const status = run.view?.status ?? run.record.status;
  if (run.queued?.length || run.view?.pending.length || GOING_ON.has(status)) return false;
  if (run.record.discardedAt !== undefined) return true;
  const own = tasks.filter((task) => task.agents?.some(({ id }) => id === run.record.id));
  return own.length
    ? own.every((task) => isFinishedTask(task.status))
    : status === "finished" || status === "cancelled";
}

/** Each workstream with its agents, those that need the person first. */
export function workstreamViews(
  list: readonly WorkstreamSummary[],
  chats: readonly OrchestrationChat[],
  runs: readonly DesktopRun[],
  customAgents: readonly CustomAgentSummary[] = [],
): WorkstreamView[] {
  const byId = new Map(runs.map((run) => [run.record.id, run]));
  const views = list.map((summary) => {
    const owner = ownerChat(chats, summary.id);
    const members = customAgents.filter((agent) => agent.workstream === summary.id);
    const memberIds = new Set(members.map(({ id }) => id));
    const assistantChats = chats.filter(
      ({ customAgentId }) => customAgentId !== undefined && memberIds.has(customAgentId),
    );
    const agents: AgentView[] = [];
    const ownerId = owner && conversationId(owner);
    if (owner && ownerId)
      agents.push({ id: ownerId, label: "Work Owner", state: stateOf(owner.run) });
    // Agents linked to a task are known after a restart, when the chat no longer lists them.
    const tasks = summary.tasks.map(({ task }) => task);
    const linked = tasks.flatMap((task) => task.agents ?? []);
    const workers = [
      ...[...(owner ? [owner] : []), ...assistantChats].flatMap((chat) => chat.workers ?? []),
      ...linked.map((agent) => agent.id),
    ];
    for (const id of new Set(workers)) {
      const run = byId.get(id);
      if (!run) continue;
      const label = linked.find((agent) => agent.id === id)?.label ?? workerLabel(chats, run);
      agents.push({ id, label, state: stateOf(run.view), archived: workOver(run, tasks) });
    }
    const assistants = members
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((agent) => {
        const run = assistantChats.find((chat) => chat.customAgentId === agent.id)?.run;
        return { agent, state: stateOf(run), pending: run?.pending.length ?? 0 } as const;
      });
    const approvals =
      assistants.reduce((sum, { pending }) => sum + pending, 0) +
      (owner?.run?.pending.length ?? 0) +
      agents
        .filter(({ id }) => id !== ownerId)
        .reduce((sum, { id }) => sum + (byId.get(id)?.view?.pending.length ?? 0), 0);
    const cards = [...(owner ? [owner] : []), ...assistantChats].reduce(
      (sum, chat) => sum + (chat.optionCards?.length ?? 0),
      0,
    );
    return {
      summary,
      owner,
      agents,
      assistants: assistants.map(({ agent, state }) => ({ agent, state })),
      waiting: summary.questions.length + summary.confirmations.length + cards + approvals,
      held: timeReached(summary),
    };
  });
  // The list arrives most recently changed first; sorting keeps that order within each part.
  return views.sort((a, b) => Number(b.waiting > 0) - Number(a.waiting > 0));
}

/** Where a pull request stands, in a word or two. */
export function pullStatus({ state, checks }: Pick<WorkstreamPull, "state" | "checks">): string {
  if (state === "merged") return "Merged";
  if (state === "closed") return "Closed";
  if (state === "queued") return "In merge queue";
  if (checks?.state === "failure") return "Checks failed";
  return checks?.state === "pending" ? "Checks running" : "Open";
}

/** A task's steps as its row shows them: boxes while they fit, else a count. */
export function stepMarks(task: Pick<WorkstreamTaskFile, "steps">) {
  const steps = task.steps ?? [];
  const { done, total } = taskProgress(task);
  const next = steps.find((step) => step.done !== true)?.text;
  const spoken = total
    ? `${done} of ${total} steps done${next ? `, next: ${next}` : ""}`
    : undefined;
  return {
    boxes: total <= WORKSTREAM_LIMITS.boxes ? steps : [],
    count: total > WORKSTREAM_LIMITS.boxes ? `${done}/${total}` : undefined,
    next,
    spoken,
  };
}

const RANK = { blocked: 0, in_progress: 1, open: 2, done: 3, cancelled: 4 } as const;
/** Unfinished tasks, what is blocked or under way first, and finished ones apart. */
export function splitTasks(summary: Pick<WorkstreamSummary, "tasks">) {
  const sorted = summary.tasks
    .map(({ task }) => task)
    .sort((a, b) => RANK[a.status] - RANK[b.status]);
  return {
    open: sorted.filter((task) => !isFinishedTask(task.status)),
    finished: sorted.filter((task) => isFinishedTask(task.status)),
  };
}

/**
 * Whether nothing in a workstream goes on or waits (REQ-1.5): no unfinished tasks, no agent at
 * work and nothing for the person. What cannot be read is not taken for finished.
 */
export function isQuiet({ summary, agents, assistants, waiting }: WorkstreamView): boolean {
  return (
    waiting === 0 &&
    !summary.problem &&
    !summary.briefing &&
    !summary.reviewing &&
    summary.unreadable.length === 0 &&
    summary.tasks.every(({ task }) => isFinishedTask(task.status)) &&
    [...agents, ...assistants].every(({ state }) => state === "idle")
  );
}

/** Workstreams whose name, a task's title or an assistant's name holds the search text. */
export function matchingViews(views: readonly WorkstreamView[], query: string) {
  const text = query.trim().toLowerCase();
  if (!text) return [...views];
  return views.filter(({ summary, assistants }) =>
    [
      summary.title,
      ...summary.tasks.map(({ task }) => task.title),
      ...assistants.map(({ agent }) => agent.name),
    ].some((entry) => entry.toLowerCase().includes(text)),
  );
}

/** The first words of a request, until the Work Owner names the workstream. */
export function provisionalTitle(request: string): string {
  const line = request.trim().split(/\r?\n/, 1)[0]?.replace(/\s+/g, " ").trim() ?? "";
  if (line.length <= 60) return line || "New workstream";
  const cut = line.slice(0, 60);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 20 ? cut.lastIndexOf(" ") : 60)}…`;
}

export const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
/** Tasks have their own group, so their files are not listed twice. */
export const workspaceEntries = (path: string, entries: readonly WorkstreamFileEntry[]) =>
  path === "" ? entries.filter((entry) => entry.path !== "tasks") : entries;
