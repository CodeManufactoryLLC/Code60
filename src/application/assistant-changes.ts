import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import {
  ASSISTANT_TOOL_LIMITS,
  type AssistantChangeAction,
  type AssistantChangeCard,
  type AssistantGoal,
  type CustomAgent,
  type CustomAgentRequest,
  type CustomAgentResponse,
  type CustomAgentSummary,
  DECISION_LIMITS,
  type DecisionRef,
  parseCustomAgentRequest,
  parseValue,
  renderAssistantChangeAnswer,
  SCHEDULE_LIMITS,
  scheduleInterval,
  sessionValueSchema,
} from "../bridge/index.js";
import { diagnosticMessage } from "../platform/index.js";
import { MAX_AGENTS } from "./custom-agent-store.js";
import { readRelayState, storageCode, writeRelayState } from "./relay-storage.js";

/**
 * Who calls the assistant tools, as Code60 knows it from the session, never from the call.
 * Only Relay and a campaign's Work Owner may change assistants; an assistant never may.
 */
export type AssistantCaller =
  | { kind: "relay" }
  | { kind: "work-owner"; campaignId: string }
  | { kind: "assistant"; id: string; campaignId?: string | undefined };

/** What a new assistant gets when the call does not say: the calling chat's own. */
export interface CallerDefaults {
  provider?: string | undefined;
  model?: string | undefined;
}

export interface AssistantChangePorts {
  /** The folder of the assistants' catalog, once it is open. */
  root(): Promise<string>;
  summaries(): CustomAgentSummary[];
  get(id: string): Promise<CustomAgent>;
  busy(id: string): boolean;
  /** The provider it runs on now: its open chat's, else the one it opens on. */
  providerOf(id: string): Promise<string | undefined>;
  /** The provider saved as its own; undefined when it follows the primary one. */
  ownProvider(id: string): Promise<string | undefined>;
  /** The person's primary provider. */
  primaryProvider(): string | undefined;
  /** The providers an assistant may run on. */
  providers(): string[];
  checkIn(id: string): Promise<AssistantGoal | undefined>;
  /** The campaigns that are open now. */
  campaigns(): { id: string; title: string }[];
  /** Makes a change the person confirmed. */
  apply(request: CustomAgentRequest): Promise<CustomAgentResponse>;
  changed(): void;
}

/** An answer's text for the agent, with the decision it answers. */
export interface AssistantAnswer {
  text: string;
  decision: DecisionRef;
}

/** What a tool call gives back right away. */
export type AssistantChangeResult =
  { status: "waiting"; cardId: string; note: string } | { status: "not_done"; reason: string };

const OPEN_CARDS = 10;
const LIMIT = 256 * 1024;
const WAITING_NOTE =
  "The person sees a card in this chat. Nothing changes until they approve it on the card. Their answer arrives as a message headed Answer on a card that names this cardId: do not repeat the request or ask about it again before then.";

const id = z.string().trim().min(1).max(128);
const changeArgs = z.strictObject({
  action: z.enum(["create", "edit", "pause", "resume", "delete", "create_side_chat"]),
  assistant: id.optional(),
  campaign: id.optional(),
  name: z
    .string()
    .trim()
    .min(1)
    .max(ASSISTANT_TOOL_LIMITS.name)
    .refine((name) => !/[\r\n\0]/.test(name), "A name is one line")
    .optional(),
  instructions: z
    .string()
    .max(ASSISTANT_TOOL_LIMITS.instructions)
    .refine((text) => text.trim().length > 0 && !text.includes("\0"), "Instructions are empty")
    .optional(),
  provider: z
    .string()
    .regex(/^[\w-]+$/)
    .max(64)
    .optional(),
  model: sessionValueSchema.optional(),
  schedule: z
    .strictObject({
      everyMinutes: z
        .number()
        .int()
        .min(SCHEDULE_LIMITS.minGoalEveryMinutes)
        .max(SCHEDULE_LIMITS.maxEveryMinutes),
      onlyIfChanged: z.boolean().optional(),
    })
    .optional(),
  removeSchedule: z.boolean().optional(),
});
type ChangeArgs = z.infer<typeof changeArgs>;
const listArgs = z.strictObject({ campaign: id.optional() });

