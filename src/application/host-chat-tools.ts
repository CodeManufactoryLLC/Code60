import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type {
  McpTable,
  OrchestrationProvider,
  OwnerAddress,
  PollKey,
  RecoveryActionResult,
  SequencedEvent,
  StartRequest,
} from "../bridge/index.js";
import {
  type CommsTool,
  formatOwner,
  type IncidentTool,
  isActivityTool,
  isAssistantTool,
  isCampaignHomeTool,
  isCampaignRuleTool,
  isCampaignTool,
  isChatStateTool,
  isCodebaseSearchTool,
  isCommsTool,
  isGithubTool,
  isGithubWriteTool,
  isIncidentTool,
  isKnowledgeTool,
  isMcpControlTool,
  isOptionCardTool,
  isProjectTool,
  isScheduleTool,
  type McpControlTool,
  parseActivityContextArgs,
  parseCommsToolArgs,
  parseGithubWriteTool,
  type Review,
} from "../bridge/index.js";
import {
  ACTIVE_STATUSES,
  agentActor,
  type Config,
  type CoreDeps,
  commandDeps,
  type DispatchOrigin,
  listRuns,
  type Orchestrator,
  PERSON,
  type PromptSender,
  type RunEvent,
  type RunView,
  type SessionResourceFactory,
  stopRun,
  TaskLoop,
  type Workspace,
} from "../core/index.js";
import { diagnosticMessage, samePath } from "../platform/index.js";
import type { AgentCaller } from "./agent-messages.js";
import type { AgentSetup } from "./agent-setup.js";
import type { ApplicationAgents } from "./application-agents.js";
import { runModel } from "./assistant-changes.js";
import { BrowserAutomation } from "./browser-automation.js";
import { CampaignHomeTabs } from "./campaign-home-tabs.js";
import type { CodebaseIndexService } from "./codebase-service.js";
import type { ChatSession } from "./conversation-coordinator.js";
import type { GithubService } from "./github.js";
import type { HostGit } from "./host-git.js";
import type { HostKnowledge } from "./host-knowledge.js";
import type { HostLibrary } from "./host-library.js";
import type { Projects } from "./host-project-state.js";
import type { HostReviews } from "./host-reviews.js";
import { replaceHistory } from "./host-runs.js";
import type { HostSnapshots } from "./host-snapshots.js";
import { type ControlArgs, parseControlArgs, workerTranscriptPage } from "./mcp-control.js";
import type { McpRuntimePorts } from "./mcp-runtime.js";
import { type McpTableRow, readMcpTool } from "./mcp-tables.js";
import { queuedDecisions } from "./option-card-actions.js";
import type { HostCampaigns } from "./plugins/index.js";
import type { ProjectDatabase } from "./projects.js";
import type { ReviewStore } from "./reviews.js";
import type { ScopedPoller } from "./scoped-poller.js";
import { captureTask } from "./task-context.js";

/** Project agents may inspect tool activity, but the payload belongs to the desktop.
 * Project before search and clipping, including raw updates that are not complete JSON. */
function eventDetails(event: RunEvent): string {
  if (event.type === "toolCall") {
    const { toolCallId, title, kind, status, mcp } = event;
    return JSON.stringify({ toolCallId, title, kind, status, mcp });
  }
  if (event.type === "acp") {
    if (event.update === "tool_call" || event.update === "tool_call_update")
      return JSON.stringify({ sessionUpdate: event.update });
    return event.payload + (event.truncated ? `… [truncated; ${event.size} bytes in full]` : "");
  }
  const { runId: _, seq: _seq, at: _at, type: _type, ...details } = event;
  return JSON.stringify(details);
}

function mcpSessionMetrics(events: readonly RunEvent[], now: number) {
  const completed: number[] = [];
  let prompt: { at: number; turn: number } | undefined;
  const statuses: { status: string; at: number }[] = [];
  const buckets = Array<number>(10).fill(0);
  const bucketStart = now - 5 * 60_000;
  for (const event of events) {
    const at = Date.parse(event.at);
    if (!Number.isFinite(at)) continue;
    if (event.type === "prompt") prompt = { at, turn: event.turn };
    else if (event.type === "status") {
      if (!["running", "waiting"].includes(event.status) && prompt && at >= prompt.at) {
        completed.push((at - prompt.at) / 1000);
        prompt = undefined;
      }
      statuses.push({ status: event.status, at });
    }
    // Raw ACP copies and turn-end records would double-count the activity they describe.
    if (
      event.type !== "status" &&
      event.type !== "acp" &&
      event.type !== "sessionState" &&
      event.type !== "turnEnd" &&
      at >= bucketStart &&
      at < now
    ) {
      const index = Math.floor((at - bucketStart) / 30_000);
      if (index >= 0 && index < buckets.length) buckets[index] = (buckets[index] ?? 0) + 1;
    }
  }
  const recent = completed.slice(-6);
  const spans: string[] = [];
  for (let index = 0; index < statuses.length; index++) {
    const current = statuses[index];
    if (!current) continue;
    const start = Math.max(now - 120_000, current.at);
    const end = Math.min(now, statuses[index + 1]?.at ?? now);
    if (end <= start) continue;
    spans.push(`${current.status} ${Math.round((end - start) / 1000)}s`);
  }
  return {
    turnTime: recent.length
      ? `Last ${recent.length} completed turns (seconds): ${recent.map(Math.round).join(", ")}`
      : "Turn time unavailable",
    events5m:
      events.length > 0
        ? `Events in ten 30-second buckets, oldest first: ${buckets.join(", ")}`
        : "Events unavailable",
    last2m: spans.length ? spans.join(", ") : "Unavailable",
  };
}

const pollSourceLabels: Record<PollKey, string> = {
  history: "Run history",
  config: "Agent config",
  configurations: "Commands and prompts",
  worktrees: "Worktrees",
  files: "Files",
};

const timeSetting = (milliseconds: number | null) =>
  milliseconds === null ? "Off" : `${milliseconds / 1000}s`;

