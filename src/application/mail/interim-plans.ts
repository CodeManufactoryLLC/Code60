// Interim, replace with Part 3's MailboxStore when #911 merges.
//
// Accepted plans (`plan.accepted`) and review feedback (`review.feedback`) post to a project
// chat's mailbox through `postAutomatic`, but the persistent mailbox (Agent Comms Part 3, #911)
// has not merged. Until it does, this file stands in for it: an in-memory `MailboxPort` with one
// try per message, and one route-agnostic deliverer that turns a free project chat's next waiting
// message into a task turn and reports the outcome back to `AutomaticMail`. What a message says,
// whether it still holds, and what happens once it is delivered or failed belong to the route
// (its re-check, hooks and effects), never to this file. Nothing here survives a restart; the plan
// and review stores recover their own state (an interrupted plan reopens paused, a pending
// feedback batch is posted again).
import { randomUUID } from "node:crypto";
import { formatOwner, type OwnerAddress } from "../../bridge/index.js";
import type { PromptSender } from "../../core/index.js";
import { diagnosticMessage } from "../../platform/index.js";
import type { ChatSession } from "../conversation-coordinator.js";
import type { ProjectState } from "../host-project-state.js";
import {
  AutomaticMail,
  type MailboxPort,
  type PortMailBatch,
  type PortMailPost,
  type PortMailRecord,
  type PortMailState,
} from "./automatic.js";
import type { ActiveTemplate } from "./senders.js";

/** One try per message, as today: a refused turn fails and waits for the person. */
const TRIES = 1;

/** Why a message's only try failed, as the deliverer reports it to the route's failure effect. */
export type InterimFailure =
  /** The chat is neither free nor busy: it stopped, failed or has no run. */
  | { kind: "unavailable" }
  /** Memory preparation or a context handoff refused the turn. */
  | { kind: "not-sent" }
  /** The send itself threw; the turn may have gone. */
  | { kind: "send-failed"; message: string }
  /** A before-turn hook threw, so nothing was sent. */
  | { kind: "before-turn"; message: string };

const UNAVAILABLE = "unavailable";
const NOT_SENT = "not-sent";
const SEND_FAILED = "send-failed: ";

/** An in-memory mailbox; messages that end are dropped. */
export class InterimMailbox implements MailboxPort {
  private readonly rows: PortMailRecord[] = [];
  private readonly reasons = new WeakMap<PortMailRecord, string>();
  private seq = 0;

  insert(post: PortMailPost): PortMailRecord {
    // Only a waiting message is given back: a message whose turn never reported back (its project
    // closed before the turn was dispatched) must not swallow a later resume or retry. A repost
    // while a turn is still in flight is dropped by its re-check once that turn is recorded.
    const waiting = post.key === undefined ? undefined : this.waiting(post.to, post.key);
    if (waiting) return waiting;
    const row: PortMailRecord = {
      ...post,
      id: randomUUID(),
      acceptedAt: new Date().toISOString(),
      seq: ++this.seq,
      state: "waiting",
      tries: 0,
      repeat: false,
    };
    this.rows.push(row);
    return row;
  }

  list(to: OwnerAddress, states?: readonly PortMailState[]): PortMailRecord[] {
    return this.rows.filter((row) => row.to === to && (!states || states.includes(row.state)));
  }

  takeBatch(to: OwnerAddress, ids: readonly string[]): PortMailBatch | undefined {
    const rows = ids
      .map((id) => this.rows.find((row) => row.id === id))
      .filter((row): row is PortMailRecord => row?.to === to && row.state === "waiting");
    if (!rows.length) return undefined;
    const id = randomUUID();
    for (const row of rows) {
      row.state = "in_turn";
      row.batchId = id;
    }
    return { id, to, rows };
  }

  markDelivered(batchId: string): PortMailRecord[] {
    return this.end(batchId, (row) => {
      row.state = "delivered";
    });
  }

  returnBatch(batchId: string, reason: string): PortMailRecord[] {
    return this.end(batchId, (row) => {
      row.tries++;
      row.state = row.tries >= TRIES ? "escalated" : "waiting";
      this.reasons.set(row, reason);
    });
  }

  settle(target: string | { from: string; key: string }): PortMailRecord[] {
    const rows = this.rows.filter((row) =>
      typeof target === "string"
        ? row.id === target
        : row.from === target.from && row.key === target.key,
    );
    for (const row of rows) {
      row.state = "settled";
      this.drop(row);
    }
    return rows;
  }

  /** The waiting message posted with a key, if any. */
  waiting(to: OwnerAddress, key: string): PortMailRecord | undefined {
    return this.rows.find((row) => row.to === to && row.key === key && row.state === "waiting");
  }

  /** Why a message's last try failed. */
  failure(mail: PortMailRecord): InterimFailure {
    const reason = this.reasons.get(mail) ?? "";
    if (reason === UNAVAILABLE) return { kind: "unavailable" };
    if (reason === NOT_SENT) return { kind: "not-sent" };
    if (reason.startsWith(SEND_FAILED))
      return { kind: "send-failed", message: reason.slice(SEND_FAILED.length) };
    return { kind: "before-turn", message: reason };
  }

  private end(batchId: string, update: (row: PortMailRecord) => void): PortMailRecord[] {
    const rows = this.rows.filter((row) => row.batchId === batchId && row.state === "in_turn");
    for (const row of rows) {
      update(row);
      delete row.batchId;
      if (row.state !== "waiting") this.drop(row);
    }
    return rows;
  }