const fieldSchema = z.strictObject({
  label: z.string().max(80),
  value: z.string().max(40_000),
  old: z.string().max(40_000).optional(),
});
const cardSchema = z.strictObject({
  id: z.string().uuid(),
  action: z.enum(["create", "edit", "pause", "resume", "delete"]),
  title: z.string().max(400),
  assistant: z.string().max(200),
  fields: z.array(fieldSchema).max(12),
  about: z.string().max(2_000).optional(),
  warnings: z.array(z.string().max(400)).max(4),
  danger: z.boolean(),
  confirm: z.string().max(80),
});
const pendingSchema = z.strictObject({
  /** `relay` or `campaign:<id>`: the chat the card is in. */
  caller: z.string().max(200),
  card: cardSchema,
  /** The request Confirm makes, checked again then. */
  request: z.unknown(),
  createdAt: z.string().datetime(),
});
type Pending = z.infer<typeof pendingSchema>;
const fileSchema = z.strictObject({
  format: z.literal(1),
  pending: z.array(pendingSchema).max(200),
});

/** The chat a caller's cards are shown in. */
export function callerKey(caller: AssistantCaller): string {
  return caller.kind === "relay"
    ? "relay"
    : caller.kind === "work-owner"
      ? `campaign:${caller.campaignId}`
      : `assistant:${caller.id}`;
}

const bare = (value: string, prefix: string) =>
  value.startsWith(`${prefix}:`) ? value.slice(prefix.length + 1) : value;
const isSide = (agent: Pick<CustomAgentSummary, "kind">) => agent.kind === "side";
const SIDE_CHAT_CREATORS = "Only Relay and a campaign's Work Owner can ask for a side chat.";
const SIDE_CHAT_BARE =
  "A side chat takes no name, instructions, provider, model or schedule: give only campaign.";
const SIDE_CHAT_NOT_ASSISTANT =
  "That is a side chat, not an assistant. Only the person renames, archives or deletes a side chat.";
const CATALOG_FULL = `Code60 holds ${MAX_AGENTS} assistants and side chats, archived ones included. The person can delete one in Settings, Archive.`;
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const statement = (instructions: string) =>
  instructions.trim().slice(0, SCHEDULE_LIMITS.statement).trim();

function scheduleText(goal: AssistantGoal | undefined): string {
  if (!goal) return "No schedule: works only when messaged";
  const every = `Checks in every ${scheduleInterval(goal.everyMinutes)}`;
  return goal.onlyIfChanged ? `${every}, skipped when nothing changed` : every;
}

/**
 * The assistant tools for Relay and Work Owners: listing, and changes the person confirms on a
 * card in the chat that asked. A card waits across restarts in `changes.json` beside the
 * assistants' catalog; its change is checked again, then made, only when the person confirms.
 */
export class AssistantChanges {
  private pending: Pending[] | undefined;
  private stored: unknown;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly answering = new Set<string>();

  constructor(private readonly ports: AssistantChangePorts) {}

  /** The cards waiting in one chat, oldest first. */
  cards(caller: string): AssistantChangeCard[] {
    return (this.pending ?? [])
      .filter((item) => item.caller === caller)
      .map(({ card, createdAt }) => ({ ...card, askedAt: createdAt }));
  }

  /** Reads the cards that waited across a restart, so a chat shows them. */
  async load(): Promise<void> {
    await this.read();
  }

