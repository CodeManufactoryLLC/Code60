import {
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
import { agentMail, agentTurn } from "./agent-mail.js";
import { projectWorkerFrame } from "./frames.js";
import { type ActiveTemplate, mailSender } from "./senders.js";

/**
 * A project chat's and a Work Owner's automatic mail (`chat:<runId>`, `spec:<specId>`) as the
 * routes posted it: read from each row's sender key, ranked and grouped into the next turn, and
 * rendered as that route rendered its turn before the mailbox, with the route's own sender
 * (REQ-2.1 to REQ-3.2). An agent's message or reply goes alone, as a turn of its own; other mail
 * other conversations sent goes as the mailbox's own batch.
 *
 * Order after the person's queued messages: an accepted plan, review feedback, a build decision,
 * a workflow question, a gate request, Factory notes, mail from other conversations (agents'
 * messages and replies among it), worker results (together, by originating task), then
 * schedule runs.
 */

/** One row's route, and the worker run it reports on for worker results. */
export interface ChatMail {
  route: MailRouteId;
  runId?: string;
}

/** How each worker result line starts (`formatWorkerUpdate`); a framed one does not. */
const WORKER_LINE = "- Worker ";

/** Mail other conversations sent: after the Work Owner's own items, before worker results. */
const OTHER_MAIL_RANK = 55;

/** The route of a mail row from Code60 by its key's first part, for keys of one part only. */
const PREFIXES: readonly [string, MailRouteId][] = [
  ["decision:", "spec.decision"],
  ["gate:", "spec.gate-request"],
  ["note:", "spec.factory-note"],
  ["schedule:", "schedule.run"],
  ["plan:", "plan.accepted"],
  ["feedback:", "review.feedback"],
];

/**
 * Which route a chat's mail row is, from its sender and key; undefined for mail other
 * conversations sent and for escalation notices. A workflow's question is ranked as
 * `spec.build-question` but is the workflow's own mail, so it goes as the mailbox's batch.
 */
export function chatMail(row: Pick<MailRecord, "from" | "key">): ChatMail | undefined {
  const key = row.key;
  if (!key) return undefined;
  if (row.from.startsWith("workflow:"))
    return key.startsWith("question:") ? { route: "spec.build-question" } : undefined;
  if (row.from !== "code60") return undefined;
  if (key.startsWith("worker:")) {
    const [, runId, , what] = key.split(":");
    if (!runId || what === undefined) return undefined;
    return { route: what.startsWith("stall-") ? "worker.stall" : "worker.updates", runId };
  }
  if (key.startsWith("migrated:")) {
    const route = key.split(":")[1];
    return route === "plan.accepted" || route === "review.feedback" ? { route } : undefined;
  }
  const found = PREFIXES.find(([prefix]) => key.startsWith(prefix));
  return found ? { route: found[1] } : undefined;
}

const rankOf = (mail: ChatMail | undefined, to: OwnerAddress): number =>
  mail
    ? (mailReceiver(mail.route, parseOwner(to).kind)?.rank ?? Number.MAX_SAFE_INTEGER)
    : OTHER_MAIL_RANK;

/** Whether the row is a route's own turn: Code60's mail, not a workflow's question. */
const own = (row: Pick<MailRecord, "from">, mail: ChatMail | undefined): mail is ChatMail =>
  !!mail && row.from === "code60";

/**
 * The messages of a chat's next turn, from its due mail: the highest ranked one, and when its
 * route goes together (worker results) the others of its batch and task, up to the route's limit;
 * a workflow's question and an agent's message go alone, and other mail from other conversations
 * as one batch. `taskOf` names a
 * worker run's originating task, while the chat still knows it.
 */
export function pickChatMail(
  due: readonly MailRecord[],
  to: OwnerAddress,
  taskOf: (runId: string) => string | undefined,
): string[] {
  const candidates = due
    .map((row) => ({ row, mail: chatMail(row) }))
    .sort((x, y) => rankOf(x.mail, to) - rankOf(y.mail, to) || x.row.seq - y.row.seq);
  const head = candidates[0];
  if (!head) return [];
  // A workflow's question goes alone, as a route's item would.
  if (head.mail && !own(head.row, head.mail)) return [head.row.id];
  if (!head.mail && agentMail(head.row)) return [head.row.id];
  if (!head.mail)
    return candidates
      .filter(({ row, mail }) => !mail && !agentMail(row))
      .slice(0, MAILBOX_LIMITS.batch)
      .map(({ row }) => row.id);
  const group: MailGroup = MAIL_ROUTES[head.mail.route].group;
  if (group.mode === "alone") return [head.row.id];
  const task = head.mail.runId ? taskOf(head.mail.runId) : undefined;
  return candidates
    .filter(({ row, mail }) => {
      if (!own(row, mail)) return false;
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
 * The route turn for a batch the mailbox took into a chat's turn: an agent's message as its own
 * turn, or undefined when it is other mail other conversations sent or a workflow's question (the
 * mailbox's batch text then goes, labelled with its senders). Worker results are framed together
 * as `worker.updates.project`; every other route goes alone with its own text. `taskId` is the
 * originating task of the worker results.
 */
export function chatTurn(
  rows: readonly MailRecord[],
  to: OwnerAddress,
  options: { template?: ActiveTemplate; taskId?: string | undefined } = {},
): ChatTurn | undefined {
  const agent = agentTurn(rows);
  if (agent) return agent;
  const mails = rows.map((row) => chatMail(row));
  const head = mails[0];
  if (!head || rows.some((row, index) => !own(row, mails[index]))) return undefined;
  // Mail a turn may already have carried before a restart goes as the mailbox's batch, which
  // marks it as a possible repeat.
  if (rows.some((row) => row.repeat)) return undefined;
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
  return { text, sender: mailSender(head.route, to, options) };
}
