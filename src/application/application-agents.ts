import { join } from "node:path";
import {
  type AgentHandle,
  type AssistantGoal,
  assistantChangeText,
  type CustomAgent,
  type CustomAgentRequest,
  type CustomAgentResponse,
  type DetailScope,
  type MailAddress,
  type OwnerAddress,
  parseCustomAgentRequest,
  parseRelayHistoryRead,
  type ScheduleSummary,
} from "../bridge/index.js";
import type { SessionResourceFactory } from "../core/index.js";
import { code60Paths, diagnosticMessage } from "../platform/index.js";
import { AssistantCampaign, type AssistantCampaignPorts } from "./assistant-campaign.js";
import {
  type AssistantCaller,
  AssistantChanges,
  type CallerDefaults,
  callerKey,
} from "./assistant-changes.js";
import type { CodebaseIndexService } from "./codebase-service.js";
import type { ScheduleHub } from "./conversation-schedules.js";
import { CustomAgentStore } from "./custom-agent-store.js";
import { HelperDirectory } from "./helper-directory.js";
import type { HeldMail } from "./mail/held-mail.js";
import { postCampaign } from "./mail/post.js";
import { relayMail } from "./mail/relay-mail.js";
import type { MailRecord } from "./mailbox-store.js";
import type { McpConnectorRole } from "./mcp-configuration.js";
import type { McpGatewayPort } from "./mcp-gateway.js";
import type { ModelDefaults } from "./model-defaults.js";
import type { CampaignAssistants } from "./plugins/index.js";
import type { ProviderFallbackSource } from "./provider-fallback.js";
import {
  type RelayBriefPort,
  RelayBriefs,
  type RelayMailbox,
  RelayService,
} from "./relay-service.js";
import { savedConversationId, savedProvider, saveProvider } from "./relay-store.js";
import type { SideChatTitlePorts } from "./side-chat-title.js";
import type { WorkerMailHooks, WorkerMessages } from "./worker-messages.js";

type Args = ConstructorParameters<typeof RelayService>;
type Request<K extends keyof RelayService> = RelayService[K] extends (r: infer R) => unknown
  ? R
  : never;

/** What the mailbox wiring is told about Relay, the Custom Assistants and their workers. */
export interface AgentMailHooks {
  /** A turn of that conversation ended and it is idle: its mailbox is looked at again. */
  turnEnded?(address: MailAddress): void;
  /** That conversation ended for good (an assistant was archived): its mailbox is closed. */
  closed?(address: MailAddress): void;
  /** The same for the workers Relay and the assistants dispatched. */
  worker?: WorkerMailHooks;
  /** The lasting mailbox Relay and the assistants post their automatic mail to. */
  mailbox?: RelayMailbox;
  /** Where worker results that mailbox refused for now wait, on disk, until posted. */
  held?: HeldMail;
}

const ASSISTANT_PAUSED = "The assistant is paused";

/** How a note about an ended agent names it. */
const what = (agent: Pick<CustomAgent, "kind">) =>
  agent.kind === "side" ? "side chat" : "assistant";

/** An interval as `scheduleWhenText` words it, such as "every 2 hours", in minutes. */
export function intervalMinutes(when: string): number | undefined {
  const match = /^every (\d+) (minute|hour|day)s?$/.exec(when);
  if (!match) return undefined;
  return Number(match[1]) * { minute: 1, hour: 60, day: 1_440 }[match[2] as "minute"];
}

/** Routes by captured owner, never by the UI's selection. Only snapshot() is presentation. */
export class ApplicationAgents {
  private readonly relay: RelayService;
  private readonly agents = new Map<string, RelayService>();
  private selected: RelayService;
  private store: CustomAgentStore | undefined;
  private opening: Promise<void> | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly suspended = new Set<RelayService>();
  private provider: Parameters<RelayService["sync"]>[0];
  private config: Parameters<RelayService["sync"]>[1];
  private knowledge: Parameters<RelayService["attachKnowledge"]>[0] | undefined;
  private incidents: Parameters<RelayService["attachIncidents"]>[0] | undefined;
  private providerOrder: ProviderFallbackSource | undefined;
  private mcpGateway: McpGatewayPort | undefined;
  private projectTools: Parameters<RelayService["attachProjectTools"]>[0] | undefined;
  private mailHooks: AgentMailHooks | undefined;
  private campaigns: AssistantCampaignPorts | undefined;
  /** The conversation ids of campaign assistants that are not open, for their agent time. */
  private readonly saved = new Map<string, string>();
  /** The private folder a side chat's title run works in. */
  private readonly helpers = new HelperDirectory();
  private closing = false;
  /** The assistant tools' cards, which wait for the person's Confirm. */
  readonly changes = new AssistantChanges({
    root: async () => {
      await this.load();
      if (!this.store) throw new Error("Custom assistants are unavailable");
      return this.store.root;
    },
    summaries: () => this.summaries(),
    get: async (id) => {
      await this.load();
      if (!this.store) throw new Error("Custom assistants are unavailable");
      return this.store.get(id);
    },
    busy: (id) => this.busy(id),
    providerOf: (id) => this.providerOf(id),
    ownProvider: async (id) => {
      await this.load();
      return this.store ? savedProvider(join(this.store.root, id)) : undefined;
    },
    primaryProvider: () => this.provider,
    providers: () => Object.keys(this.config?.agents ?? {}),
    checkIn: (id) => this.checkIn(id),
    campaigns: () => {
      try {
        return (this.campaigns?.campaigns().active() ?? []).map(({ id, title }) => ({ id, title }));
      } catch {
        return [];
      }
    },
    apply: (request) => this.applyConfirmed(request),
    changed: () => this.notify(),
  });
  private providerTransition = false;
  private pendingSends = 0;
  private epoch = 0;
  error: string | undefined;
  constructor(
    private readonly deps: Args[0],
    private readonly env: Args[1],
    private readonly notify: Args[2],
    private readonly dialogs: NonNullable<Args[3]>,
    private readonly memory: Args[4],
    private readonly modelDefaults?: ModelDefaults,
    private readonly orchestrationAutoApproval: () => boolean = () => true,
    private readonly connectorResources?: (
      role: McpConnectorRole,
      root: string | undefined,
      warning: (message: string) => void,
    ) => SessionResourceFactory,
    private readonly codebase?: CodebaseIndexService,
    private readonly codebaseSessionResources?: (cwd: string) => SessionResourceFactory | undefined,
    private readonly scheduleHub?: ScheduleHub,
    /** The Debugger's brief re-check and count, shared by Relay and every Custom Assistant. */
    private readonly briefs: RelayBriefs = new RelayBriefs(),
    private readonly assignHandle?: () => AgentHandle,
  ) {
    // A run of an assistant's schedule that comes due while it is closed opens it.
    if (scheduleHub) {
      scheduleHub.onWake = (owner) => {
        if (owner.kind === "assistant") void this.wake(owner.id);
      };
      scheduleHub.news = async (owner, scheduleId) =>
        owner.kind === "assistant" ? this.campaignOf(owner.id)?.news(scheduleId) : undefined;
    }
    this.relay = new RelayService(
      deps,
      env,
      notify,
      dialogs,
      memory,
      undefined,
      modelDefaults,
      orchestrationAutoApproval,
      connectorResources,
      codebase,
      codebaseSessionResources,
      scheduleHub,
      briefs,
      undefined,
      assignHandle,
    );
    this.selected = this.relay;
    this.wireMail(this.relay, "relay");
    this.relay.attachAssistantTools(this.assistantTools({ kind: "relay" }));
  }