  async list(caller: AssistantCaller, args: unknown): Promise<unknown> {
    const { campaign } = parseValue(listArgs, args ?? {});
    const refused = this.refusedCaller(caller);
    if (refused) return { status: "not_done", reason: refused };
    const campaigns = this.ports.campaigns();
    const wanted = campaign ? bare(campaign, "campaign") : undefined;
    if (caller.kind === "work-owner" && wanted && wanted !== caller.campaignId)
      return {
        status: "not_done",
        reason: "A Work Owner manages only its own campaign's assistants.",
      };
    const scope = caller.kind === "work-owner" ? caller.campaignId : wanted;
    const assistants = this.ports
      .summaries()
      // A side chat is not an assistant: these tools list and change none.
      .filter((agent) => !agent.archived && !isSide(agent))
      .filter((agent) => (scope ? agent.campaign === scope : true))
      .filter((agent) => !agent.campaign || campaigns.some(({ id }) => id === agent.campaign));
    const primary = this.ports.primaryProvider();
    return {
      assistants: await Promise.all(
        assistants.map(async (summary) => {
          const agent = await this.ports.get(summary.id);
          const title = campaigns.find(({ id }) => id === agent.campaign)?.title;
          return {
            id: agent.id,
            address: `assistant:${agent.id}`,
            name: agent.name,
            campaign: agent.campaign
              ? { id: agent.campaign, address: `campaign:${agent.campaign}`, title }
              : "global",
            instructions: agent.instructions,
            provider: (await this.ports.providerOf(agent.id)) ?? primary ?? "none connected",
            model: agent.model ?? "the provider's default",
            schedule: scheduleText(await this.ports.checkIn(agent.id)),
            state: agent.paused ? "paused" : this.ports.busy(agent.id) ? "working" : "idle",
          };
        }),
      ),
    };
  }

  /** Checks a change and shows its card; the change waits for the person's Confirm. */
  async change(
    caller: AssistantCaller,
    value: unknown,
    defaults: CallerDefaults,
  ): Promise<AssistantChangeResult> {
    const args = parseValue(changeArgs, value);
    try {
      const { card, request } = await this.prepare(caller, args, defaults);
      const key = callerKey(caller);
      await this.write((pending) => {
        if (pending.filter((item) => item.caller === key).length >= OPEN_CARDS)
          throw new Error(
            `This chat already has ${OPEN_CARDS} assistant cards waiting for the person.`,
          );
        return [...pending, { caller: key, card, request, createdAt: new Date().toISOString() }];
      });
      this.ports.changed();
      return { status: "waiting", cardId: card.id, note: WAITING_NOTE };
    } catch (cause) {
      return { status: "not_done", reason: diagnosticMessage(cause) };
    }
  }

  /**
   * The person's answer to a card: the message their chat gets. A confirmed change is checked
   * again first, since the assistant may have changed while the card waited.
   */
  /**
   * The person's answer to a card: the change is made, or not, and the text that tells the agent
   * comes back with the decision it answers. The change is settled here, so that text must be
   * sent: its message cannot be taken out of the queue.
   */
  async answer(caller: string, cardId: string, confirmed: boolean): Promise<AssistantAnswer> {
    await this.read();
    const item = this.pending?.find((each) => each.caller === caller && each.card.id === cardId);
    if (!item || this.answering.has(cardId))
      throw new Error("This card was already answered or is no longer waiting.");
    this.answering.add(cardId);
    try {
      await this.write((pending) => pending.filter((each) => each.card.id !== cardId));
      this.ports.changed();
      const { card } = item;
      const answered = (
        outcome: Parameters<typeof renderAssistantChangeAnswer>[1],
      ): AssistantAnswer => ({
        text: renderAssistantChangeAnswer(card, outcome),
        decision: {
          id: card.id,
          kind: "assistant-change",
          title: card.title.slice(0, DECISION_LIMITS.title),
          outcome: outcome.kind === "refused" ? "declined" : "approved",
        },
      });
      if (!confirmed) return answered({ kind: "refused" });
      try {
        const request = parseCustomAgentRequest(item.request);
        await this.recheck(request);
        const result = await this.ports.apply(request);
        return answered({ kind: "done", detail: this.doneText(request, item.card, result) });
      } catch (cause) {
        return answered({ kind: "failed", reason: diagnosticMessage(cause) });
      }
    } finally {
      this.answering.delete(cardId);
      this.ports.changed();
    }
  }

  private doneText(
    request: CustomAgentRequest,
    card: AssistantChangeCard,
    result: CustomAgentResponse,
  ): string {
    const problem = result.problem ? ` But: ${result.problem}` : "";
    if (request.type === "create-side") {
      if (!result.agent) throw new Error("The side chat was not saved.");
      return `Side chat ${result.agent.name}, address side:${result.agent.id}.${problem}`;
    }
    if (request.type === "delete" || result.deleted)
      return `${card.assistant} is deleted for good. It was assistant:${"id" in request ? request.id : ""}.${problem}`;
    const agent = result.agent;
    if (!agent) throw new Error("The assistant was not saved.");
    return `${agent.name}, address assistant:${agent.id}.${problem}`;
  }

