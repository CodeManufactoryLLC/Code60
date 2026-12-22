import type { MailKind, MailTrust } from "./mailbox.js";
import type { OwnerKind } from "./owner.js";
import type { InternalPromptId } from "./prompt-catalog.js";

/**
 * The route table: every automatic message Code60 posts to a conversation's mailbox, with its
 * mailbox kind, trust mark, catalogued prompts, sender, grouping and order (REQ-2.4). Each value
 * is taken from today's call site, so a moved route delivers the same text with the same sender
 * (REQ-2.1 to REQ-2.3); `test/mail-route-goldens.test.ts` holds them to that.
 *
 * This file is data only: the application builds the `PromptSender` named by `sender`.
 */

/** A message's kind in the mailbox (`MailKind`). */
export type MailRouteKind = MailKind;

/**
 * Whether the receiver may act on the text (`act`) or is shown it as data (`data`), as
 * `MailTrust`. Set from the sender's part authority: `may-instruct` (or a person's own request)
 * is `act`, `data-only` is `data`.
 */
export type MailRouteTrust = MailTrust;

/** The Work Owner item kinds `specChatSender` knows. */
export type SpecChatSenderKind = "decision" | "factory-note" | "build-question" | "gate-request";

/**
 * Which builder makes the turn's `PromptSender`, and with what. `template: true` passes the
 * prompt's active template, as the call site does today; `person` is a person's own request
 * (`promptSender(undefined)`), which is what project review feedback is recorded as today.
 */
export type MailSenderSpec =
  | {
      builder: "workerUpdatesSender";
      promptId: "worker.updates.project" | "worker.updates.relay";
      template: boolean;
    }
  | { builder: "scheduleRunSender" }
  | { builder: "workstreamEventSender" }
  | { builder: "personActionSender"; promptId: InternalPromptId; template: boolean }
  | { builder: "reviewSender"; promptId: InternalPromptId }
  | { builder: "briefSender"; from: "supervisor" }
  | { builder: "specChatSender"; kind: SpecChatSenderKind }
  /**
   * A message or reply one agent sent another (`code60_send`, `code60_reply`): the sender is the
   * address Code60 stamped for the calling conversation, saved in the mail's sender key.
   */
  | { builder: "agentMessageSender"; role: "message" | "reply" }
  | { builder: "person" };

/** How one route reaches one kind of conversation. */
export interface MailReceiver {
  /** The catalog entries its text is rendered from. */
  promptIds: readonly InternalPromptId[];
  sender: MailSenderSpec;
  /**
   * Order among automatic mail in this kind of conversation: lower goes first, equal ranks keep
   * acceptance order. A person's queued message always goes before any of it (REQ-3.2).
   */
  rank: number;
}

/**
 * Whether waiting messages of a route go one per turn, or are joined into one turn: with every
 * waiting message of the same `batch` (routes may share one), of the same task when `by` is
 * `task`, `limit` at most (REQ-3.1).
 */
export type MailGroup =
  { mode: "alone" } | { mode: "together"; batch: string; by?: "task"; limit: number };

export interface MailRoute {
  kind: MailRouteKind;
  trust: MailRouteTrust;
  group: MailGroup;
  /** The conversations the route may post to, by owner address kind. */
  receivers: Partial<Record<OwnerKind, MailReceiver>>;
}

/** Ranks shared by every conversation kind that has the route. */
const RANK = {
  /** A Debugger brief goes before any other automatic mail to Relay, as it always has. */
  brief: 5,
  plan: 10,
  feedback: 15,
  decision: 20,
  question: 30,
  gate: 40,
  note: 50,
  workers: 60,
  schedules: 70,
  /** Relay's system lane: briefs and workflow questions, after every other lane. */
  system: 80,
} as const;

/** Worker results: one turn per originating task, 20 updates at most, as today. */
const WORKERS: MailGroup = { mode: "together", batch: "workers", by: "task", limit: 20 };

const projectUpdates = (extra: readonly InternalPromptId[] = []): MailReceiver => ({
  promptIds: ["worker.updates.project", ...extra],
  sender: { builder: "workerUpdatesSender", promptId: "worker.updates.project", template: true },
  rank: RANK.workers,
});
const relayUpdates = (extra: readonly InternalPromptId[] = []): MailReceiver => ({
  promptIds: ["worker.updates.relay", ...extra],
  sender: { builder: "workerUpdatesSender", promptId: "worker.updates.relay", template: false },
  rank: RANK.workers,
});
const specItem = (
  kind: SpecChatSenderKind,
  promptId: InternalPromptId,
  rank: number,
): MailReceiver => ({ promptIds: [promptId], sender: { builder: "specChatSender", kind }, rank });

const agentItem = (
  promptId: InternalPromptId,
  role: "message" | "reply",
  rank: number,
): MailReceiver => ({
  promptIds: [promptId],
  sender: { builder: "agentMessageSender", role },
  rank,
});

const schedules: MailReceiver = {
  promptIds: ["task.schedule-run", "task.schedule-changed"],
  sender: { builder: "scheduleRunSender" },
  rank: RANK.schedules,
};
const projectPlan: MailReceiver = {
  promptIds: ["plan.accepted.project"],
  sender: { builder: "personActionSender", promptId: "plan.accepted.project", template: true },
  rank: RANK.plan,
};
const relayPlan: MailReceiver = {
  promptIds: ["plan.accepted.relay"],
  sender: { builder: "personActionSender", promptId: "plan.accepted.relay", template: false },
  rank: RANK.plan,
};
const projectFeedback: MailReceiver = {
  promptIds: ["review.feedback-batch"],
  sender: { builder: "person" },
  rank: RANK.feedback,
};
const relayFeedback: MailReceiver = {
  promptIds: ["review.feedback-prefix.relay", "review.feedback-batch"],
  sender: { builder: "reviewSender", promptId: "review.feedback-prefix.relay" },
  rank: RANK.feedback,
};
const chatQuestion = specItem("build-question", "spec.chat-build-question", RANK.question);
const systemQuestion = specItem("build-question", "spec.chat-build-question", RANK.system);

