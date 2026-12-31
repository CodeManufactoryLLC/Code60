import {
  type AgentHandle,
  CAMPAIGN_LIMITS,
  type CampaignFileEntry,
  type CampaignPull,
  type CampaignSummary,
  type CampaignTaskFile,
  type CustomAgentSummary,
  type DesktopRun,
  isFinishedTask,
  type OrchestrationChat,
  taskOwnerLabel,
  taskProgress,
  timeReached,
} from "../../bridge/index.js";
import { monitoredAgents } from "../agent-activity.js";
import type { StripDocument } from "../chat-tab-strip.js";
import { conversationId, workerLabel } from "../chats.js";

/** What a person can open as a campaign tab in the main work area. */
export type CampaignItem =
  | { kind: "home"; campaignId: string }
  | { kind: "task"; campaignId: string; taskId: string }
  | { kind: "new-task"; campaignId: string }
  | { kind: "file"; campaignId: string; path: string }
  | { kind: "pull"; campaignId: string; number: number };

/** What a card can show as chosen. */
export type CampaignRow =
  | { kind: "agent"; campaignId: string; runId: string }
  | { kind: "assistant"; campaignId: string; assistantId: string }
  | CampaignItem;

/** A row as text, to tell what is chosen or open apart from the rest. */
export const rowKey = (row: CampaignRow): string => JSON.stringify(row);

export interface AgentView {
  id: string;
  label: string;
  state: "working" | "waiting" | "idle";
  /** Agents this one dispatched that are at work now; absent for subagents. */
  monitoring?: number;
  /** Randomly generated origami handle for the Work Owner or a subagent. */
  handle?: AgentHandle | undefined;
  /** A subagent whose work is over, listed apart; it comes back when it is given more. */
  archived?: boolean;
  /** The assistant that started this subagent; absent when the Work Owner did. */
  startedBy?: string;
}

interface AssistantView {
  agent: CustomAgentSummary;
  state: AgentView["state"];
  /** Agents its chat dispatched that are at work now. */
  monitoring?: number;
  /** Its chat's conversation, once it has one. */
  chatId?: string;
}

export interface CampaignView {
  summary: CampaignSummary;
  owner: OrchestrationChat | undefined;
  agents: AgentView[];
  /** Its assistants, archived ones included; never a side chat. */
  assistants: AssistantView[];
  /** Its open side chats: chats the person keeps in the campaign for ad hoc work. */
  sideChats: AssistantView[];
  /** Questions and approvals that wait on the person. */
  waiting: number;
  /** Today's agent time is used up. */
  held: boolean;
}

/** The Work Owner of a campaign: its open chat, else its closed one. */
const ownerChat = (chats: readonly OrchestrationChat[], id: string) => {
  const own = chats.filter((chat) => chat.campaign?.id === id);
  return own.find((chat) => !chat.archived) ?? own[0];
};

const stateOf = (view: { status: string; pending: readonly unknown[] } | null | undefined) =>
  view?.pending.length
    ? "waiting"
    : view?.status === "running" || view?.status === "queued"
      ? "working"
      : "idle";

/** A chat with an open card (questions, or an assistant change) waits on the person. */
const chatState = (chat: OrchestrationChat | undefined): AgentView["state"] =>
  chat?.optionCards?.length || chat?.assistantCards?.length ? "waiting" : stateOf(chat?.run);

/** A paused run waits to be resumed, so it is not over. */
const GOING_ON: ReadonlySet<string> = new Set(["queued", "running", "waiting", "paused"]);

/**
 * Whether a subagent's work is over: it was discarded, or it is not at work and every task it is
 * linked to is finished. Its tasks decide and not its status, because a restart of Code60 ends an
 * idle subagent as finished or cancelled in the middle of a task. One without a task is over once
 * it finished or was cancelled. One with a message waiting goes on.
 */
function workOver(run: DesktopRun, tasks: readonly CampaignTaskFile[]): boolean {
  const status = run.view?.status ?? run.record.status;
  if (run.queued?.length || run.view?.pending.length || GOING_ON.has(status)) return false;
  if (run.record.discardedAt !== undefined) return true;
  const own = tasks.filter((task) => task.agents?.some(({ id }) => id === run.record.id));
  return own.length
    ? own.every((task) => isFinishedTask(task.status))
    : status === "finished" || status === "cancelled";
}