  /** Why this caller may not manage assistants at all, or undefined. */
  private refusedCaller(caller: AssistantCaller): string | undefined {
    if (caller.kind === "assistant")
      return "Only Relay and a campaign's Work Owner manage assistants.";
    return undefined;
  }

  private async prepare(caller: AssistantCaller, args: ChangeArgs, defaults: CallerDefaults) {
    if (args.action === "create_side_chat") return this.prepareSideChat(caller, args, defaults);
    if (
      caller.kind === "assistant" &&
      args.assistant &&
      bare(args.assistant, "assistant") === caller.id
    )
      throw new Error("An assistant cannot change, pause or delete the chat it runs in.");
    const refused = this.refusedCaller(caller);
    if (refused) throw new Error(refused);
    if (caller.kind === "assistant")
      throw new Error("Only Relay and a campaign's Work Owner manage assistants.");
    if (args.action === "create") return this.prepareCreate(caller, args, defaults);
    if (!args.assistant) throw new Error("Name the assistant to change by its id in assistant.");
    const named = bare(bare(args.assistant, "assistant"), "side");
    const target = this.ports.summaries().find((agent) => agent.id === named && !agent.archived);
    if (!target) throw new Error("There is no such assistant. code60_list_assistants lists them.");
    // Nothing an agent asks changes a side chat or turns it into an assistant.
    if (isSide(target)) throw new Error(SIDE_CHAT_NOT_ASSISTANT);
    if (caller.kind === "work-owner" && target.campaign !== caller.campaignId)
      throw new Error("A Work Owner manages only its own campaign's assistants.");
    if (target.campaign && !this.ports.campaigns().some(({ id }) => id === target.campaign))
      throw new Error("Its campaign is archived or not available.");
    const agent = await this.ports.get(target.id);
    const busy = this.ports.busy(agent.id);
    const card = (
      fields: Partial<AssistantChangeCard> & Pick<AssistantChangeCard, "title" | "confirm">,
    ) =>
      ({
        id: randomUUID(),
        action: args.action as AssistantChangeAction,
        assistant: agent.name,
        fields: [],
        warnings: [],
        danger: false,
        ...fields,
      }) satisfies AssistantChangeCard;
    const identity = { id: agent.id, revision: agent.revision };
    const working = (what: string) =>
      busy ? ` It is working now: ${what} stops its current turn first.` : "";
    switch (args.action) {
      case "pause":
        if (agent.paused) throw new Error(`${agent.name} is already paused.`);
        return {
          card: card({
            title: `Pause assistant ${agent.name}`,
            confirm: "Pause",
            about: `${agent.name} takes no messages and its schedules stop until you resume it.${working("pausing")}`,
          }),
          request: { type: "pause", ...identity } as const,
        };
      case "resume":
        if (!agent.paused) throw new Error(`${agent.name} is not paused.`);
        return {
          card: card({
            title: `Resume assistant ${agent.name}`,
            confirm: "Resume",
            about: `${agent.name} takes messages again, and the schedules the pause stopped start again.`,
          }),
          request: { type: "resume", ...identity } as const,
        };
      case "delete":
        return {
          card: card({
            title: `Delete assistant ${agent.name}`,
            confirm: "Delete",
            danger: true,
            about: `${agent.name} is deleted for good. Its chat history and its schedules are lost.${working("deleting")}`,
          }),
          request: { type: "delete", ...identity } as const,
        };
      default:
        return this.prepareEdit(args, agent, busy, card);
    }
  }