  /** The assistant tools as one conversation calls them, with its cards and their answers. */
  private assistantTools(caller: AssistantCaller) {
    const key = callerKey(caller);
    return {
      call: (name: string, args: unknown, defaults: CallerDefaults) =>
        name === "code60_list_assistants"
          ? this.changes.list(caller, args)
          : this.changes.change(caller, args, defaults),
      cards: () => this.changes.cards(key),
      answer: (cardId: string, confirmed: boolean) => this.changes.answer(key, cardId, confirmed),
    };
  }

  /** A campaign Work Owner's call of an assistant tool; its campaign comes from its session. */
  workOwnerAssistantTool(
    campaignId: string,
    name: string,
    args: unknown,
    defaults: CallerDefaults,
  ) {
    return this.assistantTools({ kind: "work-owner", campaignId }).call(name, args, defaults);
  }

  /** The schedules of every conversation, so the mailbox can withdraw a paused one's run. */
  get schedules(): ScheduleHub | undefined {
    return this.scheduleHub;
  }

  /** The campaign an assistant belongs to, for Code60's own calls about it. */
  private campaignOf(id: string): AssistantCampaign | undefined {
    const agent = this.store?.list().find((each) => each.id === id);
    return agent?.campaign && this.campaigns
      ? new AssistantCampaign(this.campaigns, agent.campaign, id, agent.kind === "side")
      : undefined;
  }

  /** The person closed it, or its campaign is archived or in a database not connected now. */
  private usable(agent: Pick<CustomAgent, "id" | "archived" | "campaign">): boolean {
    return !agent.archived && (!agent.campaign || !!this.campaignOf(agent.id)?.current());
  }

  /** Connects the assistants that belong to campaigns with them. */
  attachCampaigns(ports: AssistantCampaignPorts): void {
    this.campaigns = ports;
    ports.campaigns().attachAssistants(this.assistants);
  }

  /** What a campaign asks of its assistants. */
  private readonly assistants: CampaignAssistants = {
    list: (campaign) =>
      this.members(campaign)
        .filter((agent) => !agent.archived)
        .map(({ id, name, kind }) => ({ id, name, ...(kind ? { side: true as const } : {}) })),
    turns: (campaign) => {
      // Archived ones count too: their turns were part of the day.
      const members = this.members(campaign);
      return {
        conversationIds: members.flatMap(
          ({ id }) => this.agents.get(id)?.conversationId ?? this.saved.get(id) ?? [],
        ),
        running: members.flatMap(({ id }) => this.agents.get(id)?.runningTurns() ?? []),
      };
    },
    limitsChanged: (campaign) => {
      for (const { id } of this.members(campaign)) this.agents.get(id)?.limitsChanged();
    },
    runLive: (campaign, runId) =>
      this.members(campaign).some(({ id }) => this.agents.get(id)?.runLive(runId) === true),
    start: (campaign, assistants) => {
      const started = this.tail.then(async () => {
        await this.load();
        const store = this.store;
        if (this.closing || !store) throw new Error("Custom assistants are unavailable");
        if (this.members(campaign).length) return;
        for (const assistant of assistants) await store.save({ ...assistant, campaign });
        if (assistants.length) this.notify();
      });
      this.tail = started.catch(() => {});
      return started;
    },
    notify: async (campaign, id, key, text) => {
      try {
        await this.load();
        const mailbox = this.mailHooks?.mailbox;
        if (this.closing || !mailbox) return false;
        if (!this.members(campaign).some((agent) => agent.id === id && !agent.archived))
          return false;
        postCampaign(`assistant:${id}`, { text, key }, mailbox);
        return true;
      } catch {
        return false;
      }
    },
    archived: (campaign) => {
      const closed = this.tail.then(async () => {
        const stopped = await Promise.allSettled(
          this.members(campaign).map(({ id }) => this.retire(id)),
        );
        this.notify();
        if (stopped.some((result) => result.status === "rejected"))
          throw new Error("The campaign is archived, but an assistant could not be stopped.");
      });
      this.tail = closed.catch(() => {});
      return closed;
    },
  };

