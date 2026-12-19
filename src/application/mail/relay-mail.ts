import {
  type AgentAddress,
  MAIL_ROUTES,
  MAILBOX_LIMITS,
  type MailGroup,
  type MailRouteId,
  mailReceiver,
  type OwnerAddress,
  parseOwner,
} from "../../bridge/index.js";
import type { PromptSender } from "../../core/index.js";
import type { MailRecord } from "../mailbox-store.js";
import { relayWorkerFrame } from "./frames.js";
import { agentMailOf } from "./post.js";
import { mailSender } from "./senders.js";

/**
 * Relay's and each Custom Assistant's automatic mail (`relay`, `assistant:<id>`) in the lasting
 * mailbox (Agent Comms Part 3, KB-ARCH-009). Every Relay route posts one message from `code60`
 * whose sender key names the route and what it is about, so the route and its re-check survive a
 * restart with the row itself: nothing is kept beside the mailbox. This file reads those keys,
 * ranks and groups the waiting mail into the next turn, and renders that turn as the route did.
 *
 * Order in a conversation, after the person's queued messages: a Debugger brief, Relay's own
 * accepted plan and review feedback, mail other conversations sent (one batch), worker results
 * (together, by originating task), schedule runs, then workflow questions and the messages and
 * replies other agents sent with `code60_send` and `code60_reply`.
 */

/** The routes Relay and Custom Assistants take. */
export type RelayRoute = Extract<
  MailRouteId,
  | "worker.updates"
  | "worker.stall"
  | "schedule.run"
  | "relay.brief"
  | "spec.build-question"
  | "plan.accepted"
  | "review.feedback"
  | "agent.message"
  | "agent.reply"
>;

/** One of Relay's own automatic messages, read from its sender key. */
export type RelayMail =
  | { route: "worker.updates" | "worker.stall"; taskId: string; runId: string }
  | { route: "schedule.run" }
  | { route: "relay.brief"; caseIds: string[] }
  | { route: "spec.build-question"; workflowId: string; questionId: string }
  | { route: "plan.accepted"; planId: string; revision: number }
  | { route: "review.feedback"; reviewId: string; batchId: string }
  | { route: "agent.message" | "agent.reply"; recordId: string; from: AgentAddress };

export const WORKER_ROUTES: readonly RelayRoute[] = ["worker.updates", "worker.stall"];
/** Relay's own accepted plan and review feedback, which wait while Relay is paused. */
export const OWN_ROUTES: readonly RelayRoute[] = ["plan.accepted", "review.feedback"];
/** Briefs and workflow questions: held by a person's Stop. */
export const SYSTEM_ROUTES: readonly RelayRoute[] = ["relay.brief", "spec.build-question"];
/** Messages and replies other agents sent: held by a person's Stop, never dropped for it. */
export const AGENT_ROUTES: readonly RelayRoute[] = ["agent.message", "agent.reply"];

/** Mail another conversation sent: after Relay's plan and feedback, before worker results. */
const OTHER_MAIL_RANK = 50;

/**
 * The sender keys of Relay's routes. Identifiers hold no `:`; case ids hold no `,`. The store
 * gives back a message posted again with the key of one waiting, in a turn or delivered, so a
 * worker result or question is never sent twice, even across a restart; a brief, a schedule run,
 * a plan or feedback carries a fresh `post` id instead, since the same cases, schedules or plan
 * may need another turn later, and Relay itself looks for one still waiting before it posts.
 */
export const relayKeys = {
  worker: (taskId: string, runId: string, turn: number) =>
    `worker.updates:${taskId}:${runId}:${turn}`,
  stall: (taskId: string, runId: string, turn: number, notice: string) =>
    `worker.stall:${taskId}:${runId}:${turn}:${notice}`,
  schedule: (post: string) => `schedule.run:${post}`,
  brief: (caseIds: readonly string[], post: string) =>
    `brief:${[...caseIds].sort().join(",")}:${post}`,
  question: (workflowId: string, questionId: string) => `question:${workflowId}:${questionId}`,
  plan: (planId: string, revision: number, post: string) => `plan:${planId}:${revision}:${post}`,
  feedback: (reviewId: string, batchId: string, post: string) =>
    `feedback:${reviewId}:${batchId}:${post}`,
};