  /** A side chat for a campaign: only its campaign is named, and the person confirms it. */
  private prepareSideChat(caller: AssistantCaller, args: ChangeArgs, defaults: CallerDefaults) {
    if (caller.kind === "assistant") throw new Error(SIDE_CHAT_CREATORS);
    const { action: _, campaign: wantedCampaign, ...extra } = args;
    if (Object.values(extra).some((value) => value !== undefined)) throw new Error(SIDE_CHAT_BARE);
    const wanted = wantedCampaign ? bare(wantedCampaign, "campaign") : undefined;
    if (caller.kind === "work-owner" && wanted && wanted !== caller.campaignId)
      throw new Error("A Work Owner asks for side chats only in its own campaign.");
    const campaignId = caller.kind === "work-owner" ? caller.campaignId : wanted;
    if (!campaignId) throw new Error("A side chat belongs to a campaign: name one in campaign.");
    const campaign = this.ports.campaigns().find(({ id }) => id === campaignId);
    if (!campaign)
      throw new Error("There is no open campaign with that id. code60_list_campaigns lists them.");
    if (this.ports.summaries().length >= MAX_AGENTS) throw new Error(CATALOG_FULL);
    // The calling chat's provider and model, as for an assistant an agent asks for.
    const provider = defaults.provider ?? this.ports.primaryProvider();
    if (provider) this.checkProvider(provider);
    const model = defaults.provider ? defaults.model : undefined;
    const card: AssistantChangeCard = {
      id: randomUUID(),
      action: "create",
      title: `Create a side chat in ${campaign.title}`,
      assistant: "Side chat",
      fields: [
        { label: "Where", value: `Campaign ${campaign.title}` },
        { label: "Provider", value: provider ?? "The primary provider" },
        { label: "Model", value: model ?? "The provider's default" },
      ],
      warnings: [],
      danger: false,
      confirm: "Create",
    };
    const request: CustomAgentRequest = {
      type: "create-side",
      campaign: campaignId,
      ...(provider && provider !== this.ports.primaryProvider() ? { provider } : {}),
      ...(model ? { model } : {}),
    };
    return { card, request };
  }

  private async prepareCreate(
    caller: Exclude<AssistantCaller, { kind: "assistant" }>,
    args: ChangeArgs,
    defaults: CallerDefaults,
  ) {
    if (!args.name || !args.instructions)
      throw new Error("Give the new assistant a name and instructions (what it looks after).");
    if (args.removeSchedule)
      throw new Error("removeSchedule is for edit; leave schedule out instead.");
    const wanted = args.campaign ? bare(args.campaign, "campaign") : undefined;
    if (caller.kind === "work-owner" && wanted && wanted !== caller.campaignId)
      throw new Error("A Work Owner adds assistants only to its own campaign.");
    const campaignId = caller.kind === "work-owner" ? caller.campaignId : wanted;
    const campaign = campaignId
      ? this.ports.campaigns().find(({ id }) => id === campaignId)
      : undefined;
    if (campaignId && !campaign)
      throw new Error("There is no open campaign with that id. code60_list_campaigns lists them.");
    this.checkName(args.name, campaignId);
    const provider = args.provider ?? defaults.provider ?? this.ports.primaryProvider();
    if (provider) this.checkProvider(provider);
    // The calling chat's model only fits its own provider.
    const model = args.model ?? (provider === defaults.provider ? defaults.model : undefined);
    const goal = args.schedule && {
      statement: statement(args.instructions),
      everyMinutes: args.schedule.everyMinutes,
      onlyIfChanged: args.schedule.onlyIfChanged ?? true,
    };
    const warnings = [...this.scheduleWarning(goal)];
    const members = this.ports
      .summaries()
      .filter(
        (agent) => !agent.archived && !isSide(agent) && campaignId && agent.campaign === campaignId,
      ).length;
    if (campaign && members >= ASSISTANT_TOOL_LIMITS.warnAssistants)
      warnings.push(`${campaign.title} already has ${members} assistants.`);
    const card: AssistantChangeCard = {
      id: randomUUID(),
      action: "create",
      title: `Create assistant ${args.name}`,
      assistant: args.name,
      fields: [
        { label: "Name", value: args.name },
        { label: "Instructions", value: args.instructions },
        {
          label: "Where",
          value: campaign ? `Campaign ${campaign.title}` : "Custom Assistants (across projects)",
        },
        { label: "Provider", value: provider ?? "The primary provider" },
        { label: "Model", value: model ?? "The provider's default" },
        { label: "Schedule", value: scheduleText(goal) },
      ],
      warnings,
      danger: false,
      confirm: "Create",
    };
    const request: CustomAgentRequest = {
      type: "create",
      name: args.name,
      instructions: args.instructions,
      ...(campaignId ? { campaign: campaignId } : {}),
      ...(provider && provider !== this.ports.primaryProvider() ? { provider } : {}),
      ...(model ? { model } : {}),
      ...(goal ? { goal: { ...goal, runNow: false } } : {}),
    };
    return { card, request };
  }