  private members(campaign: string) {
    return this.summaries().filter((agent) => agent.campaign === campaign);
  }

  /** Closes an assistant's conversation with its workers; its history and schedules stay. */
  private async retire(id: string): Promise<void> {
    const runtime = this.agents.get(id);
    if (!runtime) return;
    this.suspended.add(runtime);
    try {
      await runtime.shutdown();
      if (runtime.conversationId) this.saved.set(id, runtime.conversationId);
      if (runtime === this.selected) this.selected = this.relay;
      this.agents.delete(id);
    } finally {
      this.suspended.delete(runtime);
    }
  }

  private assistantRuntime(definition: CustomAgent, root: string): RelayService {
    const runtime = new RelayService(
      this.deps,
      this.env,
      this.notify,
      this.dialogs,
      this.memory,
      {
        ...definition,
        root: join(root, definition.id),
        ...(definition.kind === "side" ? { title: this.sideTitle(definition.id) } : {}),
      },
      this.modelDefaults,
      this.orchestrationAutoApproval,
      this.connectorResources,
      this.codebase,
      this.codebaseSessionResources,
      this.scheduleHub,
      this.briefs,
      this.campaignOf(definition.id),
      this.assignHandle,
    );
    if (this.knowledge) runtime.attachKnowledge(this.knowledge);
    if (this.incidents) runtime.attachIncidents(this.incidents);
    if (this.providerOrder) runtime.attachProviderOrder(this.providerOrder);
    if (this.mcpGateway) runtime.attachMcpGateway(this.mcpGateway);
    if (this.projectTools) runtime.attachProjectTools(this.projectTools);
    runtime.attachAssistantTools(
      this.assistantTools({
        kind: "assistant",
        id: definition.id,
        campaignId: definition.campaign,
      }),
    );
    this.wireMail(runtime, `assistant:${definition.id}`);
    return runtime;
  }

  private wireMail(agent: RelayService, address: MailAddress): void {
    const agents = this;
    agent.attachMail({
      turnEnded: () => this.mailHooks?.turnEnded?.(address),
      worker: {
        turnEnded: (runId) => this.mailHooks?.worker?.turnEnded?.(runId),
        finished: (runId) => this.mailHooks?.worker?.finished?.(runId),
      },
      get mailbox() {
        return agents.mailHooks?.mailbox;
      },
      get held() {
        return agents.mailHooks?.held;
      },
    });
  }

  /** Attaches the mailbox wiring's hooks for Relay, every Custom Assistant and their workers. */
  attachMail(hooks: AgentMailHooks): void {
    this.mailHooks = hooks;
    // What waited for the mailbox to start is posted now.
    for (const agent of this.all()) this.wireMail(agent, agent.ownerAddress);
  }

  /**
   * Relay's or an assistant's own automatic message whose tries are spent or whose conversation
   * ended: it ends with its conversation instead of reaching the person's Inbox. False for any
   * other mail, or for a conversation that is not open (its mail then follows the owner chain).
   */
  mailSpent(row: MailRecord): boolean {
    if (this.all().some((agent) => agent.mailSpent(row))) return true;
    return !!relayMail(row) && (row.to === "relay" || row.to.startsWith("assistant:"));
  }

  /**
   * The conversation behind `relay` or `assistant:<id>`, for its mailbox. An assistant that is
   * not open is opened in the background, as for a run of its schedules. `gone` is an assistant
   * that was archived or no longer exists; `unreachable` one that cannot be used right now.
   */
  async mailTarget(
    address: MailAddress,
  ): Promise<
    | Pick<RelayService, "mailState" | "deliverMail" | "mailChoice">
    | "gone"
    | { unreachable: string }
  > {
    if (this.closing) return { unreachable: "Code60 is stopping" };
    if (address === "relay")
      return this.suspended.has(this.relay)
        ? { unreachable: "Relay is being changed" }
        : this.relay;
    const id = address.startsWith("assistant:") ? address.slice("assistant:".length) : "";
    if (!id) return "gone";
    if (this.summaries().find((agent) => agent.id === id)?.paused)
      return { unreachable: ASSISTANT_PAUSED };
    const open = this.agents.get(id);
    if (open)
      return this.suspended.has(open) ? { unreachable: "The assistant is being changed" } : open;
    try {
      await this.load();
      const agent = await this.store?.get(id);
      if (agent?.archived !== false) return "gone";
      if (!this.usable(agent)) return { unreachable: "Its campaign is archived or not available" };
      if (agent.paused) return { unreachable: ASSISTANT_PAUSED };
    } catch {
      return this.store ? "gone" : { unreachable: "Custom Assistants could not be read" };
    }
    await this.wake(id);
    return this.agents.get(id) ?? { unreachable: "The assistant could not be opened" };
  }

