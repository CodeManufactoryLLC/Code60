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
import { projectWorkerFrame } from "./frames.js";
import { agentMailOf, BRIEF_MAIL } from "./post.js";
import { type ActiveTemplate, mailSender } from "./senders.js";

/**
 * A project chat's automatic mail (`chat:<runId>`) as the routes posted it: read from each row's
 * sender key, ranked and grouped into the next turn, and rendered as that route rendered its turn before the mailbox, with the route's own sender
 * (REQ-2.1 to REQ-3.2). Mail other conversations sent goes as the mailbox's own batch.
 *
 * Order after the person's queued messages: a brief they asked for, review feedback, messages from
 * other agents and campaign events, mail from other conversations, worker results (together, by
 * originating task), then schedule runs.
 */

/**
 * One row's route, the worker run it reports on for worker results, and the stamped sender of a
 * message between agents.
 */
export interface ChatMail {
  route: MailRouteId;
  runId?: string;
  from?: AgentAddress;
}

/** How each worker result line starts (`formatWorkerUpdate`); a framed one does not. */
const WORKER_LINE = "- Worker ";

/** Mail other conversations sent: after messages between agents, before worker results. */
const OTHER_MAIL_RANK = 55;

/** The route of a mail row from Code60 by its key's first part, for keys of one part only. */
const PREFIXES: readonly [string, MailRouteId][] = [
  ["schedule:", "schedule.run"],
  ["feedback:", "review.feedback"],
  ["conflict:", "review.conflict"],
  ["answer:", "decision.answer"],
  ["campaign:", "campaign.event"],
  [BRIEF_MAIL, "campaign.brief"],
];

/**
 * Which route a chat's mail row is, from its sender and key; undefined for mail other
 * conversations sent and for escalation notices.
 */
export function chatMail(row: Pick<MailRecord, "from" | "key">): ChatMail | undefined {
  const key = row.key;
  if (!key) return undefined;
  if (row.from !== "code60") return undefined;
  if (key.startsWith("worker:")) {
    const [, runId, , what] = key.split(":");
    if (!runId || what === undefined) return undefined;
    return { route: what.startsWith("stall-") ? "worker.stall" : "worker.updates", runId };
  }
  const agent = agentMailOf(row);
  if (agent) return { route: agent.route, from: agent.from };
  if (key.startsWith("migrated:")) {
    const route = key.split(":")[1];
    return route === "review.feedback" ? { route } : undefined;
  }
  const found = PREFIXES.find(([prefix]) => key.startsWith(prefix));
  return found ? { route: found[1] } : undefined;
}

const rankOf = (mail: ChatMail | undefined, to: OwnerAddress): number =>
  mail
    ? (mailReceiver(mail.route, parseOwner(to).kind)?.rank ?? Number.MAX_SAFE_INTEGER)
    : OTHER_MAIL_RANK;

/** Mail that tells what happened and asks for nothing: worker results, campaign events, others' mail. */
const REPORTS: readonly MailRouteId[] = ["worker.updates", "worker.stall", "campaign.event"];
const reports = (mail: ChatMail | undefined): boolean => !mail || REPORTS.includes(mail.route);

/**
 * The messages of a chat's next turn, from its due mail: the highest ranked one, and when its
 * route goes together (worker results) the others of its batch and task, up to the route's limit;
 * mail from other conversations goes as one batch. `taskOf` names a
 * worker run's originating task, while the chat still knows it.
 *
 * A Work Owner takes everything that only reports in one turn, whatever its route or task, so one
 * long turn does not leave the rest behind. Requests still go one a turn.
 */
export function pickChatMail(
  due: readonly MailRecord[],
  to: OwnerAddress,
  taskOf: (runId: string) => string | undefined,
  workOwner = false,
): string[] {
  const candidates = due
    .map((row) => ({ row, mail: chatMail(row) }))
    .sort((x, y) => rankOf(x.mail, to) - rankOf(y.mail, to) || x.row.seq - y.row.seq);
  const head = candidates[0];
  if (!head) return [];
  if (workOwner && reports(head.mail))
    return candidates
      .filter(({ mail }) => reports(mail))
      .slice(0, MAILBOX_LIMITS.batch)
      .map(({ row }) => row.id);
  if (!head.mail)
    return candidates
      .filter(({ mail }) => !mail)
      .slice(0, MAILBOX_LIMITS.batch)
      .map(({ row }) => row.id);
  const group: MailGroup = MAIL_ROUTES[head.mail.route].group;
  if (group.mode === "alone") return [head.row.id];
  const task = head.mail.runId ? taskOf(head.mail.runId) : undefined;
  return candidates
    .filter(({ mail }) => {
      if (!mail) return false;
      const other: MailGroup = MAIL_ROUTES[mail.route].group;
      return (
        other.mode === "together" &&
        other.batch === group.batch &&
        (group.by !== "task" || (mail.runId ? taskOf(mail.runId) : undefined) === task)
      );
    })
    .slice(0, Math.min(group.limit, MAILBOX_LIMITS.batch))
    .map(({ row }) => row.id);
}

/** One of a chat's route turns, rendered as its route rendered it before the mailbox. */
export interface ChatTurn {
  text: string;
  /** Undefined for a route recorded as the person's own request (project review feedback). */
  sender: PromptSender | undefined;
}

/**
 * The route turn for a batch the mailbox took into a chat's turn, or undefined when it is mail
 * other conversations sent (the mailbox's batch text then goes, labelled
 * with its senders). Worker results are framed together as `worker.updates.project`; every other
 * route goes alone with its own text. `taskId` is the originating task of the worker results.
 */
export function chatTurn(
  rows: readonly MailRecord[],
  to: OwnerAddress,
  options: { template?: ActiveTemplate; taskId?: string | undefined } = {},
): ChatTurn | undefined {
  const mails = rows.map((row) => chatMail(row));
  const head = mails[0];
  if (!head || mails.some((mail) => !mail)) return undefined;
  // Mail a turn may already have carried before a restart goes as the mailbox's batch, which
  // marks it as a possible repeat. A brief only reads, so it is simply written again.
  if (head.route !== "campaign.brief" && rows.some((row) => row.repeat)) return undefined;
  const group: MailGroup = MAIL_ROUTES[head.route].group;
  if (group.mode === "alone" && rows.length !== 1) return undefined;
  if (
    group.mode === "together" &&
    mails.some((mail) => {
      const other: MailGroup | undefined = mail && MAIL_ROUTES[mail.route].group;
      return other?.mode !== "together" || other.batch !== group.batch;
    })
  )
    return undefined;
  // A worker result an older Code60 posted is already framed: it goes as the mailbox's batch.
  if (group.mode === "together" && rows.some((row) => !row.text.startsWith(WORKER_LINE)))
    return undefined;
  const text =
    group.mode === "together"
      ? projectWorkerFrame(options.template)(
          rows.map((row) => ({ text: row.text })),
          to,
        )
      : (rows[0]?.text ?? "");
  return { text, sender: mailSender(head.route, to, { ...options, from: head.from }) };
}