  private async prepareEdit(
    args: ChangeArgs,
    agent: CustomAgent,
    busy: boolean,
    card: (
      fields: Partial<AssistantChangeCard> & Pick<AssistantChangeCard, "title" | "confirm">,
    ) => AssistantChangeCard,
  ) {
    if (busy)
      throw new Error(`${agent.name} is working now. Change it once its turn ends and it is idle.`);
    if (args.schedule && args.removeSchedule)
      throw new Error("Give either schedule or removeSchedule, not both.");
    const fields: AssistantChangeCard["fields"] = [];
    const name = args.name ?? agent.name;
    if (name !== agent.name) {
      this.checkName(name, agent.campaign, agent.id);
      fields.push({ label: "Name", value: name, old: agent.name });
    }
    const instructions = args.instructions ?? agent.instructions;
    if (instructions !== agent.instructions)
      fields.push({ label: "Instructions", value: instructions, old: agent.instructions });
    // Its own saved provider, not the one its open chat runs on: one that follows the primary
    // stays unpinned unless the edit names a provider.
    const own = await this.ports.ownProvider(agent.id);
    const primary = this.ports.primaryProvider();
    const provider = args.provider ?? own;
    if (args.provider) this.checkProvider(args.provider);
    if ((provider ?? primary) !== (own ?? primary))
      fields.push({
        label: "Provider",
        value: provider ?? "The primary provider",
        old: own ?? primary ?? "The primary provider",
      });
    const model = args.model ?? agent.model;
    if (model !== agent.model)
      fields.push({
        label: "Model",
        value: model ?? "The provider's default",
        old: agent.model ?? "The provider's default",
      });
    const before = await this.ports.checkIn(agent.id);
    const after: AssistantGoal | null | undefined = args.removeSchedule
      ? null
      : args.schedule && {
          statement: before?.statement ?? statement(instructions),
          everyMinutes: args.schedule.everyMinutes,
          onlyIfChanged: args.schedule.onlyIfChanged ?? before?.onlyIfChanged ?? true,
        };
    const scheduleChanged =
      after !== undefined && scheduleText(after ?? undefined) !== scheduleText(before);
    if (scheduleChanged)
      fields.push({
        label: "Schedule",
        value: scheduleText(after ?? undefined),
        old: scheduleText(before),
      });
    if (!fields.length) throw new Error(`Nothing would change: ${agent.name} already has these.`);
    const request: CustomAgentRequest = {
      type: "edit",
      id: agent.id,
      revision: agent.revision,
      name,
      instructions,
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      ...(scheduleChanged ? { schedule: after ?? null } : {}),
    };
    return {
      card: card({
        title: `Change assistant ${agent.name}`,
        confirm: "Save changes",
        fields,
        warnings: scheduleChanged ? this.scheduleWarning(after ?? undefined) : [],
      }),
      request,
    };
  }

  /** What the card warns of a schedule that runs very often. */
  private scheduleWarning(goal: AssistantGoal | undefined): string[] {
    return goal && goal.everyMinutes < ASSISTANT_TOOL_LIMITS.warnEveryMinutes
      ? [
          `It checks in every ${scheduleInterval(goal.everyMinutes)}, more often than every ${ASSISTANT_TOOL_LIMITS.warnEveryMinutes} minutes.`,
        ]
      : [];
  }

  /** Refuses a name another assistant in the same campaign, or among the global ones, has. */
  private checkName(name: string, campaign: string | undefined, except?: string): void {
    const clash = this.ports.summaries().find(
      (agent) =>
        !agent.archived &&
        // A side chat's title is not a name: it may match an assistant's.
        !isSide(agent) &&
        agent.id !== except &&
        agent.campaign === campaign &&
        sameName(agent.name, name),
    );
    if (clash)
      throw new Error(
        campaign
          ? `This campaign already has an assistant named ${clash.name}.`
          : `There is already a global assistant named ${clash.name}.`,
      );
  }

  private checkProvider(provider: string): void {
    const connected = this.ports.providers();
    if (!connected.includes(provider))
      throw new Error(
        `${provider} is not a connected provider. Connected: ${connected.join(", ") || "none"}.`,
      );
  }