  /** The reply queue of the Relay or assistant worker with this run, for its mailbox. */
  workerMail(runId: string): WorkerMessages | undefined {
    for (const agent of this.all()) {
      const messages = agent.workerMail(runId);
      if (messages) return messages;
    }
    return undefined;
  }

  /**
   * Opens an assistant in the background, without selecting it, so a run of its schedules can
   * reach it. A failure leaves the run waiting until the assistant is opened.
   */
  private async wake(id: string): Promise<void> {
    try {
      if (this.closing || this.agents.has(id)) return;
      await this.load();
      const store = this.store;
      if (this.closing || !store || this.agents.has(id)) return;
      const definition = await store.get(id);
      // A paused one runs no schedules and takes no messages until the person resumes it.
      if (!this.usable(definition) || definition.paused || this.agents.has(id)) return;
      const runtime = this.assistantRuntime(definition, store.root);
      this.agents.set(id, runtime);
      await runtime.sync(this.provider, this.config);
      this.notify();
    } catch {
      /* The run stays waiting until the person opens the assistant. */
    }
  }

  /**
   * The owner address of each id Relay and each open Custom Assistant is known by, for older
   * records' owners (`OwnerDirectory`); undefined until Relay's conversation is open.
   */
  ownerConversations(): Map<string, OwnerAddress> | undefined {
    if (!this.relay.ownerIds()) return undefined;
    const conversations = new Map<string, OwnerAddress>();
    for (const agent of this.all())
      for (const id of agent.ownerIds() ?? []) conversations.set(id, agent.ownerAddress);
    return conversations;
  }
  owner(id: string | null): RelayService | undefined {
    return this.all().find((agent) => agent.owns(id));
  }
  private all() {
    return [this.relay, ...this.agents.values()];
  }
  private require(id: string | null) {
    const owner = this.owner(id);
    if (!owner || this.suspended.has(owner) || this.closing)
      throw new Error("This application conversation is unavailable");
    return owner;
  }
  private load() {
    this.opening ??= CustomAgentStore.open(code60Paths(this.env).customAgents)
      .then(async (store) => {
        for (const { id, campaign } of store.list())
          if (campaign) {
            const saved = await savedConversationId(join(store.root, id));
            if (saved) this.saved.set(id, saved);
          }
        this.store = store;
        this.error = undefined;
        // Cards that waited across a restart are shown again; a damaged file shows none.
        void this.changes.load().then(
          () => this.notify(),
          () => undefined,
        );
      })
      .catch((error) => {
        this.opening = undefined;
        throw error;
      });
    return this.opening;
  }
  summaries() {
    return this.store?.list() ?? [];
  }
  /** Every assistant, archived or not, once their storage is open (the Archive page). */
  async allSummaries() {
    await this.load();
    return this.summaries();
  }
  /**
   * Deletes an archived assistant for good: its catalog entry, its definition and its saved
   * conversation. Its runtime is stopped first. `campaign` lets that campaign's delete take its
   * assistants that are not archived, only while that campaign is still archived: it is asked
   * at the moment the assistant goes. Returns what could not be removed.
   */
  remove(id: string, campaign?: { id: string; archived(): boolean }): Promise<string[]> {
    if (this.providerTransition)
      return Promise.reject(new Error("Wait for the provider change to finish"));
    const result = this.tail.then(() => this.removeNow(id, campaign));
    this.tail = result.catch(() => {});
    return result;
  }

  /** `remove`'s work, in its turn; `true` is the person deleting this one itself. */
  private async removeNow(
    id: string,
    campaign: { id: string; archived(): boolean } | true | undefined,
  ): Promise<string[]> {
    {
      await this.load();
      const store = this.store;
      if (this.closing || !store) throw new Error("Custom assistants are unavailable");
      /**
       * Asked again after each await before anything goes: its campaign may be restored from its
       * own header meanwhile, outside the archive's queue.
       */
      const deletable = () => {
        const entry = store.list().find((agent) => agent.id === id);
        if (!entry) throw new Error("Custom assistant is unavailable");
        if (campaign === true) return;
        // A campaign's delete takes its assistants with it, archived or not.
        if (campaign && !campaign.archived())
          throw new Error("Its campaign was restored, so this assistant stays.");
        if (!entry.archived && (campaign === undefined || entry.campaign !== campaign.id))
          throw new Error("Archive this assistant before deleting it.");
      };
      deletable();
      const runtime = this.agents.get(id);
      if (runtime) {
        this.suspended.add(runtime);
        try {
          await runtime.shutdown();
        } finally {
          this.suspended.delete(runtime);
        }
        if (runtime === this.selected) this.selected = this.relay;
        // A stopped runtime is opened again on demand, so it leaves the map whatever comes next.
        this.agents.delete(id);
        this.notify();
      }
      deletable();
      // No order closes this gap: a restore that comes in now finds these already ended.
      const ended: string[] = [];
      if (this.scheduleHub) {
        await this.scheduleHub.endAll({ kind: "assistant", id });
        ended.push("its schedules");
      }
      if (this.mailHooks?.closed) {
        this.mailHooks.closed(`assistant:${id}`);
        ended.push("its mailbox");
      }
      try {
        deletable();
      } catch (cause) {
        if (!ended.length) throw cause;
        const reason = cause instanceof Error ? cause.message : String(cause);
        throw new Error(
          `${reason.replace(/\.?$/, ".")} Already ended for this assistant: ${ended.join(" and ")}.`,
        );
      }
      const notRemoved = await store.remove(id, campaign === true ? true : campaign?.id);
      this.saved.delete(id);
      this.notify();
      if (campaign === true && this.removeWorkers)
        notRemoved.push(...(await this.removeWorkers(id)));
      return notRemoved;
    }
  }

