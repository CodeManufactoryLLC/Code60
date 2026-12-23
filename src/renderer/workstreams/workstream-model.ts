import {
  type AgentHandle,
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
import type { StripDocument } from "../chat-tab-strip.js";
import { conversationId, workerLabel } from "../chats.js";

/** What a person can open as a tab over a workstream's chat. */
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
        | "subagents"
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
  /** Randomly generated origami handle for subagents; absent for Work Owner. */
  handle?: AgentHandle | undefined;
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

/** A chat with an open card of questions waits on the person, though its agent is not paused. */
const chatState = (chat: OrchestrationChat | undefined): AgentView["state"] =>
  chat?.optionCards?.length ? "waiting" : stateOf(chat?.run);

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
      agents.push({ id: ownerId, label: "Work Owner", state: chatState(owner) });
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
      agents.push({
        id,
        label,
        state: stateOf(run.view),
        ...(run.record.handle ? { handle: run.record.handle } : {}),
        archived: workOver(run, tasks),
      });
    }
    const assistants = members
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((agent) => {
        const chat = assistantChats.find((each) => each.customAgentId === agent.id);
        return { agent, state: chatState(chat), pending: chat?.run?.pending.length ?? 0 } as const;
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

/** Rows a list on Workstream Home shows before Show All. */
export const HOME_ROWS = 5;

/** The rows a list shows: the first few of `first`, or everything once Show All is chosen. */
export function homeRows<T>(first: readonly T[], rest: readonly T[], all: boolean) {
  const rows = all ? [...first, ...rest] : first.slice(0, HOME_ROWS);
  return { rows, hidden: first.length + rest.length - rows.length };
}

/** A task's bar on Home: steps done out of all steps, in numbers and in words. */
export function taskBar(task: Pick<WorkstreamTaskFile, "steps" | "status">) {
  const { done, total } = taskProgress(task);
  const state =
    task.status === "blocked" ? "Blocked" : task.status === "cancelled" ? "Cancelled" : undefined;
  // Without steps there is nothing to count: the bar is empty until the task is done.
  const steps = total
    ? `${done} of ${total} steps done`
    : task.status === "done"
      ? "Done"
      : "No steps";
  return {
    value: total ? done : task.status === "done" ? 1 : 0,
    max: total || 1,
    text: state ? `${state}, ${steps}` : steps,
  };
}

/** A workstream's pull requests as Home groups them; closed holds merged ones too. */
export function splitPulls<T extends Pick<WorkstreamPull, "state">>(pulls: readonly T[]) {
  const open = (pull: T) => pull.state === "open" || pull.state === "queued";
  return { open: pulls.filter(open), closed: pulls.filter((pull) => !open(pull)) };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How many of the workstream's pull requests were merged in the 24 hours before `now`, and that
 * number by the hour. Undefined when one may or may not count: it is merged without a known
 * merge time, and its record changed within those hours. A record never changes before its
 * merge, so an older one was merged earlier.
 */
export function pullStats(
  pulls: readonly Pick<WorkstreamPull, "state" | "mergedAt" | "updatedAt">[],
  now: number,
): { perDay: number; perHour: number } | undefined {
  const since = now - DAY_MS;
  let perDay = 0;
  for (const pull of pulls) {
    if (pull.state !== "merged") continue;
    const merged = pull.mergedAt === undefined ? Number.NaN : Date.parse(pull.mergedAt);
    if (!Number.isNaN(merged)) {
      if (merged > since) perDay += 1;
    } else if (!(Date.parse(pull.updatedAt) <= since)) return undefined;
  }
  return { perDay, perHour: perDay / 24 };
}

/**
 * A stat as Home shows it, or a dash when it is not known. A day's count has one decimal place;
 * the count by the hour has two, so that one merge in a day (0.04) does not read as none.
 */
export const statText = (value: number | undefined, digits: 1 | 2 = 1) =>
  value === undefined ? "-" : value.toFixed(digits);

/** The project's repository as Home names it. */
export const repositoryText = (repository: string) => `github.com/${repository}`;

/** Agents and assistants of a workstream that wait on the person, for Home's links to them. */
export function homeWaiting({ agents, assistants }: Pick<WorkstreamView, "agents" | "assistants">) {
  return [
    ...agents
      .filter(({ state }) => state === "waiting")
      .map(({ id, label }) => ({ kind: "agent" as const, id, label })),
    ...assistants
      .filter(({ agent, state }) => state === "waiting" && !agent.archived)
      .map(({ agent }) => ({ kind: "assistant" as const, id: agent.id, label: agent.name })),
  ];
}

/** A workstream's tasks, files and pull requests open as tabs, in the person's order. */
export interface WorkstreamTabs {
  entries: readonly WorkstreamTab[];
  /** The one that fills the work area, if one does. */
  active: number | null;
}

interface WorkstreamTab {
  id: number;
  item: WorkstreamItem;
}

export const noWorkstreamTabs: WorkstreamTabs = { entries: [], active: null };

export type WorkstreamTabAction =
  | { type: "open"; item: WorkstreamItem }
  /** The new task's form was saved, so its tab becomes that task's. */
  | { type: "added"; item: WorkstreamItem }
  | { type: "select" | "close"; id: number }
  | { type: "move"; id: number; to: number }
  /** The chat takes the work area back; the tabs stay. */
  | { type: "leave" };

/** Ids are negative, so they never meet a session document's id in the one tab strip. */
export function updateWorkstreamTabs(
  state: WorkstreamTabs,
  action: WorkstreamTabAction,
): WorkstreamTabs {
  const { entries } = state;
  switch (action.type) {
    case "open": {
      const key = rowKey(action.item);
      const open = entries.find((tab) => rowKey(tab.item) === key);
      if (open) return open.id === state.active ? state : { ...state, active: open.id };
      const id = Math.min(0, ...entries.map((tab) => tab.id)) - 1;
      return { entries: [...entries, { id, item: action.item }], active: id };
    }
    case "added":
      return entries.some((tab) => tab.item.kind === "new-task")
        ? {
            ...state,
            entries: entries.map((tab) =>
              tab.item.kind === "new-task" ? { ...tab, item: action.item } : tab,
            ),
          }
        : state;
    case "select":
      return state.active !== action.id && entries.some((tab) => tab.id === action.id)
        ? { ...state, active: action.id }
        : state;
    case "close": {
      const index = entries.findIndex((tab) => tab.id === action.id);
      if (index === -1) return state;
      return {
        entries: entries.filter((tab) => tab.id !== action.id),
        active:
          state.active === action.id
            ? (entries[index + 1]?.id ?? entries[index - 1]?.id ?? null)
            : state.active,
      };
    }
    case "move": {
      const index = entries.findIndex((tab) => tab.id === action.id);
      const to = Math.max(0, Math.min(entries.length - 1, action.to));
      if (index === -1 || to === index) return state;
      const next = entries.filter((tab) => tab.id !== action.id);
      next.splice(to, 0, entries[index] as WorkstreamTab);
      return { ...state, entries: next };
    }
    case "leave":
      return state.active === null ? state : { ...state, active: null };
  }
}

/** How a tab names its item; undefined while the workstream does not list it. */
export function workstreamTab(
  summary: WorkstreamSummary,
  item: WorkstreamItem,
): Omit<StripDocument, "id"> | undefined {
  switch (item.kind) {
    case "file":
      return { label: fileName(item.path), title: item.path, icon: "document" };
    case "new-task":
      return { label: "Add task", title: "Add task", icon: "task--complete" };
    case "task": {
      const title = summary.tasks.find(({ task }) => task.id === item.taskId)?.task.title;
      return title === undefined ? undefined : { label: title, title, icon: "task--complete" };
    }
    case "pull": {
      const pull = summary.pullRequests.find(({ number }) => number === item.number);
      return (
        pull && {
          label: `PR ${pull.number}`,
          title: `PR ${pull.number} - ${pull.title}`,
          icon: "source-control",
        }
      );
    }
  }
}