  private drop(row: PortMailRecord): void {
    const index = this.rows.indexOf(row);
    if (index >= 0) this.rows.splice(index, 1);
  }
}

/** What the deliverer reads from the application host that owns the project chats. */
export interface InterimMailPorts {
  projects: { readonly current: { readonly state: ProjectState } };
  sendTask(
    session: ChatSession,
    text: string,
    origin?: "automatic" | PromptSender,
    taskId?: string | null,
  ): Promise<{ dispatched: Promise<boolean> }>;
  /** Serializes with every other lifecycle action. */
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
  closing(): boolean;
  activePrompts(): object;
  /** Publishes a new snapshot. */
  changed(): void;
}

/**
 * Every address a project chat's mail may wait at: its spec once it is a Work Owner, and its run
 * (a New spec chat learns its spec id mid-turn, after mail may have been posted to its run).
 */
function sessionAddresses(session: ChatSession): OwnerAddress[] {
  const runId = session.run?.id;
  const specId = session.spec?.id;
  return [
    ...(specId ? [formatOwner({ kind: "spec", specId })] : []),
    ...(runId ? [formatOwner({ kind: "chat", runId })] : []),
  ];
}

/** The address of a project chat's mailbox: its spec for a Work Owner, its own run otherwise. */
export function sessionOwner(session: ChatSession): OwnerAddress | undefined {
  return sessionAddresses(session)[0];
}

/** A chat that has a turn in flight, so its mail waits. */
function busy(session: ChatSession): boolean {
  const run = session.chat?.runs()[0];
  return (
    run !== undefined &&
    (["queued", "running", "waiting"].includes(run.status) ||
      run.stopping === true ||
      run.modeChanging === true)
  );
}

const shared = new WeakMap<object, InterimMail>();

/** The project chats' interim mailbox and its deliverer: one per application host. */
export class InterimMail {
  readonly box = new InterimMailbox();
  readonly mail: AutomaticMail;
  /** Per project: a delivery pass is running, and whether another was asked for meanwhile. */
  private readonly passes = new WeakMap<ProjectState, { again: boolean }>();

  /** The one instance for the host that owns `ports.projects`. */
  static for(ports: InterimMailPorts): InterimMail {
    let mail = shared.get(ports.projects);
    if (!mail) {
      mail = new InterimMail(ports);
      shared.set(ports.projects, mail);
    }
    return mail;
  }

  private constructor(private readonly ports: InterimMailPorts) {
    const template: ActiveTemplate = (id) => {
      const value = (ports.activePrompts() as Record<string, unknown>)[id];
      return typeof value === "string" ? value : undefined;
    };
    this.mail = new AutomaticMail(this.box, {
      tries: TRIES,
      template,
      warn: (message) => this.state().warnings.push(`Could not deliver a message: ${message}`),
    });
  }

  private state(): ProjectState {
    return this.ports.projects.current.state;
  }

  /**
   * Delivers the open project's waiting mail under the lifecycle lock, one pass at a time: a
   * request made while a pass runs makes one more pass after it. A storage failure is reported,
   * never retried on its own.
   */
  deliver(): void {
    if (this.ports.closing()) return;
    const state = this.state();
    const running = this.passes.get(state);
    if (running) {
      running.again = true;
      return;
    }
    const pass = { again: false };
    this.passes.set(state, pass);
    void this.ports
      .exclusive(() => this.pass(state))
      .catch((cause: unknown) => {
        state.warnings.push(`Could not deliver a message: ${diagnosticMessage(cause)}`);
      })
      .finally(() => {
        this.passes.delete(state);
        this.ports.changed();
        if (pass.again) this.deliver();
      });
  }

  /** Each free chat's next waiting message becomes its turn. */
  private async pass(state: ProjectState): Promise<void> {
    for (const session of state.conversations.sessions) {
      if (session.revoked || session.updatesPaused || busy(session)) continue;
      for (const to of sessionAddresses(session)) {
        const turn = await this.mail.nextTurn(to);
        if (!turn) continue;
        await this.send(session, turn);
        break;
      }
    }
  }

  private async send(
    session: ChatSession,
    turn: NonNullable<Awaited<ReturnType<AutomaticMail["nextTurn"]>>>,
  ): Promise<void> {
    if (session.chat?.runs()[0]?.status !== "idle") {
      await this.mail.finish(turn.batchId, { delivered: false, reason: UNAVAILABLE });
      return;
    }
    let dispatched: Promise<boolean>;
    try {
      ({ dispatched } = await this.ports.sendTask(
        session,
        turn.text,
        turn.sender,
        turn.taskId ?? null,
      ));
    } catch (cause) {
      await this.mail.finish(turn.batchId, {
        delivered: false,
        reason: `${SEND_FAILED}${diagnosticMessage(cause)}`,
      });
      return;
    }
    // Memory preparation can still refuse the turn; the outcome is known only once dispatched.
    const state = this.state();
    void dispatched
      .then((sent) =>
        this.ports.exclusive(() =>
          this.mail.finish(
            turn.batchId,
            sent ? { delivered: true } : { delivered: false, reason: NOT_SENT },
          ),
        ),
      )
      .catch((cause: unknown) => {
        state.warnings.push(`Could not save a message's delivery: ${diagnosticMessage(cause)}`);
      })
      .finally(() => this.ports.changed());
  }
}
