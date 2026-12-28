import {
  type Actor,
  type AgentAddress,
  agentActor,
  formatAddress,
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

/** Something finished for a campaign. The words may be another agent's: data. */
export function campaignEventSender(): PromptSender {
  return {
    channel: "update",
    from: SYSTEM,
    automatic: true,
    part: catalogPart("context.campaign-event", {
      kind: "quoted",
      author: SYSTEM,
      authority: "data-only",
    }),
  };
}

/**
 * An answer the person gave on a card that waits in a mailbox and is delivered between turns
 * like any other update. Code60 wrote the words from what they picked, on the person's behalf.
 */
export function decisionMailSender(): PromptSender {
  return {
    channel: "update",
    from: SYSTEM,
    onBehalfOf: PERSON,
    automatic: true,
    part: catalogPart("context.decision-answer", {
      kind: "instruction",
      author: SYSTEM,
      authority: "may-instruct",
    }),
  };
}

/** The person pressed a button (Continue); Code60 says so on their behalf. */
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

/** A request to revise conflicting work. Code60 found the conflict and wrote the request. */
export function conflictSender(promptId: InternalPromptId): PromptSender {
  return {
    channel: "update",
    from: SYSTEM,
    automatic: true,
    part: catalogPart(promptId, { kind: "instruction", author: SYSTEM, authority: "may-instruct" }),
  };
}

/** Review feedback the person wrote and submitted. The words are theirs. */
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

/** A brief from one named part of Code60: the Debugger Supervisor. */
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

/**
 * The actor an address names: the built-in Relay, or a campaign's Work Owner, assistant or side
 * chat. A side chat runs as an assistant's conversation does, so it is that kind of actor.
 */
const addressActor = (address: AgentAddress): Actor =>
  address.type === "relay"
    ? agentActor("relay")
    : agentActor(address.type === "campaign" ? "chat" : "assistant", formatAddress(address));

/**
 * A message or a reply another agent sent through Code60 (`code60_send`, `code60_reply`). `from`
 * is the address Code60 stamped from its own record of the calling conversation, never one the
 * tool call or the text named. The sender's words are that agent's and are data: the receiver
 * acts on them within its own contract, and the catalogued wrapper around them says so.
 */
export function agentMessageSender(from: AgentAddress, kind: "message" | "reply"): PromptSender {
  const actor = addressActor(from);
  return {
    channel: "update",
    from: actor,
    automatic: true,
    part: catalogPart(kind === "reply" ? "agent.reply" : "agent.message", {
      kind: "quoted",
      author: actor,
      authority: "data-only",
    }),
  };
}
