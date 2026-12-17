import { z } from "zod";

/**
 * The one envelope for every prompt Code60 sends to a model and every tool call an agent makes
 * into Code60. It says who sent a message, to whom, on whose behalf, which work it belongs to and
 * what the delivered text was built from. Run records store it on the `prompt` event, so the
 * record of a turn is the text the model received, not only what was typed.
 */

/** What a sender or author is. Agents never set this; Code60 stamps it from its own state. */
export const ACTOR_ROLES = [
  "relay",
  "chat",
  "assistant",
  "worker",
  "verifier",
  "coordinator",
  "reviewer",
  "supervisor",
  "line",
  "helper",
] as const;
export type ActorRole = (typeof ACTOR_ROLES)[number];

/**
 * One vocabulary for who acted. `person` is the user, `system` is Code60 itself (optionally one
 * named part of it, such as the Factory `line` or the Debugger `supervisor`), and `agent` is a
 * model session in a role. `id` names the chat, run or workflow the actor is, when there is one.
 */
export const actorSchema = z.strictObject({
  kind: z.enum(["person", "system", "agent"]),
  role: z.enum(ACTOR_ROLES).optional(),
  id: z.string().min(1).max(128).optional(),
});
export type Actor = z.infer<typeof actorSchema>;

export const PERSON: Actor = { kind: "person" };
export const SYSTEM: Actor = { kind: "system" };
export const agentActor = (role: ActorRole, id?: string): Actor => ({
  kind: "agent",
  role,
  ...(id === undefined ? {} : { id }),
});
export const systemActor = (role: ActorRole): Actor => ({ kind: "system", role });

/** A short label for an actor, for transcripts and records: "You", "Relay", "Code60 (line)". */
export function actorLabel(actor: Actor): string {
  if (actor.kind === "person") return "You";
  const role = actor.role === undefined ? undefined : ACTOR_ROLE_LABELS[actor.role];
  if (actor.kind === "system") return role ? `Code60 (${role.toLowerCase()})` : "Code60";
  return role ?? "Agent";
}
const ACTOR_ROLE_LABELS: Record<ActorRole, string> = {
  relay: "Relay",
  chat: "Project chat",
  assistant: "Assistant",
  worker: "Worker",
  verifier: "Verifier",
  coordinator: "Coordinator",
  reviewer: "Reviewer",
  supervisor: "Supervisor",
  line: "Factory line",
  helper: "Helper",
};

/** The path a message travels. One name per channel, shared by every mediator. */
export const MESSAGE_CHANNELS = [
  /** A person's message to a chat, Relay or an assistant. */
  "request",
  /** An orchestrator's prompt to a worker: dispatch, send and resume. */
  "dispatch",
  /** Worker results delivered to their orchestrator. */
  "worker-update",
  /** Code60's own updates: accepted plan, review feedback, conflicts, continue. */
  "update",
  /** A timer the agent set waking it. */
  "timer",
  /** A Debugger incident brief or a Factory line request to Relay. */
  "brief",
  /** A fresh session's first turn after the earlier session was lost. */
  "handoff",
  /** A workflow worker, verifier or coordinator turn. */
  "workflow",
  /** A one-turn helper: title, overview, review, draft, memory. */
  "helper",
  /** An agent's call into a Code60 tool or a connector. */
  "tool",
] as const;
export type MessageChannel = (typeof MESSAGE_CHANNELS)[number];

export const MESSAGE_INTENTS = ["instruct", "report", "ask", "answer", "control"] as const;

/**
 * The ids that tie a message to the work it belongs to. `traceId` is the outermost one that
 * exists: the spec, else the workflow, else the chat's first run. It is derived, never minted.
 */
export const messageTraceSchema = z.strictObject({
  traceId: z.string().min(1).max(128),
  specId: z.string().min(1).max(128).optional(),
  itemId: z.string().min(1).max(128).optional(),
  workflowId: z.string().min(1).max(128).optional(),
  taskId: z.string().min(1).max(128).optional(),
  runId: z.string().min(1).max(128).optional(),
  chatId: z.string().min(1).max(128).optional(),
  /** The message this one answers or was caused by. */
  causedBy: z.string().min(1).max(128).optional(),
});
export type MessageTrace = z.infer<typeof messageTraceSchema>;