/** Each campaign with its agents, preserving the store's fixed campaign order. */
export function campaignViews(
  list: readonly CampaignSummary[],
  chats: readonly OrchestrationChat[],
  runs: readonly DesktopRun[],
  customAgents: readonly CustomAgentSummary[] = [],
): CampaignView[] {
  const byId = new Map(runs.map((run) => [run.record.id, run]));
  const views = list.map((summary) => {
    const owner = ownerChat(chats, summary.id);
    const members = customAgents.filter((agent) => agent.campaign === summary.id);
    const memberIds = new Set(members.map(({ id }) => id));
    const assistantChats = chats.filter(
      ({ customAgentId }) => customAgentId !== undefined && memberIds.has(customAgentId),
    );
    const agents: AgentView[] = [];
    const ownerId = owner && conversationId(owner);
    if (owner && ownerId)
      agents.push({
        id: ownerId,
        label: "Work Owner",
        handle: owner.handle,
        state: chatState(owner),
        monitoring: monitoredAgents(owner, runs),
      });
    // Agents linked to a task are known after a restart, when the chat no longer lists them.
    const tasks = summary.tasks.map(({ task }) => task);
    const linked = tasks.flatMap((task) => task.agents ?? []);
    const workers = [
      ...[...(owner ? [owner] : []), ...assistantChats].flatMap((chat) => chat.workers ?? []),
      ...linked.map((agent) => agent.id),
    ];
    // Who started a subagent: the chat that lists it, else an assistant that owns its task.
    const startedBy = (id: string) => {
      if (owner?.workers?.includes(id)) return undefined;
      const chat = assistantChats.find((each) => each.workers?.includes(id));
      if (chat) return chat.customAgentId;
      const owned = tasks.find(
        (task) => task.owner?.kind === "assistant" && task.agents?.some((agent) => agent.id === id),
      )?.owner?.id;
      return owned && memberIds.has(owned) ? owned : undefined;
    };
    for (const id of new Set(workers)) {
      const run = byId.get(id);
      if (!run) continue;
      const label = linked.find((agent) => agent.id === id)?.label ?? workerLabel(chats, run);
      const by = startedBy(id);
      agents.push({
        id,
        label,
        state: stateOf(run.view),
        ...(run.record.handle ? { handle: run.record.handle } : {}),
        archived: workOver(run, tasks),
        ...(by ? { startedBy: by } : {}),
      });
    }
    const assistants = members
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((agent) => {
        const chat = assistantChats.find((each) => each.customAgentId === agent.id);
        const chatId = chat && conversationId(chat);
        return {
          agent,
          state: chatState(chat),
          monitoring: monitoredAgents(chat, runs),
          pending: chat?.run?.pending.length ?? 0,
          ...(chatId ? { chatId } : {}),
        } as const;
      });
    const approvals =
      assistants.reduce((sum, { pending }) => sum + pending, 0) +
      (owner?.run?.pending.length ?? 0) +
      agents
        .filter(({ id }) => id !== ownerId)
        .reduce((sum, { id }) => sum + (byId.get(id)?.view?.pending.length ?? 0), 0);
    const cards = [...(owner ? [owner] : []), ...assistantChats].reduce(
      (sum, chat) => sum + (chat.optionCards?.length ?? 0) + (chat.assistantCards?.length ?? 0),
      0,
    );
    const kept = assistants.map(({ pending: _, ...assistant }) => assistant);
    return {
      summary,
      owner,
      agents,
      assistants: kept.filter(({ agent }) => agent.kind !== "side"),
      // An archived side chat is listed only in Settings, Archive.
      sideChats: kept.filter(({ agent }) => agent.kind === "side" && !agent.archived),
      waiting:
        summary.questions.length +
        summary.confirmations.length +
        waitingProposals(summary).length +
        cards +
        approvals,
      held: timeReached(summary),
    };
  });
  // Keep every campaign in its fixed position until it is manually archived or deleted.
  return views;
}

/** Where a pull request stands, in a word or two. */
export function pullStatus({ state, checks }: Pick<CampaignPull, "state" | "checks">): string {
  if (state === "merged") return "Merged";
  if (state === "closed") return "Closed";
  if (state === "queued") return "In merge queue";
  if (checks?.state === "failure") return "Checks failed";
  return checks?.state === "pending" ? "Checks running" : "Open";
}

/** A pull request's checks passed and in all; undefined while none are known. */
export function checkCounts({ checks }: Pick<CampaignPull, "checks">) {
  return checks?.total
    ? { passed: Math.max(0, checks.total - checks.failed - checks.pending), total: checks.total }
    : undefined;
}