  /** Removes the worktrees of the workers an assistant dispatched, when the person deletes it. */
  private removeWorkers: ((id: string) => Promise<string[]>) | undefined;
  attachWorkerCleanup(cleanup: (id: string) => Promise<string[]>): void {
    this.removeWorkers = cleanup;
  }
  snapshots(summary = false) {
    return this.all().map((agent) => agent.snapshot(summary));
  }
  snapshot(summary = false) {
    return this.selected.snapshot(summary);
  }
  owns(id: string | null) {
    return !!this.owner(id);
  }
  sessionLabel(runId: string): string | undefined {
    for (const agent of this.all()) {
      const label = agent.sessionLabel(runId);
      if (label) return label;
    }
    return undefined;
  }
  get active() {
    return this.pendingSends > 0 || this.all().some((agent) => agent.active);
  }
  /** True while Relay or any open assistant has a send or turn in flight (excluding idle workers). */
  get hasBusyWork() {
    return this.pendingSends > 0 || this.all().some((agent) => agent.hasBusyWork);
  }
  /** Providers pinned or actively used by a busy Relay/Custom Assistant. */
  busyProviders(): string[] {
    const ids = new Set<string>();
    for (const agent of this.all()) for (const id of agent.busyProviders()) ids.add(id);
    return [...ids];
  }
  busyWithProvider(provider: string): boolean {
    return this.all().some((agent) => agent.busyProviders().includes(provider));
  }
  runningAgentCount(): number {
    return this.all().reduce((sum, agent) => sum + agent.runningAgentCount(), 0);
  }
  workingAgentCount(): number {
    return this.all().reduce((sum, agent) => sum + agent.workingAgentCount(), 0);
  }
  beginProviderChange(requiresIdle = true): () => void {
    if (this.providerTransition) throw new Error("Wait for the provider change to finish");
    if (requiresIdle && this.hasBusyWork)
      throw new Error("Finish or stop active agent work before changing the primary provider");
    this.providerTransition = true;
    return () => {
      this.providerTransition = false;
    };
  }
  /** The saved provider order Relay, every assistant and their workers fall back through. */
  attachProviderOrder(source: ProviderFallbackSource): void {
    this.providerOrder = source;
    for (const agent of this.all()) agent.attachProviderOrder(source);
  }
  /** Opens the private MCP gateway of Relay and every assistant. */
  attachMcpGateway(port: McpGatewayPort): void {
    this.mcpGateway = port;
    for (const agent of this.all()) agent.attachMcpGateway(port);
  }
  /** The Supervisor's incident tools, for Relay and every Custom Assistant. */
  attachIncidents(incidents: Parameters<RelayService["attachIncidents"]>[0]) {
    this.incidents = incidents;
    for (const agent of this.all()) agent.attachIncidents(incidents);
  }
  /** The project tools, for Relay and every Custom Assistant. */
  attachProjectTools(tools: Parameters<RelayService["attachProjectTools"]>[0]) {
    this.projectTools = tools;
    for (const agent of this.all()) agent.attachProjectTools(tools);
  }
  incidentRelayReady(): boolean {
    return !this.closing && !this.suspended.has(this.relay) && this.relay.systemReady();
  }
  /** Whether the built-in Relay is connected and only busy, so it can take a brief later. */
  incidentRelayBusy(): boolean {
    return !this.closing && !this.suspended.has(this.relay) && this.relay.systemBusy();
  }
  /** Maintenance: reconnect the built-in Relay when it is down. True once it is connected. */
  reconnectRelay(): Promise<boolean> {
    return this.closing || this.providerTransition || this.suspended.has(this.relay)
      ? Promise.resolve(false)
      : this.relay.reconnectIfDown();
  }
  /**
   * Posts the Debugger's brief on `caseIds` to the built-in Relay (`relay.brief`), with the
   * re-check `debug-case-open` and the effect `debug.briefCounted`; see `RelayService.systemBrief`.
   */
  briefRelay(text: string, caseIds: readonly string[] = []): Promise<boolean> {
    return this.incidentRelayReady()
      ? this.relay.systemBrief(text, caseIds)
      : Promise.resolve(false);
  }
  /** The Debugger's re-check and count for the briefs `briefRelay` posts. */
  attachBriefs(briefs: RelayBriefPort): void {
    this.briefs.attach(briefs);
  }
  attachKnowledge(knowledge: NonNullable<typeof this.knowledge>) {
    this.knowledge = knowledge;
    for (const agent of this.all()) agent.attachKnowledge(knowledge);
  }
  async sync(provider: typeof this.provider, config: typeof this.config) {
    if (this.closing) return;
    const epoch = this.epoch;
    this.provider = provider;
    this.config = config;
    try {
      await this.load();
    } catch {
      this.error = "Custom assistant storage is unavailable. Existing data was preserved.";
    }
    if (this.closing || epoch !== this.epoch) return;
    await this.each((agent) => {
      // Reconnecting would cancel a pending send, a live turn or one of its workers.
      const current = agent.currentProvider;
      const keep =
        current &&
        provider &&
        config &&
        Object.hasOwn(config.agents, current) &&
        (this.pendingSends > 0 || agent.hasBusyWork);
      return agent.sync(keep ? current : provider, config);
    });
  }
  private async each(work: (agent: RelayService) => Promise<unknown>) {
    const results = await Promise.allSettled(this.all().map(work));
    if (results.some((r) => r.status === "rejected"))
      throw new Error(
        "Some application agents could not complete cleanup. Their data was preserved.",
      );
  }
  manage(value: unknown): Promise<CustomAgentResponse> {
    return this.manageParsed(parseCustomAgentRequest(value), false);
  }