/** What a chat's worker-control tools read from the application host that owns them. */
export interface HostChatToolsPorts {
  deps: CoreDeps;
  /** The assistant tools, which a Work Owner calls for its own campaign. */
  assistants(): Pick<ApplicationAgents, "workOwnerAssistantTool">;
  env: Readonly<Record<string, string | undefined>>;
  projects: Projects;
  git: HostGit;
  reviewing: HostReviews;
  library: HostLibrary;
  knowledgeModel: HostKnowledge;
  snapshots: HostSnapshots;
  githubService: GithubService;
  codebase: Pick<CodebaseIndexService, "callTool" | "folder">;
  agentSetup: AgentSetup;
  poller: Pick<ScopedPoller, "snapshot">;
  /** True when the application-owned Relay runtime is present. */
  orchestrationAutoApproval(): boolean;
  orchestration(): OrchestrationProvider;
  config(): Config | undefined;
  readConfig(): Promise<Config>;
  reloadConfig(): Promise<Config>;
  enabledConfig(): Promise<Config>;
  requireEnabled(provider: string): void;
  database(): ProjectDatabase | undefined;
  requireWorkspace(): Workspace;
  /** Checks the chat's worker scope and returns the open workspace. */
  requireScope(scope: string, session: ChatSession): Workspace;
  assertCapacity(
    session: ChatSession,
    action: "dispatch" | "resume",
    ownReservation?: number,
  ): Promise<void>;
  liveView(id: string): RunView | undefined;
  liveBatch(id: string): Orchestrator | undefined;
  taskLoop(store: ReviewStore): TaskLoop | undefined;
  /** Saved events of a run merged with the live window. */
  mergedEvents(
    workspace: Workspace,
    runId: string,
    live?: readonly SequencedEvent[],
  ): Promise<RunEvent[]>;
  startBatch(
    request: StartRequest,
    registerWorkers?: (ids: string[], workspace: Workspace) => void,
    origin?: DispatchOrigin,
  ): Promise<string[]>;
  continueRun(
    workspace: Workspace,
    id: string,
    text: string,
    sender?: PromptSender,
  ): Promise<RecoveryActionResult>;
  saveChat(session: ChatSession): Promise<void>;
  persistChatSoon(session: ChatSession): void;
  /** Serializes and rechecks that the chat is still current. */
  chatExclusive<T>(session: ChatSession, operation: () => Promise<T>): Promise<T>;
  /** Messages between agents, `code60_send` and `code60_reply`, for the connected database. */
  agentMessages(): import("./agent-messages.js").AgentMessages;
  campaigns(): HostCampaigns;
  /** Publishes a new snapshot. */
  changed(): void;
  /** The broker that offers a session a tool server of Code60's own. */
  expose?(): McpRuntimePorts["expose"] | undefined;
}

/** The authenticated MCP tools a project chat uses to dispatch and control its own workers. */
/** The project chat as the writer of a worker's prompt, acting for the person. */
function dispatchSender(session: ChatSession): PromptSender {
  const chatId = session.chatDirectory ? basename(session.chatDirectory) : undefined;
  return { channel: "dispatch", from: agentActor("chat", chatId), onBehalfOf: PERSON };
}

/** The address of a project chat as the owner of what it starts; undefined before its first run. */
function chatOwner(session: ChatSession): OwnerAddress | undefined {
  const runId = session.chat?.runs()[0]?.id ?? session.saved?.runId;
  return runId ? formatOwner({ kind: "chat", runId }) : undefined;
}

/**
 * What a worker this chat starts is told about where it came from. Its usage turns carry the chat's
 * conversation id, the one the chat's own turns record, so a chat's tokens include its workers';
 * the run adds the worker's run and project ids (REQ-2.1, REQ-2.2).
 */
export function dispatchOrigin(
  session: ChatSession,
  /** The rules of the chat's campaign; absent outside a campaign. */
  campaignRules?: () => string | undefined,
): DispatchOrigin {
  const { from, onBehalfOf } = dispatchSender(session);
  const chatId = from.id;
  const owner = chatOwner(session);
  return {
    promptSender: { from, ...(onBehalfOf ? { onBehalfOf } : {}) },
    ...(campaignRules ? { campaignRules } : {}),
    ...(owner ? { ownerAddress: owner } : {}),
    ...(chatId === undefined
      ? {}
      : {
          trace: () => ({ traceId: chatId, chatId }),
          usageAttribution: { surface: "worker", conversationId: chatId },
        }),
  };
}

const OWNER_CHAT = { kind: "owner" } as const;

export class HostChatTools {
  constructor(private readonly ports: HostChatToolsPorts) {}

  /** Agents' opens of the Campaign Home tab in their own chats' Sidecars, which the page takes. */
  readonly campaignHome = new CampaignHomeTabs({
    state: (id) => {
      try {
        const record = this.ports
          .campaigns()
          .records()
          .find((each) => each.id === id);
        return record && (record.archived ? "archived" : "active");
      } catch {
        // No database is connected: Code60 knows no campaign now.
        return undefined;
      }
    },
    changed: () => this.ports.changed(),
    expose: () => this.ports.expose?.(),
  });

  /** The Supervisor's incident tools, attached by the gateway that owns the Debugger. */
  #incidents: { call(name: IncidentTool, args: unknown): Promise<unknown> } | undefined;

  attachIncidents(tools: { call(name: IncidentTool, args: unknown): Promise<unknown> }): void {
    this.#incidents = tools;
  }

  /** A GitHub tool in the scoped project; a change waits for the person's answer in `chat`. */
  private githubTool(
    name: string,
    args: unknown,
    chat: Orchestrator | undefined,
    signal: AbortSignal | undefined,
  ): Promise<unknown> {
    const project = this.ports.projects.current.state.workspace?.dir ?? null;
    if (isGithubTool(name)) return this.ports.githubService.tool(name, args, project, signal);
    if (!isGithubWriteTool(name)) throw new Error(`Unknown GitHub tool ${name}`);
    const write = parseGithubWriteTool(name, args);
    return this.ports.githubService.agentWrite(project, write, async (title) => {
      // Settings → Auto-Approve has a separate switch for these; `allowAll` never covers them.
      if (this.ports.orchestration().githubAutoApproval === true) return true;
      const run = chat?.runs()[0];
      if (!chat || !run || run.stopping || !["running", "waiting"].includes(run.status))
        return "unanswered";
      // Code60 asks, not the agent: the same pending approval the chat shows for providers.
      const answer = await chat.askUser(
        run.id,
        { toolCallId: `code60-github-${randomUUID()}`, title, kind: "other" },
        signal ?? new AbortController().signal,
      );
      return answer === "allow";
    });
  }