export const MAIL_ROUTES = {
  /** Worker turns that ended, for the conversation that dispatched them. */
  "worker.updates": {
    kind: "result",
    trust: "data",
    group: WORKERS,
    receivers: {
      chat: projectUpdates(),
      spec: projectUpdates(),
      relay: relayUpdates(),
      assistant: relayUpdates(),
    },
  },
  /** A worker still in its turn that stopped making progress; joined with worker results. */
  "worker.stall": {
    kind: "notice",
    trust: "data",
    group: WORKERS,
    receivers: {
      chat: projectUpdates(["worker.stall-state"]),
      spec: projectUpdates(["worker.stall-state"]),
      relay: relayUpdates(["worker.stall-state"]),
      assistant: relayUpdates(["worker.stall-state"]),
    },
  },
  /** A decision a spec's build waits on, for its Work Owner. */
  "spec.decision": {
    kind: "request",
    trust: "act",
    group: { mode: "alone" },
    receivers: { spec: specItem("decision", "spec.chat-decision", RANK.decision) },
  },
  /** A question a workflow waits on, for the conversation that owns the workflow. */
  "spec.build-question": {
    kind: "question",
    trust: "act",
    group: { mode: "alone" },
    receivers: {
      spec: chatQuestion,
      chat: chatQuestion,
      relay: systemQuestion,
      assistant: systemQuestion,
    },
  },
  /** A Factory line gate's request to write the spec's next step. */
  "spec.gate-request": {
    kind: "request",
    trust: "act",
    group: { mode: "alone" },
    receivers: { spec: specItem("gate-request", "spec.gate-request", RANK.gate) },
  },
  /** The Factory moved the spec on its line. Its wrapper may instruct, so the mark is `act`. */
  "spec.factory-note": {
    kind: "notice",
    trust: "act",
    group: { mode: "alone" },
    receivers: { spec: specItem("factory-note", "spec.chat-factory-note", RANK.note) },
  },
  /**
   * A message one agent sent another with `code60_send` (Agent Comms Part 4). The text is the
   * catalogued `agent.message` wrapper around the sender's words, which are data. Relay and Work Owners can receive both messages and replies.
   */
  "agent.message": {
    kind: "request",
    trust: "data",
    group: { mode: "alone" },
    receivers: {
      spec: agentItem("agent.message", "message", RANK.note),
      relay: agentItem("agent.message", "message", RANK.system),
    },
  },
  /**
   * A reply goes back to the original sender.
   */
  "agent.reply": {
    kind: "result",
    trust: "data",
    group: { mode: "alone" },
    receivers: {
      relay: agentItem("agent.reply", "reply", RANK.system),
      spec: agentItem("agent.reply", "reply", RANK.note),
    },
  },
  /** Something that finished for a workstream, such as an independent review, for its Work Owner. */
  "workstream.event": {
    kind: "result",
    trust: "data",
    group: { mode: "alone" },
    receivers: {
      chat: {
        promptIds: ["context.workstream-event"],
        sender: { builder: "workstreamEventSender" },
        rank: RANK.note,
      },
    },
  },
  /**
   * Runs of schedules the conversation owns that came due. One post carries every due run with
   * its notices, as `ConversationSchedules.take` renders them today, so it goes alone.
   */
  "schedule.run": {
    kind: "request",
    trust: "act",
    group: { mode: "alone" },
    receivers: { chat: schedules, spec: schedules, relay: schedules, assistant: schedules },
  },
  /** A plan the person accepted. */
  "plan.accepted": {
    kind: "request",
    trust: "act",
    group: { mode: "alone" },
    receivers: { chat: projectPlan, spec: projectPlan, relay: relayPlan, assistant: relayPlan },
  },
  /** Review feedback the person submitted. */
  "review.feedback": {
    kind: "request",
    trust: "act",
    group: { mode: "alone" },
    receivers: {
      chat: projectFeedback,
      spec: projectFeedback,
      relay: relayFeedback,
      assistant: relayFeedback,
    },
  },
  /**
   * The Debugger Supervisor's brief on cases Code60 could not repair, for the built-in Relay. It
   * and Relay's workflow questions wait behind every other lane, where today they are dropped and
   * offered again; post them with a re-check (`debug-case-open`) so a late one is dropped.
   */
  "relay.brief": {
    kind: "notice",
    trust: "data",
    group: { mode: "alone" },
    receivers: {
      relay: {
        promptIds: ["context.incident-brief"],
        sender: { builder: "briefSender", from: "supervisor" },
        rank: RANK.brief,
      },
    },
  },
} as const satisfies Record<string, MailRoute>;

export type MailRouteId = keyof typeof MAIL_ROUTES;

export const MAIL_ROUTE_IDS = Object.keys(MAIL_ROUTES) as MailRouteId[];

/** The route's receiver for one kind of conversation, or undefined when it never goes there. */
export function mailReceiver(route: MailRouteId, kind: OwnerKind): MailReceiver | undefined {
  const receivers: MailRoute["receivers"] = MAIL_ROUTES[route].receivers;
  return receivers[kind];
}