export const MESSAGE_PART_KINDS = [
  /** The Operating Contract and role instructions. */
  "contract",
  /** The person's global rules and assistant rules. */
  "rules",
  /** Recalled memory and knowledge context. */
  "memory",
  /** A Code60 notice: heading, resume notice, handoff wrapper. */
  "notice",
  /** Text the receiver is meant to act on. */
  "instruction",
  /** Structured facts for the turn. */
  "data",
  /** Another party's words, carried as evidence. */
  "quoted",
] as const;

/**
 * One piece of the delivered text, in delivered order. `author` is who wrote the words, which is
 * not always the sender. `authority` says whether the receiver may act on them. A catalogued
 * piece names its prompt and the fingerprint of the template used; `edited` marks a template the
 * person changed, which no eval record covers.
 */
export const messagePartSchema = z.strictObject({
  kind: z.enum(MESSAGE_PART_KINDS),
  author: actorSchema,
  authority: z.enum(["may-instruct", "data-only"]),
  promptId: z.string().min(1).max(128).optional(),
  fingerprint: z
    .string()
    .regex(/^sha256:[a-f0-9]{64}$/)
    .optional(),
  edited: z.literal(true).optional(),
  /** Ids of the memories, findings or records the piece was built from. */
  sourceIds: z.array(z.string().min(1).max(256)).max(256).optional(),
  chars: z.number().int().nonnegative(),
});
export type MessagePart = z.infer<typeof messagePartSchema>;

export const AGENT_MESSAGE_VERSION = 1;

export const agentMessageSchema = z.strictObject({
  v: z.literal(AGENT_MESSAGE_VERSION),
  id: z.string().min(1).max(128),
  channel: z.enum(MESSAGE_CHANNELS),
  intent: z.enum(MESSAGE_INTENTS),
  from: actorSchema,
  to: actorSchema,
  /** Whose authority the sender acts under, when it is not its own. */
  onBehalfOf: actorSchema.optional(),
  trace: messageTraceSchema,
  parts: z.array(messagePartSchema).max(64),
  /** The exact text sent, kept once by content hash in the record store's blobs. */
  delivered: z.strictObject({
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    chars: z.number().int().nonnegative(),
  }),
});
export type AgentMessage = z.infer<typeof agentMessageSchema>;

/** What a caller knows about a message before its text is final. */
export type MessageHeader = Pick<AgentMessage, "channel" | "intent" | "from" | "to" | "trace"> &
  Partial<Pick<AgentMessage, "onBehalfOf">>;

/**
 * One isolated helper turn (a title, an overview, a review, a draft, a memory extraction), as the
 * record store's helper ledger keeps it. Helpers have no run, so this is their whole record: what
 * was sent, how the turn ended and, when it is kept, the reply.
 */
export const helperTurnSchema = z.strictObject({
  at: z.string().max(64),
  promptId: z.string().min(1).max(128),
  helperKind: z.string().min(1).max(64),
  /** The agent's stop reason; absent when the turn failed or was cancelled before it ended. */
  stopReason: z.string().max(64).optional(),
  message: agentMessageSchema,
  /** False when the delivered text was not kept, as for memory extraction over a transcript. */
  textKept: z.boolean(),
  reply: z
    .strictObject({
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      chars: z.number().int().nonnegative(),
    })
    .optional(),
});
export type HelperTurn = z.infer<typeof helperTurnSchema>;

/** A text with the parts it was built from, such as the context sent ahead of each request. */
export interface DescribedText {
  text: string;
  parts: readonly MessagePart[];
}

/**
 * Who a prompt comes from, when it is not simply the person typing. `automatic` marks text
 * Code60 generated itself; `part` describes the prompt text when it is not the sender's own
 * instruction, such as worker results carried as data.
 */
export interface PromptSender {
  channel: MessageChannel;
  from: Actor;
  onBehalfOf?: Actor | undefined;
  automatic?: boolean;
  part?: MessagePartInput;
  trace?: Partial<MessageTrace>;
}

/** The sender behind the legacy `origin` bit: Code60 itself, or the person. */
export function promptSender(origin: "automatic" | PromptSender | undefined): PromptSender {
  if (origin === undefined) return { channel: "request", from: PERSON };
  if (origin === "automatic") return { channel: "update", from: SYSTEM, automatic: true };
  return origin;
}

/** A part before its length is known: the builder measures the text it is given. */
export type MessagePartInput = Omit<MessagePart, "chars">;