/** Which of Relay's routes a message is, from its sender key; undefined for any other mail. */
export function relayMail(row: Pick<MailRecord, "from" | "key">): RelayMail | undefined {
  if (row.from !== "code60" || !row.key) return undefined;
  const agent = agentMailOf(row);
  if (agent) return agent;
  const [kind, ...parts] = row.key.split(":");
  const [a, b, c] = parts;
  switch (kind) {
    case "worker.updates":
    case "worker.stall":
      return a && b && c !== undefined ? { route: kind, taskId: a, runId: b } : undefined;
    case "schedule.run":
      return parts.length === 1 && a ? { route: "schedule.run" } : undefined;
    case "brief":
      return parts.length === 2 && b
        ? { route: "relay.brief", caseIds: (a ?? "").split(",").filter(Boolean) }
        : undefined;
    case "question":
      return a && b && parts.length === 2
        ? { route: "spec.build-question", workflowId: a, questionId: b }
        : undefined;
    case "plan": {
      const revision = Number(b);
      return a && c && parts.length === 3 && Number.isSafeInteger(revision)
        ? { route: "plan.accepted", planId: a, revision }
        : undefined;
    }
    case "feedback":
      return a && b && c && parts.length === 3
        ? { route: "review.feedback", reviewId: a, batchId: b }
        : undefined;
    default:
      return undefined;
  }
}

const rankOf = (mail: RelayMail | undefined, to: OwnerAddress): number =>
  mail
    ? (mailReceiver(mail.route, parseOwner(to).kind)?.rank ?? Number.MAX_SAFE_INTEGER)
    : OTHER_MAIL_RANK;

const taskOf = (mail: RelayMail | undefined): string | undefined =>
  mail && "taskId" in mail ? mail.taskId : undefined;

/**
 * The messages of one conversation's next turn, from its due mail: the highest ranked one, and
 * when its route goes together (worker results) the others of its batch and task, up to the
 * route's limit; mail from other conversations goes as one batch of its own. `held` names
 * Relay's routes that wait now; `other` says whether mail from other conversations may go.
 */
export function pickRelayMail(
  due: readonly MailRecord[],
  to: OwnerAddress,
  can: { held(route: RelayRoute): boolean; other: boolean },
): string[] {
  const candidates = due
    .map((row) => ({ row, mail: relayMail(row) }))
    .filter(({ mail }) => (mail ? !can.held(mail.route) : can.other))
    .sort((x, y) => rankOf(x.mail, to) - rankOf(y.mail, to) || x.row.seq - y.row.seq);
  const head = candidates[0];
  if (!head) return [];
  if (!head.mail)
    return candidates
      .filter(({ mail }) => !mail)
      .slice(0, MAILBOX_LIMITS.batch)
      .map(({ row }) => row.id);
  const group: MailGroup = MAIL_ROUTES[head.mail.route].group;
  if (group.mode === "alone") return [head.row.id];
  return candidates
    .filter(({ mail }) => {
      if (!mail) return false;
      const other: MailGroup = MAIL_ROUTES[mail.route].group;
      return (
        other.mode === "together" &&
        other.batch === group.batch &&
        (group.by !== "task" || taskOf(mail) === taskOf(head.mail))
      );
    })
    .slice(0, group.limit)
    .map(({ row }) => row.id);
}

/** One of Relay's own turns, rendered as its route rendered it before the mailbox. */
export interface RelayTurn {
  mail: RelayMail;
  /** The rows the turn carries, in their turn order. */
  rows: MailRecord[];
  text: string;
  sender: PromptSender | undefined;
  taskId?: string;
}

/**
 * Relay's own turn for a batch the mailbox took, or undefined for mail other conversations sent
 * (the mailbox's own batch text then goes as it is). Worker results are framed under their
 * originating task, as before; every other route goes alone with its own text.
 */
export function relayTurn(rows: readonly MailRecord[], to: OwnerAddress): RelayTurn | undefined {
  const mails = rows.map((row) => relayMail(row));
  const head = mails[0];
  if (!head || mails.some((mail) => !mail)) return undefined;
  const taskId = taskOf(head);
  const group: MailGroup = MAIL_ROUTES[head.route].group;
  const text =
    group.mode === "together"
      ? relayWorkerFrame(
          rows.map((row) => ({ text: row.text, ...(taskId === undefined ? {} : { taskId }) })),
          to,
        )
      : (rows[0]?.text ?? "");
  return {
    mail: head,
    rows: [...rows],
    text,
    sender: mailSender(head.route, to, {
      taskId,
      ...("from" in head ? { from: head.from } : {}),
    }),
    ...(taskId === undefined ? {} : { taskId }),
  };
}