  /**
   * A change the person already confirmed on an agent's card: no dialog is asked again, and a
   * busy assistant is stopped first where the card said so.
   */
  applyConfirmed(request: CustomAgentRequest): Promise<CustomAgentResponse> {
    return this.manageParsed(request, true);
  }

  private manageParsed(request: CustomAgentRequest, confirmed: boolean) {
    if (this.providerTransition)
      return Promise.reject(new Error("Wait for the provider change to finish"));
    const epoch = this.epoch;
    const result = this.tail.then(() => this.manageOne(request, epoch, confirmed));
    this.tail = result.catch(() => {});
    return result;
  }

  /** Whether an assistant is working now: its chat or one of its workers is in a turn. */
  busy(id: string): boolean {
    return this.agents.get(id)?.active === true;
  }

  /** The provider an assistant runs on: its open chat's, else the one it opens on. */
  async providerOf(id: string): Promise<string | undefined> {
    const open = this.agents.get(id);
    if (open) return open.currentProvider;
    await this.load();
    return this.store ? savedProvider(join(this.store.root, id)) : undefined;
  }

  /** The check-ins the person gave an assistant, when it has them. */
  async checkIn(id: string): Promise<AssistantGoal | undefined> {
    const found = (await this.ownSchedules(id)).find(
      (schedule) => schedule.setBy === "person" && schedule.goal && schedule.name === "Check-in",
    );
    const every = found && intervalMinutes(found.when);
    if (!found?.goal || every === undefined) return undefined;
    return {
      statement: found.goal.statement,
      everyMinutes: every,
      onlyIfChanged: found.onlyIfChanged,
    };
  }

  private async ownSchedules(id: string): Promise<ScheduleSummary[]> {
    if (!this.scheduleHub) return [];
    const all = await this.scheduleHub.list().catch(() => []);
    return all.filter(({ owner }) => owner.kind === "assistant" && owner.id === id);
  }

  private async manageOne(
    request: CustomAgentRequest,
    epoch: number,
    confirmed = false,
  ): Promise<CustomAgentResponse> {
    if (this.closing) throw new Error("Custom assistants are unavailable");
    await this.load();
    if (this.closing || !this.store) throw new Error("Custom assistants are unavailable");
    const store = this.store;
    let agent: CustomAgent | undefined;
    let conversationId: string | undefined;
    let problem: string | undefined;
    let schedule: AssistantGoal | undefined;
    let provider: string | undefined;
    let deleted = false;
    switch (request.type) {
      case "read":
        agent = await store.get(request.id);
        schedule = await this.checkIn(request.id);
        // Its own saved provider, so the editor keeps a pin to the provider that is primary now.
        provider = await savedProvider(join(store.root, request.id));
        break;
      case "create":
        if (request.campaign && !this.campaignOpen(request.campaign))
          throw new Error("This campaign is archived or not available.");
        // Asked first, so that no assistant is left without the goal it was made for.
        if (request.goal) await this.scheduleHub?.list();
        agent = await store.save(request);
        problem = await this.runsOn(agent, request.provider);
        problem ??= request.goal && (await this.setGoal(agent, request.goal));
        break;
      case "create-side": {
        if (!this.campaignOpen(request.campaign))
          throw new Error("This campaign is archived or not available.");
        const created = await store.createSide(request.campaign, this.sideHandle(), request.model);
        agent = { ...created, instructions: "" };
        problem = await this.runsOn(agent, request.provider);
        break;
      }
      case "rename":
        await store.setTitle(request.id, request.name, "person", request.revision);
        this.agents.get(request.id)?.titleNamed();
        agent = await store.get(request.id);
        break;
      case "edit":
      case "archive":
      case "restore":
      case "pause":
      case "resume":
      case "delete": {
        const before = await store.get(request.id, request.revision);
        if (before.kind === "side") {
          // It stays what it was made as: nothing gives it instructions, a schedule or a pause.
          if (request.type === "edit")
            throw new Error("A side chat has no special instructions or schedule.");
          if (request.type === "pause" || request.type === "resume")
            throw new Error("A side chat cannot be paused.");
        }
        const runtime = this.agents.get(request.id);
        if (runtime) this.suspended.add(runtime);
        try {
          if (!confirmed && !(await this.confirmChange(request.type, before, !!runtime?.active)))
            break;
          if (request.type === "edit" && runtime?.active)
            throw new Error("Stop this assistant and its workers before editing.");
          if (request.type === "resume" && !before.paused) throw new Error("It is not paused.");
          if (request.type === "pause" && before.paused) throw new Error("It is already paused.");
          // Pausing or deleting a busy one stops its current turn first, as its card said.
          if (runtime) await runtime.shutdown();
          if (this.closing) throw new Error("Application is stopping");
          if (runtime === this.selected) this.selected = this.relay;
          this.agents.delete(request.id);
          if (request.type === "edit") {
            const previous = await this.providerOf(request.id);
            agent = await store.save(request, request.id, request.revision);
            if (request.provider !== previous)
              problem = await this.runsOn(agent, request.provider ?? null);
            if (request.schedule !== undefined)
              problem ??= await this.replaceCheckIn(agent, request.schedule);
          } else if (request.type === "pause") {
            const schedules = await this.pauseSchedules(request.id);
            agent = await store.setPaused(request.id, request.revision, { schedules });
          } else if (request.type === "resume") {
            agent = await store.setPaused(request.id, request.revision, undefined);
            await this.resumeSchedules(request.id, before.paused?.schedules ?? []);
          } else if (request.type === "delete") {
            await this.campaignOf(request.id)?.ended(`the ${what(before)} was deleted`);
            const notRemoved = await this.removeNow(request.id, true);
            deleted = true;
            if (notRemoved.length) problem = notRemoved.join(" ");
          } else await store.archive(request.id, request.revision, request.type === "archive");
          // An archived assistant runs no schedules; restoring it does not bring them back.
          if (request.type === "archive") {
            await this.scheduleHub?.endAll({ kind: "assistant", id: request.id });
            await this.campaignOf(request.id)?.ended(`the ${what(before)} was archived`);
            // Its waiting mail is passed along its chain instead of being left behind.
            this.mailHooks?.closed?.(`assistant:${request.id}`);
          }
        } finally {
          if (runtime) this.suspended.delete(runtime);
        }
        break;
      }
      case "open": {
        const definition = await store.get(request.id);
        if (epoch !== this.epoch) throw new Error("Agent opening was cancelled");
        if (definition.archived) throw new Error("Restore this agent before opening it.");
        if (!this.usable(definition))
          throw new Error("Reopen this assistant's campaign before opening it.");
        let runtime = this.agents.get(request.id);
        if (!runtime) {
          runtime = this.assistantRuntime(definition, store.root);
          this.agents.set(request.id, runtime);
        }
        await runtime.sync(this.provider, this.config);
        if (this.closing || epoch !== this.epoch) {
          await runtime.stopAll();
          throw new Error("Application is stopping");
        }
        const snapshot = runtime.snapshot(true);
        conversationId = snapshot.run?.id ?? snapshot.conversationId;
        if (!conversationId) {
          await runtime.shutdown();
          this.agents.delete(request.id);
          this.notify();
          throw new Error(
            snapshot.error ?? "This agent could not connect. Its data was preserved.",
          );
        }
        this.selected = runtime;
        break;
      }
    }
    this.notify();
    return {
      ...(agent && !deleted ? { agent } : {}),
      ...(deleted ? { deleted: true as const } : {}),
      ...(conversationId ? { conversationId } : {}),
      ...(problem ? { problem } : {}),
      ...(schedule ? { schedule } : {}),
      ...(provider ? { provider } : {}),
    };
  }

