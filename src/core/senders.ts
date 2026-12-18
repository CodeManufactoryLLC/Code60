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

/** A goal Relay or a Custom Assistant owns came up for a check-in, and something it watches changed. */
export function goalCheckInSender(): PromptSender {
  return {
    channel: "timer",
    from: SYSTEM,
    automatic: true,
    part: catalogPart("task.goal-check-in", {
      kind: "notice",
      author: SYSTEM,
      authority: "may-instruct",
    }),
  };
}

/** A timer the agent set for itself has come due. */
export function timerWakeSender(): PromptSender {
  return {
    channel: "timer",
    from: SYSTEM,
    automatic: true,
    part: catalogPart("task.timer-wake", {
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

/**
 * What a spec chat is sent between its turns: a decision of its spec's build or a Factory note,
 * both from the Factory line, or a message the built-in Relay sent it. The decision and Relay's
 * request may be acted on; a note's record is data inside its catalogued wrapper.
 */
export function specChatSender(kind: "decision" | "factory-note" | "relay-message"): PromptSender {
  const from = kind === "relay-message" ? agentActor("relay") : systemActor("line");
  return {
    channel: "update",
    from,
    automatic: true,
    part: catalogPart(
      kind === "decision"
        ? "spec.chat-decision"
        : kind === "factory-note"
          ? "spec.chat-factory-note"
          : "spec.chat-relay-message",
      { kind: "instruction", author: from, authority: "may-instruct" },
    ),
  };
}
