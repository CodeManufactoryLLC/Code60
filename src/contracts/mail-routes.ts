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
  | { builder: "campaignEventSender" }
  | { builder: "campaignBriefSender" }
  | { builder: "decisionAnswerSender" }
  | { builder: "conflictSender"; promptId: InternalPromptId }
  | { builder: "reviewSender"; promptId: InternalPromptId }
  | { builder: "briefSender"; from: "supervisor" }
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
  /** The person's own answer on a card: before everything Code60 sends by itself. */
  answer: 8,
  /** The person asked for it by coming back, so it goes before other automatic mail. */
  campaignBrief: 10,
  feedback: 15,
  note: 50,
  workers: 60,
  schedules: 70,
  /** Relay's system lane: messages from Work Owners, after every other lane. */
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
export const MAIL_ROUTES = {
  /** Worker turns that ended, for the conversation that dispatched them. */
  "worker.updates": {
    kind: "result",
    trust: "data",
    group: WORKERS,
    receivers: {
      chat: projectUpdates(),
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
      relay: relayUpdates(["worker.stall-state"]),
      assistant: relayUpdates(["worker.stall-state"]),
    },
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
      chat: agentItem("agent.message", "message", RANK.note),
      relay: agentItem("agent.message", "message", RANK.system),
      assistant: agentItem("agent.message", "message", RANK.system),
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
      assistant: agentItem("agent.reply", "reply", RANK.system),
      chat: agentItem("agent.reply", "reply", RANK.note),
    },
  },
  /**
   * Something that happened for a campaign: a finished review, an inbox file, a pull request event.
   * It goes to the assistant that asked for it, and otherwise to the Work Owner.
   */
  "campaign.event": {
    kind: "result",
    trust: "data",
    group: { mode: "alone" },
    receivers: {
      chat: {
        promptIds: ["context.campaign-event"],
        sender: { builder: "campaignEventSender" },
        rank: RANK.note,
      },
      assistant: {
        promptIds: ["context.campaign-event"],
        sender: { builder: "campaignEventSender" },
        rank: RANK.note,
      },
    },
  },
  /**
   * The person's answer on a card that is saved with what it changed and delivered from the
   * mailbox: a campaign rule proposal. Code60 sends it on the person's behalf, and the agent may
   * act on it. It goes to the agent that asked.
   */
  "decision.answer": {
    kind: "request",
    trust: "act",
    group: { mode: "alone" },
    receivers: {
      chat: {
        promptIds: ["context.decision-answer"],
        sender: { builder: "decisionAnswerSender" },
        rank: RANK.answer,
      },
      assistant: {
        promptIds: ["context.decision-answer"],
        sender: { builder: "decisionAnswerSender" },
        rank: RANK.answer,
      },
    },
  },
  /** The person came back to a campaign, or pressed Catch Me Up: its Work Owner writes a brief. */
  "campaign.brief": {
    kind: "request",
    trust: "act",
    group: { mode: "alone" },
    receivers: {
      chat: {
        promptIds: ["context.campaign-brief"],
        sender: { builder: "campaignBriefSender" },
        rank: RANK.campaignBrief,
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
    receivers: { chat: schedules, relay: schedules, assistant: schedules },
  },
  /** Review feedback the person submitted. */
  "review.feedback": {
    kind: "request",
    trust: "act",
    group: { mode: "alone" },
    receivers: {
      chat: projectFeedback,
      relay: relayFeedback,
      assistant: relayFeedback,
    },
  },
  /**
   * A request to revise work that conflicts with the project. It is saved and tracked with the
   * review's feedback, but Code60 wrote it, so it is sent as Code60's and never as the person's.
   */
  "review.conflict": {
    kind: "request",
    trust: "act",
    group: { mode: "alone" },
    receivers: {
      chat: {
        promptIds: [
          "review.conflict-notice",
          "review.conflict-revision.project",
          "review.feedback-batch",
        ],
        sender: { builder: "conflictSender", promptId: "review.conflict-revision.project" },
        rank: RANK.feedback,
      },
    },
  },
  /**
   * The Debugger Supervisor's brief on cases Code60 could not repair, for the built-in Relay. Post
   * it with a re-check (`debug-case-open`) so a late one is dropped.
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