  /** Asks the person in the page before a change from the assistant's own menu. */
  private confirmChange(
    type: "edit" | "archive" | "restore" | "pause" | "resume" | "delete",
    agent: CustomAgent,
    busy: boolean,
  ): Promise<boolean> {
    const text = assistantChangeText(type, agent.name, busy, agent.kind === "side");
    if (!text) return Promise.resolve(true);
    return this.dialogs.confirm(text.presentation, text.detail);
  }

  /** A side chat's title as its conversation reads and sets it: kept with its record. */
  private sideTitle(id: string): SideChatTitlePorts {
    const record = () => this.summaries().find((agent) => agent.id === id);
    return {
      name: () => record()?.name,
      source: () => record()?.titleSource,
      helper: () => this.helpers.use(),
      save: (title, source) => {
        // In turn with the person's own changes, so the catalog is written by one at a time.
        const saved = this.tail.then(async () => {
          if (this.closing || !this.store) return false;
          const changed = await this.store.setTitle(id, title, source);
          if (changed) this.notify();
          return changed;
        });
        this.tail = saved.catch(() => {});
        return saved;
      },
    };
  }

  /**
   * A handle for a new side chat that no loaded chat, subagent or other side chat holds. Only
   * Code60's handle source sees all of those, so without it no side chat is made: the catalog
   * alone could hand out a handle a loaded chat or subagent already holds.
   */
  private sideHandle(): AgentHandle {
    if (!this.assignHandle)
      throw new Error("A side chat cannot be made here: Code60 has no handle source for it.");
    return this.assignHandle();
  }

  /** Sets the provider a closed assistant opens on; null is back to the primary one. */
  private async runsOn(agent: CustomAgent, provider: string | null | undefined) {
    if (provider === undefined || !this.store) return undefined;
    try {
      await saveProvider(join(this.store.root, agent.id), provider ?? undefined);
      return undefined;
    } catch (cause) {
      return `The assistant was saved, but its provider could not be set: ${diagnosticMessage(cause)}`;
    }
  }

  /** Ends the person's check-ins and sets the new ones, or none. */
  private async replaceCheckIn(agent: CustomAgent, goal: AssistantGoal | null) {
    try {
      for (const found of await this.ownSchedules(agent.id))
        if (found.setBy === "person" && found.name === "Check-in")
          await this.scheduleHub?.end(found.scheduleId);
    } catch (cause) {
      return `The assistant was saved, but its check-ins could not be changed: ${diagnosticMessage(cause)}`;
    }
    return goal ? this.setGoal(agent, { ...goal, runNow: false }) : undefined;
  }

  /** Turns off the schedules that run now, and gives back which, for resuming. */
  private async pauseSchedules(id: string): Promise<string[]> {
    const turnedOff: string[] = [];
    for (const schedule of await this.ownSchedules(id))
      if (!schedule.paused) {
        await this.scheduleHub?.setEnabled(schedule.scheduleId, false);
        turnedOff.push(schedule.scheduleId);
      }
    return turnedOff;
  }