  /** Checks a confirmed change again against the assistants as they are now. */
  private async recheck(request: CustomAgentRequest): Promise<void> {
    // A provider the card named may have been disconnected while it waited.
    const kept =
      request.type === "edit" && request.provider === (await this.ports.ownProvider(request.id));
    if (
      (request.type === "create" || request.type === "edit" || request.type === "create-side") &&
      request.provider &&
      !kept &&
      !this.ports.providers().includes(request.provider)
    )
      throw new Error(
        `${request.provider} is no longer a connected provider. Ask again for a new card.`,
      );
    if (request.type === "create" || request.type === "create-side") {
      if (request.campaign && !this.ports.campaigns().some(({ id }) => id === request.campaign))
        throw new Error("Its campaign is archived or not available now.");
      if (request.type === "create") this.checkName(request.name, request.campaign);
      return;
    }
    if (!("revision" in request)) return;
    const now = this.ports.summaries().find((agent) => agent.id === request.id);
    if (!now || now.archived) throw new Error("The assistant is gone or archived now.");
    if (now.revision !== request.revision)
      throw new Error("The assistant changed while the card waited. Ask again for a new card.");
    if (request.type === "edit") this.checkName(request.name, now.campaign, now.id);
  }

  private async read(): Promise<Pending[]> {
    if (this.pending) return this.pending;
    const path = join(await this.ports.root(), "changes.json");
    let raw: unknown;
    try {
      raw = await readRelayState(path, LIMIT);
    } catch (cause) {
      if (storageCode(cause) !== "ENOENT") throw cause;
      raw = undefined;
    }
    this.pending ??= raw === undefined ? [] : fileSchema.parse(raw).pending;
    this.stored ??= raw;
    return this.pending;
  }

  private write(change: (pending: Pending[]) => Pending[]): Promise<void> {
    const result = this.tail.then(async () => {
      const next = change(await this.read());
      const value = fileSchema.parse({ format: 1, pending: next });
      await writeRelayState(
        join(await this.ports.root(), "changes.json"),
        value,
        this.stored,
        LIMIT,
      );
      this.pending = value.pending;
      this.stored = value;
    });
    this.tail = result.catch(() => {});
    return result;
  }
}

/** The model a chat's session runs on now, as its model menu names the value. */
export function runModel(
  state:
    | {
        settings?:
          | { controls: { category?: string | undefined; currentValue: string }[] }
          | null
          | undefined;
      }
    | null
    | undefined,
): string | undefined {
  return state?.settings?.controls.find((control) => control.category === "model")?.currentValue;
}

/** The cards a chat's snapshot carries: absent when there are none. */
export function assistantCardView(cards: AssistantChangeCard[] | undefined): {
  assistantCards?: AssistantChangeCard[];
} {
  return cards?.length ? { assistantCards: cards } : {};
}

/** A project chat as its cards see it: the campaign it leads, and whether it still does. */
interface CardChat {
  campaign?: { id: string } | undefined;
  archived: boolean;
  revoked: boolean;
}

/**
 * The campaign a chat shows assistant cards for: only its current Work Owner's chat, never an
 * archived or replaced earlier one, nor a chat outside a campaign.
 */
const cardCampaign = (chat: CardChat) =>
  chat.archived || chat.revoked ? undefined : chat.campaign;

/** The assistant cards a project chat shows: its campaign's, when it is the current Work Owner. */
export function workOwnerCards(
  chat: CardChat,
  changes: Pick<AssistantChanges, "cards">,
): AssistantChangeCard[] {
  const campaign = cardCampaign(chat);
  return campaign ? changes.cards(`campaign:${campaign.id}`) : [];
}

/**
 * The person's answer to a card in a Work Owner's chat, sent as their message there. Any other
 * chat has no cards.
 */
export function answerInChat<T>(
  changes: Pick<AssistantChanges, "answer">,
  chat: CardChat,
  request: { cardId: string; confirmed: boolean },
  send: (text: string, decision: DecisionRef) => Promise<T>,
): Promise<T> {
  const campaign = cardCampaign(chat);
  if (!campaign) return Promise.reject(new Error("This chat has no assistant cards."));
  return changes
    .answer(`campaign:${campaign.id}`, request.cardId, request.confirmed)
    .then(({ text, decision }) => send(text, decision));
}
