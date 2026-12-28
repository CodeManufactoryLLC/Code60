import type {
  AgentHandle,
  AssistantHandle,
  CampaignPull,
  CampaignTaskFile,
} from "../../bridge/index.js";
import { conversationId } from "../chats.js";
import {
  type AgentView,
  type CampaignRow,
  type CampaignView,
  pullWorking,
  rowKey,
  splitPulls,
  splitTasks,
  taskAgentWorking,
  workingRuns,
} from "./campaign-model.js";

/**
 * The name of the assistant every new campaign starts with (`CAMPAIGN_ASSISTANT_SEEDS`). Nothing
 * else in Code60 depends on it: the sidebar only lists it first and gives it its own icon.
 */
export const ORCHESTRATOR_NAME = "Orchestrator";

/** One agent's row in a campaign's accordion, with the subagents it started under it. */
export interface AgentRowModel {
  /** Unique within the campaign; the key its open or closed state is remembered by. */
  key: string;
  kind: "owner" | "orchestrator" | "assistant" | "side" | "subagent";
  /** The Work Owner's run, the assistant's or side chat's id, or the subagent's run. */
  id: string | undefined;
  /** The conversation id opened by this row, when it has one (for kept-tab bolding). */
  chatId?: string | undefined;
  label: string;
  state: AgentView["state"];
  /** Agents it dispatched that are at work now. */
  monitoring: number;
  handle?: AgentHandle | AssistantHandle | undefined;
  /** Its chat has a reply the person has not seen. */
  unread: boolean;
  /** What the campaign's selection names when this row is shown. */
  row: CampaignRow | undefined;
  children: AgentRowModel[];
}

/** What a campaign's accordion lists, in order, under its header. */
export interface AccordionModel {
  /** The Work Owner, which the header stands for; it has no row, and its subagents come first. */
  manager: AgentRowModel;
  assistants: AgentRowModel[];
  /** Its open side chats, by title, each with the subagents it started. */
  sideChats: AgentRowModel[];
  /** Open pull requests; merged and closed ones drop off. */
  pulls: CampaignPull[];
  /** Tasks that are not done or cancelled, what is blocked or under way first. */
  tasks: CampaignTaskFile[];
  /** Whether anything in the campaign has work running now. */
  active: boolean;
}

/** Unread replies by conversation id, as the chat history counts them. */
export type UnreadCounts = Readonly<Record<string, number>>;

const busy = ({ state, monitoring }: Pick<AgentRowModel, "state" | "monitoring">) =>
  state === "working" || monitoring > 0;

/** The rows of one campaign: its Work Owner, its assistants and their subagents, PRs and tasks. */
export function accordionModel(
  view: CampaignView,
  unread: UnreadCounts = {},
  selected?: CampaignRow,
): AccordionModel {
  const { summary, owner, agents, assistants, sideChats } = view;
  const campaignId = summary.id;
  const ownerId = owner && conversationId(owner);
  const ownerView = agents.find(({ id }) => id === ownerId);
  const chosen = selected && rowKey(selected);
  const hasUnread = (id: string | undefined) => !!id && (unread[id] ?? 0) > 0;
  // Archived assistants are listed only in Settings, Archive (REQ-016).
  const listed = assistants.filter(({ agent }) => !agent.archived);
  const listedIds = new Set([...listed, ...sideChats].map(({ agent }) => agent.id));
  const subagent = (agent: AgentView): AgentRowModel => ({
    key: `agent:${agent.id}`,
    kind: "subagent",
    id: agent.id,
    chatId: agent.id,
    label: agent.label,
    state: agent.state,
    monitoring: 0,
    handle: agent.handle,
    unread: false,
    row: { kind: "agent", campaignId, runId: agent.id },
    children: [],
  });
  // A subagent whose work is over drops off, unless it is the one shown now.
  const shownSubagent = (agent: AgentView) =>
    agent.id !== ownerId &&
    (!agent.archived || chosen === rowKey({ kind: "agent", campaignId, runId: agent.id }));
  const workers = agents.filter(shownSubagent);
  // One whose assistant is not listed falls back to the Work Owner, so none is lost.
  const parentOf = ({ startedBy }: AgentView) =>
    startedBy && listedIds.has(startedBy) ? startedBy : undefined;
  const childrenOf = (parent: string | undefined) =>
    workers.filter((agent) => parentOf(agent) === parent).map(subagent);

  const manager: AgentRowModel = {
    key: "owner",
    kind: "owner",
    id: ownerId,
    chatId: ownerId,
    label: "Campaign Manager",
    state: ownerView?.state ?? "idle",
    monitoring: ownerView?.monitoring ?? 0,
    unread: hasUnread(ownerId),
    row: ownerId ? { kind: "agent", campaignId, runId: ownerId } : undefined,
    children: childrenOf(undefined),
  };
  // A side chat's row is an assistant's row with its own key, kind and agent handle; it opens
  // its chat as an assistant's row does.
  const member =
    (side: boolean) =>
    ({ agent, state, monitoring = 0, chatId }: (typeof assistants)[number]): AgentRowModel => ({
      key: `${side ? "side" : "assistant"}:${agent.id}`,
      kind: side ? "side" : agent.name === ORCHESTRATOR_NAME ? "orchestrator" : "assistant",
      id: agent.id,
      chatId,
      label: agent.name,
      state,
      monitoring,
      handle: side ? agent.agentHandle : agent.handle,
      unread: hasUnread(chatId),
      row: { kind: "assistant", campaignId, assistantId: agent.id },
      children: childrenOf(agent.id),
    });
  const rows = listed.map(member(false));
  const sides = sideChats.map(member(true));
  // The Orchestrator first, then the others in the order the view keeps them.
  const ordered = [
    ...rows.filter(({ kind }) => kind === "orchestrator"),
    ...rows.filter(({ kind }) => kind !== "orchestrator"),
  ];

  const pulls = splitPulls(summary.pullRequests).open;
  const tasks = splitTasks(summary).open;
  const atWork = workingRuns(agents);
  const taskFiles = summary.tasks.map(({ task }) => task);
  const everyone = [manager, ...ordered, ...sides].flatMap((row) => [row, ...row.children]);
  const active =
    everyone.some(busy) ||
    pulls.some((pull) => pullWorking(pull, taskFiles, atWork)) ||
    tasks.some((task) => taskAgentWorking(task, atWork));
  return { manager, assistants: ordered, sideChats: sides, pulls, tasks, active };
}

/**
 * The subagents a row lists: all of them while it is open, and while it is closed only ones that
 * wait on the person.
 */
export function shownChildren(
  row: Pick<AgentRowModel, "children">,
  open: boolean,
): AgentRowModel[] {
  if (open) return row.children;
  return row.children.filter((child) => child.state === "waiting");
}