  /** Turns on again the schedules a pause turned off that are still there and still off. */
  private async resumeSchedules(id: string, turnedOff: readonly string[]): Promise<void> {
    for (const schedule of await this.ownSchedules(id))
      if (schedule.paused && turnedOff.includes(schedule.scheduleId))
        await this.scheduleHub?.setEnabled(schedule.scheduleId, true).catch(() => undefined);
  }

  private campaignOpen(id: string): boolean {
    return !!this.campaigns && !!new AssistantCampaign(this.campaigns, id, "").current();
  }

  /** The goal and check-ins the person gave a new assistant. Gives back what went wrong. */
  private async setGoal(agent: CustomAgent, goal: AssistantGoal): Promise<string | undefined> {
    let created: ScheduleSummary;
    try {
      if (!this.scheduleHub) throw new Error("Schedules are unavailable.");
      created = await this.scheduleHub.request<ScheduleSummary>({
        action: "scheduleCreate",
        owner: { kind: "assistant", id: agent.id },
        setBy: "person",
        draft: {
          name: "Check-in",
          brief: goal.statement,
          goal: {
            statement: goal.statement,
            doneWhen: "The person says it is no longer needed.",
          },
          when: {
            type: "interval",
            everyMinutes: goal.everyMinutes,
            anchor: this.deps.clock.now().toISOString(),
          },
          ...(goal.onlyIfChanged ? { onlyIfChanged: true } : {}),
        },
      });
    } catch (cause) {
      return `The assistant was added, but its check-ins could not be set: ${diagnosticMessage(cause)}`;
    }
    if (!goal.runNow) return undefined;
    try {
      await this.scheduleHub.runNow(created.scheduleId);
      return undefined;
    } catch (cause) {
      return `The assistant was added, but its first check-in could not start now: ${diagnosticMessage(cause)}`;
    }
  }
  action(request: Request<"action">) {
    if (this.providerTransition && !["history", "stop", "cancel"].includes(request.type))
      throw new Error("Wait for the provider change to finish");
    const owner =
      request.type === "new"
        ? this.selected
        : request.id === null
          ? this.selected
          : this.require(request.id);
    if (this.suspended.has(owner) || this.closing) throw new Error("Agent is unavailable");
    if (request.type !== "send") return owner.action(request);
    const id =
      owner === this.relay ? undefined : [...this.agents].find(([, a]) => a === owner)?.[0];
    if (id && this.summaries().find((agent) => agent.id === id)?.paused)
      throw new Error("This assistant is paused. Resume it to send it a message.");
    this.pendingSends++;
    this.notify();
    return owner.action(request).finally(() => {
      this.pendingSends--;
      this.notify();
    });
  }
  fileRoot(scope: DetailScope) {
    if (scope.kind === "project")
      throw new Error("This Relay file generation is no longer available");
    return this.require(scope.conversationId).fileRoot(scope);
  }
  readMessage(r: Request<"readMessage">) {
    return this.require(r.conversationId).readMessage(r);
  }
  /** Parsed here, at the routing boundary, before any owner is chosen. */
  readHistoryPage(value: unknown) {
    const request = parseRelayHistoryRead(value);
    return this.require(request.conversationId).readHistoryPage(request);
  }
  reviewRequest(r: Request<"reviewRequest">) {
    return this.require(r.conversationId).reviewRequest(r);
  }
  handlesWorkerAction(r: Request<"handlesWorkerAction">) {
    return this.all().some((a) => a.handlesWorkerAction(r));
  }
  workerAction(r: Request<"workerAction">) {
    const owner = this.all().find((a) => a.handlesWorkerAction(r));
    if (!owner || this.suspended.has(owner) || this.closing)
      throw new Error("Worker is unavailable");
    return owner.workerAction(r);
  }
  workerSnapshot(summary = false) {
    const snapshots = this.all().map((agent) => agent.workerSnapshot(summary));
    return {
      runs: snapshots.flatMap((s) => s.runs),
      events: snapshots.flatMap((s) => s.events),
      liveIds: snapshots.flatMap((s) => s.liveIds),
    };
  }
  /** Relay's and each Custom Assistant's worker slots: each is one owner. */
  workerSlots() {
    return this.all().flatMap((agent) => agent.workerSlots() ?? []);
  }
  /** The most live workers any one of Relay and the Custom Assistants has: each is one owner. */
  busiestWorkerCount(): number {
    return Math.max(0, ...this.all().map((agent) => agent.workerSnapshot(true).liveIds.length));
  }
  terminalTarget(conversationId?: string, runId?: string) {
    const owner = conversationId ? this.require(conversationId) : this.relay;
    if (this.suspended.has(owner) || this.closing)
      throw new Error("This application conversation is unavailable");
    return owner.terminalTarget(runId);
  }
  cancelReviewReads() {
    return this.each((a) => a.cancelReviewReads());
  }
  stopFolder(cwd: string) {
    return this.each((a) => a.stopFolder(cwd));
  }
  stopAll() {
    this.epoch++;
    return this.each((a) => a.stopAll());
  }
  /** Code60 is quitting: every conversation keeps its waiting worker mail for the next start. */
  async shutdown(force = false) {
    this.closing = true;
    await this.each((a) => a.shutdown(force, true));
    await this.tail;
    await this.opening?.catch(() => {});
    await this.each((a) => a.shutdown(force, true));
    await this.store?.close();
    await this.helpers.remove().catch(() => {});
  }
}

/** What `briefRelay` takes: the brief and whether it still stands. */
export type BriefArguments = Parameters<ApplicationAgents["briefRelay"]>;
