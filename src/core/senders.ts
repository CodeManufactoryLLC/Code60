import {
  type Actor,
  agentActor,
  type InternalPromptId,
  PERSON,
  type PromptSender,
  SYSTEM,
  systemActor,
} from "../contracts/index.js";
import { catalogPart } from "./kernel/index.js";

/**
 * Who sends each prompt Code60 generates itself. Every one is `automatic`, so transcripts and
 * memory keep treating it as not typed by the person; the envelope adds which part of Code60
 * sent it, whose words it carries and whether the receiver may act on them.
 */

/** Worker results, batched for their orchestrator. The excerpts are the workers' words: data. */
export function workerUpdatesSender(
  promptId: "worker.updates.project" | "worker.updates.relay",
  template?: string,
  taskId?: string,
): PromptSender {
  return {
    channel: "worker-update",
    from: SYSTEM,
    automatic: true,
    part: catalogPart(
      promptId,
      { kind: "quoted", author: agentActor("worker"), authority: "data-only" },
      template,
    ),
    ...(taskId === undefined ? {} : { trace: { taskId } }),
  };
}

/** Runs of schedules the conversation owns came due. */
export function scheduleRunSender(): PromptSender {
  return {
    channel: "timer",
    from: SYSTEM,
    automatic: true,
    part: catalogPart("task.schedule-run", {
      kind: "notice",
      author: SYSTEM,
      authority: "may-instruct",
    }),
  };
}

/** The person pressed a button (Accept plan, Continue); Code60 says so on their behalf. */
export function personActionSender(promptId: InternalPromptId, template?: string): PromptSender {
  return {
    channel: "update",
    from: SYSTEM,
    onBehalfOf: PERSON,
    automatic: true,
    part: catalogPart(
      promptId,
      { kind: "instruction", author: SYSTEM, authority: "may-instruct" },
      template,
    ),
  };
}

/** Review feedback or a conflict the person asked to have worked on. The words are theirs. */
export function reviewSender(promptId: InternalPromptId, template?: string): PromptSender {
  return {
    channel: "update",
    from: SYSTEM,
    onBehalfOf: PERSON,
    automatic: true,
    part: catalogPart(
      promptId,
      { kind: "instruction", author: PERSON, authority: "may-instruct" },
      template,
    ),
  };
}

/** A brief from one named part of Code60: the Debugger Supervisor or the Factory line. */
export function briefSender(from: Actor = systemActor("supervisor")): PromptSender {
  return {
    channel: "brief",
    from,
    automatic: true,
    part: { kind: "data", author: from, authority: "data-only" },
  };
}

/** The id of the part of Code60 that sends a conversation its waiting mail. */
export const MAIL_SENDER_ID = "mailbox";

/**
 * A batch of mail from the conversation's mailbox, sent at its next free turn. The messages are
 * their senders' words, carried as data; the batch text frames each one by its stored trust mark.
 */
export function mailSender(): PromptSender {
  const from: Actor = { ...SYSTEM, id: MAIL_SENDER_ID };
  return {
    channel: "update",
    from,
    automatic: true,
    part: catalogPart("mailbox.batch", { kind: "quoted", author: from, authority: "data-only" }),
  };
}

/** The catalogued text each kind of Work Owner item is sent as. */
const SPEC_CHAT_PROMPTS = {
  decision: "spec.chat-decision",
  "factory-note": "spec.chat-factory-note",
  "relay-message": "spec.chat-relay-message",
  "build-question": "spec.chat-build-question",
  "gate-request": "spec.gate-request",
} as const satisfies Record<string, InternalPromptId>;

/**
 * What a Work Owner is sent between its turns: a decision of its spec's build, a Factory note or a
 * question its build waits on, or a gate's request to write its next step, all from the Factory
 * line, or a message the built-in Relay sent it. A project chat that started a workflow gets that
 * workflow's questions the same way. The decision, the question, the gate's request and Relay's
 * request may be acted on; the data inside each is framed as data by its catalogued wrapper.
 */
export function specChatSender(kind: keyof typeof SPEC_CHAT_PROMPTS): PromptSender {
  const from = kind === "relay-message" ? agentActor("relay") : systemActor("line");
  return {
    channel: "update",
    from,
    automatic: true,
    part: catalogPart(SPEC_CHAT_PROMPTS[kind], {
      kind: "instruction",
      author: from,
      authority: "may-instruct",
    }),
  };
}