/** The runs of a campaign's agents that are at work now. */
export const workingRuns = (agents: readonly Pick<AgentView, "id" | "state">[]) =>
  new Set(agents.filter(({ state }) => state === "working").map(({ id }) => id));

/** Whether an agent linked to the task, or to one of its steps, is at work. */
const agentAtWork = (
  task: Pick<CampaignTaskFile, "agents" | "steps">,
  working: ReadonlySet<string>,
) =>
  (task.agents ?? []).some(({ id }) => working.has(id)) ||
  (task.steps ?? []).some(({ agent }) => agent !== undefined && working.has(agent));

/**
 * Whether a task is still being worked on: it is in progress, or an agent linked to it is at
 * work. A finished or blocked task is not, whatever its agents do.
 */
export function taskWorking(
  task: Pick<CampaignTaskFile, "status" | "agents" | "steps">,
  working: ReadonlySet<string>,
): boolean {
  if (task.status === "blocked" || isFinishedTask(task.status)) return false;
  return task.status === "in_progress" || agentAtWork(task, working);
}

/**
 * Whether an agent linked to an unfinished, unblocked task is at work now. A task's status alone
 * says nothing about work that runs: one left in progress after its agent ended is still.
 */
export function taskAgentWorking(
  task: Pick<CampaignTaskFile, "status" | "agents" | "steps">,
  working: ReadonlySet<string>,
): boolean {
  if (task.status === "blocked" || isFinishedTask(task.status)) return false;
  return agentAtWork(task, working);
}

/** Whether a task has progress that is currently idle or blocked rather than actively advancing. */
export function taskPaused(
  task: Pick<CampaignTaskFile, "status">,
  working: boolean,
  hasProgress: boolean,
): boolean {
  return hasProgress && !working && task.status !== "done";
}

/**
 * Whether a pull request is still being worked on: it is open or in the merge queue, and its
 * checks run, the queue holds it, or an agent of its task is at work.
 */
export function pullWorking(
  pull: Pick<CampaignPull, "state" | "checks" | "taskId">,
  tasks: readonly Pick<CampaignTaskFile, "id" | "status" | "agents" | "steps">[],
  working: ReadonlySet<string>,
): boolean {
  if (pull.state !== "open" && pull.state !== "queued") return false;
  if (pull.state === "queued" || pull.checks?.state === "pending") return true;
  const task = pull.taskId === undefined ? undefined : tasks.find(({ id }) => id === pull.taskId);
  return task !== undefined && !isFinishedTask(task.status) && agentAtWork(task, working);
}

/** How long one pulse of a working bar lasts; `$pulse` in campaigns.scss is the same. */
export const PULSE_MS = 1_600;

/**
 * The animation delay that puts a pulse starting at `now` (the page's clock, which CSS
 * animations also count on) in step with one that started when the page opened. Every working
 * bar takes this when it starts to pulse, so all of them rise and fall together.
 */
export const pulseDelay = (now: number) => `${-Math.round(now % PULSE_MS)}ms`;

/** A task's steps as its box shows them: a segment each while they fit, else one bar. */
export function stepMarks(task: Pick<CampaignTaskFile, "steps">) {
  const steps = task.steps ?? [];
  const { done, total } = taskProgress(task);
  const next = steps.find((step) => step.done !== true)?.text;
  return {
    boxes: total <= CAMPAIGN_LIMITS.boxes ? steps : [],
    count: total ? `${done}/${total}` : undefined,
    share: total ? done / total : 0,
    next,
    spoken: total ? `${done} of ${total} steps done${next ? `, next: ${next}` : ""}` : undefined,
  };
}

const RANK = { blocked: 0, in_progress: 1, open: 2, done: 3, cancelled: 4 } as const;
/** Unfinished tasks, what is blocked or under way first, and finished ones apart. */
export function splitTasks(summary: Pick<CampaignSummary, "tasks">) {
  const sorted = summary.tasks
    .map(({ task }) => task)
    .sort((a, b) => RANK[a.status] - RANK[b.status]);
  return {
    open: sorted.filter((task) => !isFinishedTask(task.status)),
    finished: sorted.filter((task) => isFinishedTask(task.status)),
  };
}

/** A view's assistants and, where it has them, its side chats. */
type Members = Pick<CampaignView, "assistants"> & Partial<Pick<CampaignView, "sideChats">>;