  /**
   * `code60_send` and `code60_reply` in the scoped project. Code60 names the caller from its own
   * state; the route table then decides whether the message may go (agent-routes.ts).
   */
  private commsTool(name: CommsTool, args: unknown, caller: AgentCaller): Promise<unknown> {
    const project = this.ports.projects.current.state.workspace?.dir;
    if (!project) throw new Error("Open a project before messaging another conversation");
    const messages = this.ports.agentMessages();
    if (name === "code60_reply") return messages.reply(caller, parseCommsToolArgs(name, args));
    if (name === "code60_send")
      return messages.send(caller, project, parseCommsToolArgs(name, args));
    throw new Error("Only Relay lists campaigns.");
  }

  /**
   * A project tool that Relay or a Custom Assistant called, run in the project scope the
   * gateway resolved from the call's `project` folder. It runs the same checks as a project
   * chat's own call. `owner` is
   * the caller's address as the Relay service knows it (relay or assistant:<id>); `chat` is the
   * caller's conversation, which asks the person to allow a GitHub change.
   */
  async callProjectTool(
    name: string,
    args: unknown,
    chat: Orchestrator | undefined,
    _owner: OwnerAddress,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!isProjectTool(name)) throw new Error(`${name} is not a project tool`);
    if (isGithubTool(name) || isGithubWriteTool(name))
      return this.githubTool(name, args, chat, signal);
    return readMcpTool(name, args, (table) => this.readMcpTable(table));
  }

  async callChatTool(
    name: string,
    args: unknown,
    session: ChatSession,
    signal?: AbortSignal,
  ): Promise<unknown> {
    this.ports.projects.current.state.conversations.assertCurrent(session);
    if (isCampaignTool(name))
      return this.ports.campaigns().tool(name, args, this.campaignScope(session), signal);
    if (isCampaignRuleTool(name))
      return this.ports.campaigns().ruleTool(name, args, this.campaignScope(session));
    if (isCampaignHomeTool(name)) {
      const campaign = session.revoked ? undefined : session.campaign?.id;
      const target = campaign === undefined ? undefined : { campaign, chat: OWNER_CHAT };
      return { result: await this.campaignHome.open(target, args, signal) };
    }
    // The campaign a chat leads comes from the session Code60 keeps, never from the call.
    if (isAssistantTool(name)) {
      const { campaignId } = this.campaignScope(session);
      const run = session.run;
      return this.ports.assistants().workOwnerAssistantTool(campaignId, name, args, {
        provider: run?.agent,
        model: runModel(run?.sessionState),
      });
    }
    if (isCommsTool(name))
      return this.commsTool(name, args, { type: "chat", campaignId: session.campaign?.id });
    if (name === "code60_browser") {
      const run = session.chat?.runs()[0];
      if (
        !run ||
        !session.browserTurn ||
        session.browserTurn !== run.turns ||
        run.stopping ||
        !["running", "waiting"].includes(run.status)
      )
        throw new Error("Browser actions require an active chat request.");
      if (!session.chatDirectory) throw new Error("This chat's browser workspace is unavailable.");
      session.browser ??= new BrowserAutomation(session.chatDirectory, this.ports.env);
      session.browserChat = session.chat;
      return session.browser.call(args, signal);
    }
    if (isCodebaseSearchTool(name)) {
      if (!this.ports.projects.current.state.workspace?.dir)
        throw new Error("Open a Git project before searching the codebase");
      const readiness = await this.ports.git.checkProjectGit(
        this.ports.projects.current.state.workspace.dir,
      );
      if (readiness.status !== "ready") {
        if (readiness.status === "not_repository" || readiness.status === "no_commits") {
          throw new Error(
            `Set up Git to enable vector codebase search. ${readiness.message} Call code60_get_context and code60_setup_git with action 'inspect' to inspect existing files and Git author identity and guide the user through Git setup.`,
          );
        }
        throw new Error(`Set up Git to enable vector codebase search. ${readiness.message}`);
      }
      return this.ports.codebase.callTool(
        "bound",
        name,
        args,
        this.ports.projects.current.state.workspace.dir,
        signal,
      );
    }
    if (isKnowledgeTool(name))
      return this.ports.knowledgeModel.knowledge.call(
        name,
        args,
        this.ports.knowledgeModel.knowledgeCaller(session),
      );
    if (session.campaign && isGithubWriteTool(name)) {
      // The campaign's own limit decides first, so no other setting can go past it.
      const sent = await this.ports
        .campaigns()
        .github(parseGithubWriteTool(name, args), this.campaignScope(session));
      if (sent !== undefined) return sent;
    }
    if (isGithubTool(name) || isGithubWriteTool(name))
      return this.githubTool(name, args, session.chat, signal);
    if (isIncidentTool(name)) {
      if (!this.#incidents) throw new Error("Incident tools are unavailable");
      return this.#incidents.call(name, args);
    }
    if (isScheduleTool(name)) {
      if (!session.schedules) throw new Error("Schedules are unavailable in this chat");
      const result = await session.schedules.call(name, args, {
        taskId: session.taskId,
        now: this.ports.deps.clock.now(),
      });
      this.ports.changed();
      return result;
    }
    if (isChatStateTool(name)) {
      if (!session.workingState) throw new Error("Working state is unavailable in this chat");
      // Undo of a request drops what was recorded since it, so each change names that request.
      return session.workingState.record(args, session.checkpoints?.undoTarget?.id);
    }
    if (isOptionCardTool(name)) {
      if (!session.workingState) throw new Error("Questions are unavailable in this chat");
      const result = await session.workingState.ask(
        args,
        session.checkpoints?.undoTarget?.id,
        (cardId) => queuedDecisions(session.queue).has(cardId),
      );
      this.ports.changed();
      return result;
    }
    if (isActivityTool(name)) {
      const run = session.chat?.runs()[0];
      if (!run || run.stopping || !["running", "waiting"].includes(run.status))
        session.activity.invalidate();
      if (name === "code60_get_activity_context") {
        parseActivityContextArgs(args);
        return session.activity.context();
      }
      return session.activity.report(args);
    }
    const done =
      name === "code60_dispatch_agent"
        ? session.activity.beginOperation("dispatching")
        : name === "code60_send_agent"
          ? session.activity.beginOperation("sending")
          : () => {};
    try {
      return await (isMcpControlTool(name)
        ? this.controlTool(name, args, session)
        : readMcpTool(name, args, (table) => this.readMcpTable(table)));
    } finally {
      done();
    }
  }

  /** The chat's own campaign, from the session Code60 keeps. */
  private campaignScope(session: ChatSession) {
    const project = this.ports.projects.current.state.workspace?.dir;
    if (!project || !session.campaign || session.revoked)
      throw new Error("Only a campaign's Work Owner can use this tool.");
    return {
      project,
      epoch: this.ports.projects.databaseEpoch,
      campaignId: session.campaign.id,
    };
  }

  /**
   * The campaign rules a chat's worker leads its turns with once it is resumed or handed off:
   * its Work Owner's campaign's, and none for any other chat's worker (REQ-012).
   */
  workerCampaignRules(id: string): { campaignRules?: () => string | undefined } {
    const campaign = this.workerCampaign(id);
    if (campaign === undefined) return {};
    return { campaignRules: () => this.ports.campaigns().rulesText(campaign) };
  }

  /**
   * The Campaign Home tool for this project's subagents: offered to a run only while it belongs
   * to a campaign, and it opens the tab of that run's own chat.
   */
  workerHomeResources(): SessionResourceFactory | undefined {
    const { projects } = this.ports;
    const owner = projects.current;
    return this.campaignHome.resources((runId) => {
      // A revoked chat's Work Owner is refused the tool, and so are that chat's subagents.
      const campaign = projects.run(owner, () => this.workerCampaign(runId, true));
      return campaign === undefined ? undefined : { campaign, chat: { kind: "worker", id: runId } };
    });
  }

  /**
   * The campaign a worker of this project belongs to, if any. With `current`, none for a worker
   * whose chat is revoked.
   */
  private workerCampaign(id: string, current = false): string | undefined {
    const conversations = this.ports.projects.current.state.conversations;
    const worker = conversations.worker(id);
    // The chat that dispatched it, or the one that took its place after a restart or rewind,
    // which keeps its workers as retired ones.
    const session =
      (worker &&
        conversations.sessions.find((each) => each.chatGeneration === worker.generation)) ??
      conversations.sessions.find((each) => each.retiredWorkers.has(id));
    // Else the campaign whose task it was dispatched for.
    const project = this.ports.projects.current.state.workspace?.dir;
    if (current && session?.revoked) return undefined;
    return session
      ? session.campaign?.id
      : project === undefined
        ? undefined
        : this.ports.campaigns().campaignOfAgent(project, id);
  }

  /** A Work Owner's campaign rules, read at each turn of its subagents (REQ-012). */
  private campaignRules(session: ChatSession): (() => string | undefined) | undefined {
    const campaign = session.campaign?.id;
    if (campaign === undefined) return undefined;
    return () => this.ports.campaigns().rulesText(campaign);
  }

  /** Refuses a new agent turn once a campaign has used its time for today. */
  private requireTime(session: ChatSession): void {
    if (session.campaign) this.ports.campaigns().requireTime(this.campaignScope(session));
  }

  /** Stops every live worker the chat started. */
  async stopWorkers(session: ChatSession): Promise<void> {
    const { workers } = this.ports.projects.current.state.conversations;
    const batches = [...workers]
      .filter(([, worker]) => worker.generation === session.chatGeneration)
      .map(([id]) => this.ports.liveBatch(id));
    await Promise.all(batches.map((batch) => batch?.shutdown()));
  }

  private async readMcpTable(table: McpTable): Promise<readonly McpTableRow[]> {
    if (table === "sessions" || table === "messages" || table === "events") {
      const workspace = this.ports.projects.current.state.workspace;
      if (!workspace) return [];
      // The chat's own project, as its project view lists its runs.
      const runs = this.ports.snapshots.projectSnapshot(false).runs.filter((run) => !run.relay);
      const events: [string, RunEvent[]][] = [];
      const live = [...this.ports.projects.current.state.events];
      // Limit filesystem concurrency just as the UI transcript reader does.
      for (let offset = 0; offset < runs.length; offset += 4) {
        events.push(
          ...(await Promise.all(
            runs
              .slice(offset, offset + 4)
              .map(
                async (run): Promise<[string, RunEvent[]]> => [
                  run.record.id,
                  await this.ports.mergedEvents(workspace, run.record.id, live),
                ],
              ),
          )),
        );
      }
      if (this.ports.projects.current.state.workspace !== workspace)
        throw new Error("Code60 project changed; retry the table read");
      const eventsByRun = new Map(events);
      if (table === "events") {
        return runs.flatMap(({ record }) =>
          (eventsByRun.get(record.id) ?? []).map((event, index) => {
            const { at, type } = event;
            return {
              id: `${record.id}:${index}`,
              at,
              agent: record.agent,
              session: record.id,
              type,
              status:
                event.type === "status" || event.type === "toolCall" || event.type === "scriptCall"
                  ? event.status
                  : event.type === "permission"
                    ? event.decision
                    : event.type === "turnEnd"
                      ? event.stopReason
                      : "",
              update: event.type === "acp" ? event.update : "",
              kind: "kind" in event ? (event.kind ?? "") : "",
              toolCallId: "toolCallId" in event ? (event.toolCallId ?? "") : "",
              details: eventDetails(event),
              ...(event.type === "acp" ? { size: event.size } : {}),
            };
          }),
        );
      }
      if (table === "messages") {
        const rows: McpTableRow[] = [];
        for (const run of runs) {
          let open: McpTableRow | undefined;
          for (const [index, event] of (eventsByRun.get(run.record.id) ?? []).entries()) {
            if (event.type === "message" || event.type === "thought") {
              const kind = event.type === "message" ? "Message" : "Thought";
              if (open?.kind === kind) {
                open.text = `${String(open.text)}${event.text}`;
              } else {
                open = {
                  id: `${run.record.id}:${index}`,
                  at: event.at,
                  agent: run.record.agent,
                  session: run.record.id.slice(-6),
                  kind,
                  text: event.text,
                };
                rows.push(open);
              }
              continue;
            }
            open = undefined;
            if (event.type === "prompt") {
              rows.push({
                id: `${run.record.id}:${index}`,
                at: event.at,
                agent: run.record.agent,
                session: run.record.id.slice(-6),
                kind: "Prompt",
                text: event.text,
              });
            }
          }
        }
        return rows.toSorted((a, b) => String(b.at).localeCompare(String(a.at)));
      }
      return runs.map((run) => {
        const view = run.view;
        return {
          agent: run.record.agent,
          status: view?.status ?? run.record.status,
          turns: view?.turns ?? run.record.turns,
          approvals: view?.pending.length ?? 0,
          id: run.record.id,
          shortId: run.record.id.slice(-6),
          pid: run.record.agentPid ?? null,
          branch: run.record.branch ?? "none",
          startedAt: run.record.startedAt,
          discarded: run.record.discardedAt !== undefined,
          ...mcpSessionMetrics(
            eventsByRun.get(run.record.id) ?? [],
            this.ports.deps.clock.now().getTime(),
          ),
        };
      });
    }
    if (table === "worktrees") {
      const listing = this.ports.projects.current.state.worktrees;
      if (this.ports.projects.current.state.workspace && !listing)
        throw new Error(
          "Worktrees have not been loaded. Refresh the Worktrees table in Code60 first.",
        );
      if (!listing?.repository) return [];
      return listing.worktrees.map((worktree) => ({
        path: worktree.path,
        branch: worktree.branch ?? "Detached HEAD",
        createdAt: worktree.createdAt ?? "Unknown",
        repository: listing.repository ?? "",
        sizeBytes: worktree.sizeBytes,
      }));
    }
    return this.ports.poller.snapshot().sources.flatMap((source) => {
      const settings = `${timeSetting(source.setting.intervalMs)} and ${timeSetting(source.setting.idleIntervalMs)}`;
      const latest = source.history.at(-1);
      const sourceRow: McpTableRow = {
        rowType: "source",
        source: pollSourceLabels[source.key],
        status: source.status.charAt(0).toUpperCase() + source.status.slice(1),
        effectiveInterval: timeSetting(source.effectiveIntervalMs),
        settings,
        lastAttempt: source.polledAt ?? "Never",
        lastSuccess: source.succeededAt ?? "Never",
        nextPoll: source.nextAt ?? "Not scheduled",
        failures: source.failures,
        lastResult: latest
          ? `${latest.ok ? "Success" : "Failed"}, ${latest.trigger}, ${latest.durationMs} ms`
          : "None yet",
        recentDurationMs: latest?.durationMs ?? null,
      };
      const resultRows = source.history.toReversed().map(
        (result): McpTableRow => ({
          rowType: "result",
          source: pollSourceLabels[source.key],
          status: result.ok ? "Success" : "Failed",
          trigger: result.trigger,
          at: result.at,
          durationMs: result.durationMs,
          error: result.error ?? "",
        }),
      );
      return [sourceRow, ...resultRows];
    });
  }

  /** Orchestrated workers keep their live orchestration approval policy through restore and handoff. */
  workerOverrides(id: string) {
    return this.ports.projects.current.state.conversations.worker(id)
      ? { orchestrationAutoApproval: this.ports.orchestrationAutoApproval }
      : undefined;
  }

  private workerInfo(id: string) {
    const worker = this.ports.projects.current.state.conversations.worker(id);
    const listed = this.ports.projects.current.state.history.find((run) => run.record.id === id);
    const view = this.ports.liveView(id);
    const status = view?.status ?? listed?.record.status ?? "queued";
    const live = view !== undefined && ACTIVE_STATUSES.has(status) && !view.stopping;
    const agentAlive = listed?.agentAlive === true;
    const discarded = listed?.record.discardedAt !== undefined;
    const canPrompt =
      listed?.record.base !== null &&
      this.ports.projects.current.state.gitState?.status === "ready";
    const actions = live
      ? status === "idle"
        ? canPrompt
          ? ["send", "finish", "stop"]
          : ["finish", "stop"]
        : status === "queued"
          ? ["stop"]
          : ["cancel", "stop"]
      : view?.stopping
        ? []
        : agentAlive
          ? ["stop"]
          : discarded || !canPrompt
            ? []
            : ["resume"];
    const reason = view?.reason ?? listed?.record.reason;
    const stopReason = view?.lastStopReason ?? listed?.record.lastStopReason;
    return {
      runId: id,
      provider: worker?.provider || listed?.record.agent || "",
      status,
      ...(reason === undefined ? {} : { reason }),
      turns: view?.turns ?? listed?.record.turns ?? 0,
      ...(stopReason === undefined ? {} : { lastStopReason: stopReason }),
      stopping: view?.stopping === true,
      branch: listed?.record.branch ?? view?.branch ?? null,
      worktree: listed?.record.worktree ?? view?.worktree ?? "",
      startedAt: listed?.record.startedAt ?? null,
      agentAlive,
      discarded,
      actions,
    };
  }

  private controlTool(name: McpControlTool, args: unknown, session: ChatSession): Promise<unknown> {
    switch (name) {
      case "code60_create_command": {
        const request = parseControlArgs(name, args);
        return this.ports.chatExclusive(session, async () =>
          this.ports.library.storeCommand(request),
        );
      }
      case "code60_read_review":
      case "code60_address_feedback": {
        const request = parseControlArgs(name, args);
        return this.ports.chatExclusive(session, async () => {
          const store = this.ports.reviewing.reviewStore(this.ports.requireWorkspace().dir);
          const review = store.get(request.reviewId);
          if (review.chatId !== session.chat?.runs()[0]?.id)
            throw new Error("This review is not attached to this conversation");
          if ("scope" in request) {
            this.ports.requireScope(request.scope, session);
            await store.mutate(review.id, (review) => {
              const comment = review.comments.find(
                (comment) => comment.id === request.commentId && comment.state === "sent",
              );
              if (!comment) throw new Error("Unknown sent feedback");
              comment.addressed = request.note;
            });
            this.ports.changed();
          }
          const current = store.get(review.id);
          const sent = current.comments.filter((comment) => comment.state !== "draft");
          const latest = current.revisions.at(-1);
          return {
            id: current.id,
            title: current.title,
            workers: current.workers,
            comments: sent.slice(-100),
            revisions: current.revisions.map(({ id, at }) => ({ id, at })),
            latest: latest
              ? {
                  id: latest.id,
                  at: latest.at,
                  errors: latest.errors,
                  files: latest.files.slice(0, 200),
                }
              : null,
            truncated: sent.length > 100 || (latest?.files.length ?? 0) > 200,
          };
        });
      }
      case "code60_get_context":
        parseControlArgs(name, args);
        return this.ports.chatExclusive(session, async () => {
          const config = this.ports.config() ?? (await this.ports.readConfig());
          const workspace = this.ports.projects.current.state.workspace;
          return {
            project: workspace?.dir ?? null,
            scope: workspace ? session.workerScope : null,
            gitRepository: workspace ? workspace.repo !== null : null,
            gitReadiness: workspace ? await this.ports.git.checkProjectGit(workspace.dir) : null,
            folder: workspace?.repo ? await this.ports.codebase.folder(workspace.dir) : null,
            providers: this.ports.agentSetup.complete ? this.ports.agentSetup.enabled : [],
            defaultProvider: session.workerProvider(this.ports.orchestration().provider),
            turnTimeout: config.turnTimeout,
            maxParallel: config.maxParallel,
            liveWorkers: this.ports.projects.current.state.conversations.liveWorkerCount(session),
            updatesPaused: session.updatesPaused,
            activeReviewId: session.reviewTask?.reviewId ?? null,
            knowledge: this.ports.knowledgeModel.knowledgeHint(session),
          };
        });
      case "code60_setup_git":
        return this.setupProjectGit(parseControlArgs(name, args), session);
      case "code60_dispatch_agent":
        return this.dispatchWorker(parseControlArgs(name, args), session);
      case "code60_list_agents":
        parseControlArgs(name, args);
        return this.ports.chatExclusive(session, async () => {
          const directory = this.ports.projects.current.state.workspace?.dir;
          return {
            project: directory ?? null,
            workers: this.ports.projects.current.state.conversations
              .ownedWorkerIds(session, directory)
              .reverse()
              .map((id) => this.workerInfo(id)),
          };
        });
      case "code60_read_agent": {
        const request = parseControlArgs(name, args);
        return this.ports.chatExclusive(session, async () => {
          this.ports.projects.current.state.conversations.ownedWorker(request.runId, session);
          const workspace = this.ports.requireWorkspace();
          const page = workerTranscriptPage(
            await this.ports.mergedEvents(workspace, request.runId),
            request,
          );
          if (page.nextCursor === null)
            this.ports.projects.current.state.conversations.heard(session, request.runId);
          return { worker: this.workerInfo(request.runId), ...page };
        });
      }
      default:
        return this.controlWorker(name, parseControlArgs(name, args), session);
    }
  }

  private async setupProjectGit(
    request: ControlArgs<"code60_setup_git">,
    session: ChatSession,
  ): Promise<unknown> {
    const { project, readiness, excludedDbPaths } = await this.ports.chatExclusive(
      session,
      async () => {
        const workspace = this.ports.requireScope(request.scope, session);
        const state = await this.ports.git.checkProjectGit(workspace.dir);
        const database = this.ports.database()?.path;
        return {
          project: workspace.dir,
          readiness: state,
          excludedDbPaths: database
            ? [database, `${database}-wal`, `${database}-shm`, `${database}-journal`]
            : [],
        };
      },
    );
    if (readiness.status === "ready") {
      return request.action === "inspect"
        ? {
            project,
            readiness,
            alreadyReady: true,
            files: [],
            totalFiles: 0,
            truncated: false,
            excluded: [],
          }
        : {
            project,
            readiness,
            alreadyReady: true,
            note: "Git repository is already ready with an initial commit.",
          };
    }
    if (!["not_repository", "no_commits"].includes(readiness.status)) {
      if (request.action === "inspect") {
        return {
          project,
          readiness,
          alreadyReady: false,
          files: [],
          totalFiles: 0,
          truncated: false,
          excluded: [],
        };
      }
      throw new Error(readiness.message);
    }
    const gitOps = this.ports.deps.git.setup;
    if (!gitOps) throw new Error("Guided Git setup is unavailable");
    if (request.action === "inspect") {
      const preview = await gitOps.preview(project, undefined, excludedDbPaths);
      return {
        project,
        readiness: preview.readiness,
        alreadyReady: false,
        files: preview.files.slice(0, 200).map(({ path, size }) => ({ path, size })),
        totalFiles: preview.files.length,
        truncated: preview.files.length > 200,
        excluded: preview.excluded.slice(0, 50),
        author: preview.author,
        defaultBranch: preview.defaultBranch ?? "main",
      };
    }
    return this.ports.git.gitWork(project, async () => {
      this.ports.projects.current.state.conversations.assertCurrent(session);
      this.ports.requireScope(request.scope, session);
      const preview = await gitOps.preview(project, undefined, excludedDbPaths);
      const excludeMatchers = (request.excludePaths ?? [])
        .map((entry) => entry.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, ""))
        .filter(Boolean);
      const isExcluded = (filePath: string) => {
        const normalized = filePath.replaceAll("\\", "/").replace(/^\.\//, "");
        return excludeMatchers.some(
          (pattern) => normalized === pattern || normalized.startsWith(`${pattern}/`),
        );
      };
      const filesToCommit = request.commitEmpty
        ? []
        : preview.files.filter((file) => !isExcluded(file.path));
      const authorName = request.authorName ?? (preview.author.name || "Code60");
      const authorEmail = request.authorEmail ?? (preview.author.email || "code60@local");
      const overrideAuthor = Boolean(request.authorName || request.authorEmail);
      const requestedScope = request.saveIdentity ?? "local";
      let identityScope: "local" | "global" = requestedScope;
      let identityWarning: string | undefined;
      await gitOps.initialize(project, undefined, { defaultBranch: request.defaultBranch });
      await gitOps.commit(
        project,
        filesToCommit,
        { name: authorName, email: authorEmail },
        undefined,
        {
          commitMessage: request.commitMessage,
          saveIdentity: requestedScope,
          overrideAuthor,
          onIdentityFallback: (reason) => {
            identityScope = "local";
            identityWarning = `Could not save global Git identity (${reason}); saved in this repository instead.`;
          },
        },
      );
      const latest = await gitOps.readiness(project);
      return {
        project,
        readiness: latest,
        alreadyReady: false,
        committedFiles: filesToCommit.length,
        commitEmpty: filesToCommit.length === 0,
        excludedCount: preview.files.length - filesToCommit.length,
        author: { name: authorName, email: authorEmail },
        identityScope,
        ...(identityWarning ? { identityWarning } : {}),
      };
    });
  }

  private dispatchWorker(
    request: ControlArgs<"code60_dispatch_agent">,
    session: ChatSession,
  ): Promise<unknown> {
    const { requestId, ...settings } = request;
    const key = JSON.stringify(settings);
    return this.ports.projects.current.state.conversations.deduplicate(
      session,
      requestId,
      key,
      () => {
        // A worker slot is reserved before the chat's queue, so concurrent dispatches cannot
        // overshoot capacity while they wait their turn.
        let reserved = 1;
        this.ports.requireScope(request.scope, session);
        this.requireTime(session);
        if (request.campaignTask !== undefined)
          this.ports.campaigns().requireTask(this.campaignScope(session), request.campaignTask);
        this.ports.projects.current.state.conversations.assertCapacity(
          session,
          this.ports.config()?.maxParallel ?? 4,
          "dispatch",
        );
        session.reservations++;
        return this.ports
          .chatExclusive(session, async () => {
            this.ports.requireScope(request.scope, session);
            // A turn Code60 started (a merged pull request, say) carries no task of its own.
            // Its workers join the chat's latest task, so a Work Owner can keep work moving
            // while the person is away.
            const latest = session.tasks.findLast(
              (task) => task.project === (this.ports.projects.current.state.workspace?.dir ?? null),
            );
            if (!session.taskId && latest) session.taskId = latest.id;
            if (!session.taskId) {
              const task = captureTask(
                session.reviewTask?.title ?? request.prompt,
                session.reviewTask?.turn ?? 0,
                this.ports.projects.current.state.workspace?.dir ?? null,
              );
              session.tasks.push(task);
              session.taskId = task.id;
              await this.ports.saveChat(session);
            }
            await this.ports.git.requireGitRun();
            const workspace = this.ports.requireWorkspace();
            const config = await this.ports.reloadConfig();
            // After a fallback the chat's own provider, so its workers do not retry the one that
            // could not connect.
            const provider =
              request.provider ?? session.workerProvider(this.ports.orchestration().provider);
            this.ports.requireEnabled(provider ?? "");
            if (!provider || !Object.hasOwn(config.agents, provider))
              throw new Error(
                `Unknown provider '${provider}' (configured: ${Object.keys(config.agents).join(", ")})`,
              );
            await this.ports.assertCapacity(session, "dispatch", reserved);
            const reviewStore = this.ports.projects.current.state.reviews;
            let review: Review | undefined;
            if (reviewStore) {
              // A campaign's subagents keep their changes on their own branches.
              const exploratory = request.exploratory === true || session.campaign !== undefined;
              // An exploratory worker starts a review of its own unless it names an exploratory one,
              // so it never joins, or holds back, the merge of the request's other workers.
              const id =
                request.reviewId ?? (exploratory ? undefined : session.reviewTask?.reviewId);
              if (id) {
                review = reviewStore.get(id);
                if (!session.writableReviews.has(id))
                  throw new Error(
                    "Earlier saved changes are read-only. Start a new request instead.",
                  );
                if (review.chatId !== session.chat?.runs()[0]?.id)
                  throw new Error("This review belongs to another conversation");
                if ((review.exploratory === true) !== exploratory)
                  throw new Error(
                    exploratory
                      ? "This review is merged into the project. Omit reviewId to start an exploratory worker."
                      : "This review is exploratory. Pass exploratory: true to add a worker to it.",
                  );
              } else {
                review = await reviewStore.create(
                  session.chat?.runs()[0]?.id ?? null,
                  session.reviewTask?.turn ?? 0,
                  session.reviewTask?.title ?? request.prompt,
                  undefined,
                  exploratory,
                );
                session.writableReviews.add(review.id);
              }
              if (!exploratory)
                session.reviewTask = {
                  title: review.title,
                  turn: review.turn,
                  reviewId: review.id,
                };
              const task = session.tasks.find((task) => task.id === session.taskId);
              if (task) {
                task.reviewId = review.id;
                await this.ports.saveChat(session);
              }
            }
            const loop = reviewStore && this.ports.taskLoop(reviewStore);
            const base =
              request.base ??
              (review &&
              loop &&
              workspace.repo &&
              (await samePath(workspace.dir, workspace.repo.topLevel))
                ? // Capture between merges, so the snapshot never sees a half-written one.
                  await TaskLoop.coordinate([loop.project], () => loop.baseline(review.id))
                : undefined);
            const ids = await this.ports.startBatch(
              {
                agents: [provider],
                allow: [],
                allowAll: this.ports.orchestration().allowAll,
                prompt: request.prompt,
                ...(base === undefined ? {} : { base }),
                ...(request.turnTimeout === undefined ? {} : { turnTimeout: request.turnTimeout }),
              },
              (started, target) => {
                // Registration transfers the reservation to the live worker. Saving the
                // chat and review below can take time while other dispatches check capacity.
                session.reservations -= reserved;
                reserved = 0;
                for (const id of started) {
                  this.ports.projects.current.state.conversations.register(
                    id,
                    session,
                    target.dir,
                    provider,
                    request.label,
                  );
                }
              },
              dispatchOrigin(session, this.campaignRules(session)),
            );
            const [runId] = ids;
            if (runId === undefined || workspace !== this.ports.projects.current.state.workspace)
              throw new Error("Worker launch did not complete in the current project");
            try {
              await this.ports.saveChat(session);
            } catch {
              this.ports.projects.current.state.warnings.push(
                "The worker started, but its task context could not be saved. Inspect it before continuing; do not dispatch it again.",
              );
            }
            if (reviewStore && review) {
              try {
                await reviewStore.addWorker(
                  review.id,
                  runId,
                  request.label ?? `${provider} ${review.workers.length + 1}`,
                );
                this.ports.reviewing.scheduleReviewCapture(review.id);
              } catch (cause) {
                this.ports.projects.current.state.warnings.push(
                  `Worker ${runId} started, but review association failed: ${diagnosticMessage(cause)}. Open its review from Sessions; do not dispatch it again.`,
                );
              }
              this.ports.changed();
            }
            return {
              ...this.workerInfo(runId),
              reviewId: review?.id ?? null,
              ...(review?.exploratory
                ? {
                    exploratory: true,
                    integration:
                      "Never merged into the project. Its changes stay in its worktree; read them from its transcript or the review.",
                  }
                : {}),
              note: "The worker is running. Code60 sends an automatic update when its turn ends.",
            };
          })
          .finally(() => {
            session.reservations -= reserved;
          })
          .then(async (result) => {
            const task = request.campaignTask;
            if (task === undefined) return result;
            // Not inside the chat's queue, which the database write needs.
            try {
              await this.ports.campaigns().linkAgent(this.campaignScope(session), task, {
                id: result.runId,
                label: request.label,
              });
            } catch (cause) {
              return {
                ...result,
                note: `${result.note} It could not be linked to task ${task}: ${diagnosticMessage(cause)}. Do not dispatch it again.`,
              };
            }
            return result;
          });
      },
    );
  }

  private controlWorker(
    name: Exclude<
      McpControlTool,
      | "code60_create_command"
      | "code60_get_context"
      | "code60_setup_git"
      | "code60_dispatch_agent"
      | "code60_list_agents"
      | "code60_read_agent"
      | "code60_read_review"
      | "code60_address_feedback"
    >,
    request: { scope: string; runId: string; prompt?: string },
    session: ChatSession,
  ): Promise<unknown> {
    return this.ports.chatExclusive(session, async () => {
      if (name === "code60_send_agent" || name === "code60_resume_agent") this.requireTime(session);
      const workspace = this.ports.requireScope(request.scope, session);
      let worker = this.ports.projects.current.state.conversations.ownedWorker(
        request.runId,
        session,
      );
      const id = request.runId;
      // Acting on a worker answers what its waiting result would ask the chat to decide.
      this.ports.projects.current.state.conversations.heard(session, id);
      const batch = this.ports.liveBatch(id);
      const view = batch?.runs().find((run) => run.id === id);
      const live = view !== undefined && ACTIVE_STATUSES.has(view.status);
      if (name === "code60_resume_agent") {
        if (live) throw new Error(`Worker ${id} is ${view.status}; resume only ended workers`);
        await this.ports.assertCapacity(session, "resume");
        // A released worker is registered again so its resumed turns report to this chat.
        worker = this.ports.projects.current.state.conversations.reinstate(id, worker);
        const previous = worker.taskId;
        worker.taskId = session.taskId;
        let result: RecoveryActionResult;
        try {
          result = await this.ports.continueRun(
            workspace,
            id,
            request.prompt as string,
            dispatchSender(session),
          );
        } catch (cause) {
          worker.taskId = previous;
          throw cause;
        } finally {
          this.ports.projects.current.state.conversations.resumed(id);
        }
        this.ports.persistChatSoon(session);
        return { ...this.workerInfo(id), recovery: result.type };
      }
      if (name === "code60_stop_agent") {
        if (batch && live) {
          void batch.shutdown().catch((error: unknown) => {
            this.ports.projects.current.state.warnings.push(diagnosticMessage(error));
            this.ports.changed();
          });
          this.ports.changed();
          return { ...this.workerInfo(id), note: "The worker is stopping." };
        }
        const stopped = await stopRun(commandDeps(this.ports.deps, workspace), id);
        replaceHistory(
          this.ports.projects.current.state,
          await listRuns(commandDeps(this.ports.deps, workspace)),
        );
        this.ports.changed();
        return { ...this.workerInfo(id), note: stopped.message };
      }
      if (!batch || !live) throw new Error(`Worker ${id} has ended; resume it with a new prompt`);
      if (name === "code60_send_agent") {
        await this.ports.git.requireGitRun(id);
        await this.ports.enabledConfig();
        this.ports.requireEnabled(
          this.ports.projects.current.state.conversations.worker(id)?.provider || view.agent,
        );
        // A worker released while ended and restarted elsewhere is registered again, so the
        // task change is kept and its turns report to this chat.
        worker = this.ports.projects.current.state.conversations.reinstate(id, worker);
        const previous = worker.taskId;
        worker.taskId = session.taskId;
        try {
          batch.reply(id, request.prompt as string, dispatchSender(session));
        } catch (cause) {
          worker.taskId = previous;
          throw cause;
        } finally {
          this.ports.projects.current.state.conversations.resumed(id);
        }
        this.ports.persistChatSoon(session);
      } else if (name === "code60_finish_agent") batch.finish(id);
      else if (!batch.cancelTurn(id)) throw new Error(`Worker ${id} has no turn in progress`);
      this.ports.changed();
      return this.workerInfo(id);
    });
  }
}