/** Whether a Custom Assistant record is one of the campaign's assistants or open side chats. */
export const hasMember = ({ assistants, sideChats = [] }: Members, id: string): boolean =>
  [...assistants, ...sideChats].some(({ agent }) => agent.id === id);

/** Campaigns whose name, a task's title or an assistant's or side chat's name holds the search text. */
export function matchingViews(views: readonly CampaignView[], query: string) {
  const text = query.trim().toLowerCase();
  if (!text) return [...views];
  return views.filter(({ summary, assistants, sideChats }) =>
    [
      summary.title,
      ...summary.tasks.map(({ task }) => task.title),
      ...[...assistants, ...sideChats].map(({ agent }) => agent.name),
    ].some((entry) => entry.toLowerCase().includes(text)),
  );
}

/** The first words of a request, until the Work Owner names the campaign. */
export function provisionalTitle(request: string): string {
  const line = request.trim().split(/\r?\n/, 1)[0]?.replace(/\s+/g, " ").trim() ?? "";
  if (line.length <= 60) return line || "New campaign";
  const cut = line.slice(0, 60);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 20 ? cut.lastIndexOf(" ") : 60)}…`;
}

/**
 * The campaign whose workspace the shown conversation browses in its Workspace tab: the one it
 * is the Work Owner or an assistant of. Workers, project chats and Relay browse none.
 */
export function workspaceCampaign(
  views: readonly (Pick<CampaignView, "summary"> & Members)[],
  chat: Pick<OrchestrationChat, "kind" | "campaign" | "customAgentId"> | undefined,
  workerId: string | undefined,
): CampaignSummary | undefined {
  if (!chat || workerId) return undefined;
  if (chat.kind === "relay") {
    const { customAgentId } = chat;
    return customAgentId
      ? views.find((view) => hasMember(view, customAgentId))?.summary
      : undefined;
  }
  const id = chat.campaign?.id;
  return id ? views.find(({ summary }) => summary.id === id)?.summary : undefined;
}

/** Current ownership wins over a retired worker reference. */
export function workerParent<Chat extends Pick<OrchestrationChat, "workers" | "retiredWorkers">>(
  chats: readonly Chat[],
  workerId: string,
) {
  return (
    chats.find(({ workers }) => workers?.includes(workerId)) ??
    chats.find(({ retiredWorkers }) => retiredWorkers?.includes(workerId))
  );
}

/**
 * The campaign a subagent's chat belongs to, decided in the order Code60's host decides it for
 * the open tool (`workerCampaign` in `host-chat-tools.ts`): the chat that lists it as its worker
 * now; else the first chat that keeps it only as retired, after a restart or a rewind; and only
 * when no chat knows it, the campaign whose task names it. A chat of no campaign that knows it
 * means none, whatever task names it.
 */
export function workerCampaign<View extends Pick<CampaignView, "summary"> & Members>(
  views: readonly View[],
  chats: readonly Pick<
    OrchestrationChat,
    "campaign" | "customAgentId" | "workers" | "retiredWorkers"
  >[],
  workerId: string | undefined,
): View | undefined {
  if (!workerId) return undefined;
  const chat = workerParent(chats, workerId);
  if (chat)
    return views.find(
      (view) =>
        chat.campaign?.id === view.summary.id ||
        (!!chat.customAgentId && hasMember(view, chat.customAgentId)),
    );
  return views.find(({ summary }) =>
    summary.tasks.some(({ task }) => task.agents?.some((agent) => agent.id === workerId)),
  );
}

export const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
/** Tasks have their own tab, so their files are not listed twice. */
export const workspaceEntries = (path: string, entries: readonly CampaignFileEntry[]) =>
  path === "" ? entries.filter((entry) => entry.path !== "tasks") : entries;

/** Who owns the task, for the person; undefined when no agent has taken it. */
export const taskOwnerText = ({ owner }: Pick<CampaignTaskFile, "owner">): string | undefined =>
  owner && taskOwnerLabel(owner);

/** A task's bar on Home: steps done out of all steps, in numbers and in words. */
export function taskBar(task: Pick<CampaignTaskFile, "steps" | "status">) {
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

/** A campaign's pull requests as Home groups them; closed holds merged ones too. */
export function splitPulls<T extends Pick<CampaignPull, "state">>(pulls: readonly T[]) {
  const open = (pull: T) => pull.state === "open" || pull.state === "queued";
  return { open: pulls.filter(open), closed: pulls.filter((pull) => !open(pull)) };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How many of the campaign's pull requests were merged in the 24 hours before `now`, and that
 * number by the hour. Undefined when one may or may not count: it is merged without a known
 * merge time, and its record changed within those hours. A record never changes before its
 * merge, so an older one was merged earlier.
 */
export function pullStats(
  pulls: readonly Pick<CampaignPull, "state" | "mergedAt" | "updatedAt">[],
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

/** A campaign's rule proposals that wait on the person: none while it is archived. */
export const waitingProposals = (summary: Pick<CampaignSummary, "archived" | "ruleProposals">) =>
  summary.archived ? [] : summary.ruleProposals;

/** Agents and assistants of a campaign that wait on the person, for Home's links to them. */
export function homeWaiting({
  agents,
  assistants,
  sideChats = [],
}: Pick<CampaignView, "agents"> & Members) {
  return [
    ...agents
      .filter(({ state }) => state === "waiting")
      .map(({ id, label }) => ({ kind: "agent" as const, id, label })),
    // A side chat opens as an assistant's chat does.
    ...[...assistants, ...sideChats]
      .filter(({ agent, state }) => state === "waiting" && !agent.archived)
      .map(({ agent }) => ({ kind: "assistant" as const, id: agent.id, label: agent.name })),
  ];
}

/** A campaign's open tabs, in the person's order. */
export interface CampaignTabs {
  entries: readonly CampaignTab[];
  /** The one that fills the work area, if one does. */
  active: number | null;
}

interface CampaignTab {
  id: number;
  item: CampaignItem;
}

export const noCampaignTabs: CampaignTabs = { entries: [], active: null };

export type CampaignTabAction =
  | { type: "open"; item: CampaignItem }
  /** A save completed for this particular New task form. */
  | {
      type: "added";
      form: CampaignTab;
      item: Extract<CampaignItem, { kind: "task" }>;
      departed: boolean;
    }
  | { type: "select" | "close"; id: number }
  | { type: "move"; id: number; to: number }
  /** The chat takes the work area back; the tabs stay. */
  | { type: "leave" }
  /** A confirmed departure closes saved tasks, including unreadable ones. */
  | { type: "exit" };

/** Apply a single campaign's action to the window's full, unfiltered lists. */
export function updateWindowCampaignTabs(
  all: Record<string, CampaignTabs>,
  id: string,
  action: CampaignTabAction,
) {
  const before = all[id] ?? noCampaignTabs;
  const after = updateCampaignTabs(before, action);
  return after === before ? all : { ...all, [id]: after };
}

/** Ids are negative, so they never meet a session document's id in the one tab strip. */
export function updateCampaignTabs(state: CampaignTabs, action: CampaignTabAction): CampaignTabs {
  const { entries } = state;
  switch (action.type) {
    case "open": {
      const key = rowKey(action.item);
      const open = entries.find((tab) => rowKey(tab.item) === key);
      if (open) return open.id === state.active ? state : { ...state, active: open.id };
      const id = Math.min(0, ...entries.map((tab) => tab.id)) - 1;
      return { entries: [...entries, { id, item: action.item }], active: id };
    }
    case "added": {
      // A closed form's numeric id can already belong to a different form.
      const { form, departed } = action;
      if (form.item.kind !== "new-task" || !entries.includes(form)) return state;
      // Polling may have made the saved task available for an explicit open already.
      const existing = entries.find(
        ({ item }) =>
          item.kind === "task" &&
          item.campaignId === action.item.campaignId &&
          item.taskId === action.item.taskId,
      );
      if (departed || existing) {
        return {
          entries: entries.filter((tab) => tab !== form),
          active: state.active === form.id ? (existing?.id ?? null) : state.active,
        };
      }
      return {
        ...state,
        entries: entries.map((tab) => (tab === form ? { ...tab, item: action.item } : tab)),
      };
    }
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
      next.splice(to, 0, entries[index] as CampaignTab);
      return { ...state, entries: next };
    }
    case "exit": {
      const kept = entries.filter(({ item }) => item.kind !== "task");
      if (kept.length === entries.length) return state;
      return {
        entries: kept,
        active: kept.some(({ id }) => id === state.active) ? state.active : null,
      };
    }
    case "leave":
      return state.active === null ? state : { ...state, active: null };
  }
}

/** How a tab names its item; undefined while the campaign does not list it. */
export function campaignTab(
  summary: CampaignSummary,
  item: CampaignItem,
): Omit<StripDocument, "id"> | undefined {
  switch (item.kind) {
    case "home":
      return { label: "Campaign Home", title: summary.title, icon: "home" };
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
