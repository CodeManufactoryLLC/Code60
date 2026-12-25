import {
  type AlertTarget,
  MAILBOX_LIMITS,
  type MailAddress,
  type MailEscalationCause,
  type MailSender,
  type MailState,
  renderMailBatch,
  renderMailEscalation,
} from "../bridge/index.js";
import { diagnosticMessage } from "../platform/index.js";
import type { AlertInput } from "./alerts.js";
import {
  escalationKey,
  MAIL_PERSON,
  type MailboxStore,
  type MailPost,
  type MailRecord,
  MailRefusedError,
  type MailTry,
} from "./mailbox-store.js";

/**
 * The delivery scheduler of the conversation mailboxes: one per backend process. It sends a
 * mailbox's waiting mail as one batch at its receiver's next free turn, marks it delivered only
 * when that turn ends or is cut short by a person, tries a failed delivery again with a growing
 * wait, and when the tries are
 * spent passes the message along the escalation chain, one step at a time, until it reaches the
 * person's Inbox. The store keeps the rows right; this file decides when to call what.
 */

/**
 * How a turn that carried mail ended. `interrupted` is a turn a person cut short with a message
 * or a Stop: the receiver had its mail and keeps it in its conversation, so it is delivered and
 * never sent again.
 */
export type MailTurnEnd = "ended" | "interrupted" | { failed: string };

/** One conversation as the Mailbox reaches it, for one delivery. */
export interface MailReceiver {
  /** Idle, with no turn starting and nothing earlier wanting the slot. */
  free(): boolean;
  /**
   * Sends the text as one automatic turn. `accepted` false means the turn did not start; `ended`
   * settles when the turn that carries the mail is over.
   */
  deliver(text: string): Promise<{
    accepted: boolean;
    ended: Promise<MailTurnEnd>;
    /** Not accepted because the receiver holds this mail now: it waits with no try counted. */
    held?: boolean;
  }>;
  /**
   * The receiver's own choice of the waiting, due messages to carry in its next turn, in the order
   * it wants them (Relay's routes rank and group its mail). Empty means none may go now: they
   * wait, and no try is counted. Without it, every due message goes in acceptance order.
   */
  pick?(due: readonly MailRecord[]): readonly string[];
}

/**
 * What stands behind an address right now: a receiver; `unreachable` with the reason (its project
 * is not open, its provider cannot be used, its session cannot start), which is a failed try;
 * `gone` for a conversation that ended for good; or `unwired` while no adapter serves that kind of
 * conversation, which holds the mail like a busy receiver and counts no try.
 */
export type MailReceiverResult =
  | MailReceiver
  /** `ids`: only those messages take the failed try; the others wait with none counted. */
  | { unreachable: string; ids?: readonly string[] }
  | "gone"
  | "unwired";

export interface MailboxPorts {
  receiver(address: MailAddress): Promise<MailReceiverResult>;
  /**
   * Asked first when a message cannot reach its receiver, so its sender can take it back.
   * `handled` means it did, and the Mailbox closes the row; `default` runs the chain below.
   */
  spent(message: MailRecord): Promise<"handled" | "default">;
  /**
   * Whether the receiver at an address chooses its own batches (`MailReceiver.pick`), so mail
   * behind a head in backoff may still go. Others are looked up only once their head is due.
   */
  picks?(address: MailAddress): boolean;
  /** The next owner in line after an address; null is the person. */
  next(address: MailAddress): MailAddress | null;
  alert(input: AlertInput): void;
  /** Removes the alert with this dedupe key, when the matter behind it is closed. */
  clearAlert(dedupeKey: string): void;
  changed(address: MailAddress): void;
  /** What the person calls the conversation or sender at an address. */
  label(address: MailSender): string;
  /** Where an alert about an address opens, while that conversation still exists. */
  target(address: MailAddress): AlertTarget | undefined;
}

/** The timers the Mailbox waits on, so a test can hold the clock. */
export interface MailboxTimers {
  set(run: () => void, delayMs: number): unknown;
  clear(timer: unknown): void;
}

export interface MailboxOptions {
  now?: () => Date;
  timers?: MailboxTimers;
}

/**
 * How often finished mail past `MAILBOX_LIMITS.keepDays` or `keepFinished` is removed while Code60
 * runs; it is also removed at start and before a post that carries a sender key.
 */
export const MAILBOX_PRUNE_EVERY_MS = 60 * 60 * 1000;

/** The dedupe key of the one alert raised while the store cannot be used. */
export const MAILBOX_STORE_ALERT = "mailbox:store";
/** The dedupe key of the alert for one message that ended in the Inbox. */
export const mailAlertKey = (id: string) => `mailbox:${id}`;

const ALERT_SOURCE = "mailbox";
/** A chain longer than this is a loop in the port, and ends at the person. */
const MAX_STEPS = 8;
const REFUSED_TURN = "The receiver did not start the turn";

const realTimers: MailboxTimers = {
  set: (run, delayMs) => {
    const timer = setTimeout(run, delayMs);
    timer.unref?.();
    return timer;
  },
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

export class Mailbox {
  /** Set when the store cannot be used: every post then throws this reason. */
  readonly refused: string | undefined;
  private readonly now: () => Date;
  private readonly timers: MailboxTimers;
  /** The delivery running for an address; one at a time. */
  private readonly running = new Map<MailAddress, Promise<void>>();
  /** Addresses kicked while their delivery ran, which run once more after it. */
  private readonly again = new Set<MailAddress>();
  /** The timer that wakes an address when its first message becomes due. */
  private readonly waking = new Map<MailAddress, unknown>();
  /** Conversations that ended in this process: their mail is passed on, never sent. */
  private readonly ended = new Set<MailAddress>();
  /** The timer of the next removal of old finished mail. */
  private pruning: unknown;
  private stopped = false;
  private windingDown = false;

  constructor(
    private readonly store: MailboxStore,
    private readonly ports: MailboxPorts,
    options: MailboxOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.timers = options.timers ?? realTimers;
    this.refused = store.refused;
    if (this.refused)
      ports.alert({
        dedupeKey: MAILBOX_STORE_ALERT,
        source: ALERT_SOURCE,
        severity: "error",
        title: "Messages between conversations are off",
        detail: `${this.refused}. Update Code60 to use it again; the saved mail was not changed.`,
        target: { kind: "page", id: "inbox" },
      });
    else ports.clearAlert(MAILBOX_STORE_ALERT);
  }

  /**
   * After a start: mail a turn was carrying when Code60 stopped waits again, marked as a possible
   * repeat, every mailbox with waiting mail is looked at, and finished mail past its keeping
   * limits is removed, then again every {@link MAILBOX_PRUNE_EVERY_MS}.
   */
  start(): void {
    if (this.refused || this.stopped) return;
    for (const address of this.store.recover()) this.kick(address);
    this.prune();
  }

  /** Accepts a message, or throws the reason it was refused. Returns only after it is stored. */
  post(post: MailPost): MailRecord {
    if (this.refused) throw new MailRefusedError("newer-format", this.refused);
    if (this.stopped) throw new Error("The mailbox is closed");
    // A delivered message past its keeping time must not answer for its sender key.
    if (post.key !== undefined) this.removeOld();
    const message = this.store.insert(post);
    this.ports.changed(message.to);
    this.kick(message.to);
    return message;
  }

  /**
   * The sender's matter is closed: the message, by id or by sender and key, is settled wherever it
   * stands, the notices that passed it on with it, and its Inbox alert goes.
   */
  settle(target: string | { from: string; key: string }): MailRecord[] {
    if (this.refused) throw new MailRefusedError("newer-format", this.refused);
    const changed = this.store.settle(target);
    for (const row of changed) {
      this.ports.clearAlert(mailAlertKey(row.id));
      this.ports.changed(row.to);
    }
    // A settled message may have been the one holding its mailbox back.
    for (const address of new Set(changed.map((row) => row.to))) this.kick(address);
    return changed;
  }

  list(address: MailAddress, states?: readonly MailState[]): MailRecord[] {
    return this.refused ? [] : this.store.list(address, states);
  }

  /** The waiting messages one sender posted whose key starts with `keyPrefix`. */
  waitingKeyed(from: MailSender, keyPrefix: string): MailRecord[] {
    return this.refused ? [] : this.store.waitingKeyed(from, keyPrefix);
  }

  /** How many messages each mailbox holds that are waiting or in a turn. */
  counts(): Map<MailAddress, number> {
    return this.refused ? new Map() : this.store.counts();
  }

  get(id: string): MailRecord | undefined {
    return this.refused ? undefined : this.store.get(id);
  }

  tries(id: string): MailTry[] {
    return this.refused ? [] : this.store.tries(id);
  }

  /**
   * Looks at one mailbox: called on a post, when its receiver's turn ends, when a held message
   * becomes due, and at start. A receiver in a turn is left alone; nothing is cancelled or steered.
   */
  kick(address: MailAddress): void {
    if (this.refused || this.stopped) return;
    if (this.running.has(address)) {
      this.again.add(address);
      return;
    }
    const run = this.pump(address)
      .catch((cause: unknown) => {
        // The rows stay as the store left them; the next kick or restart picks them up.
        process.emitWarning(`Could not deliver mail to ${address}: ${diagnosticMessage(cause)}`, {
          code: "CODE60_MAILBOX",
        });
      })
      .finally(() => {
        this.running.delete(address);
        if (this.again.delete(address)) this.kick(address);
      });
    this.running.set(address, run);
  }

  /**
   * The conversation at this address was deleted or ended for good: each message still waiting
   * for it is passed along its escalation chain at once instead of being discarded.
   */
  async closed(address: MailAddress): Promise<void> {
    if (this.refused || this.stopped) return;
    this.ended.add(address);
    this.kick(address);
    await this.settled(address);
  }

  /**
   * A deleted conversation's mailbox goes for good. Its waiting mail is passed on first, as
   * `closed` does, so only what it already had is removed. Returns how many rows went.
   */
  async forget(address: MailAddress): Promise<number> {
    if (this.refused) return 0;
    await this.closed(address);
    return this.store.forget(address);
  }

  /** Resolves when no delivery is running or about to run, for one address or for all. */
  async settled(address?: MailAddress): Promise<void> {
    for (;;) {
      const runs = address ? [this.running.get(address)] : [...this.running.values()];
      const active = runs.filter((run) => run !== undefined);
      if (active.length === 0) return;
      await Promise.all(active);
    }
  }

  /** Code60 began to shut down: a turn it cuts short from now on did not deliver its mail. */
  shuttingDown(): void {
    this.windingDown = true;
  }

  /** Stops timers and new deliveries. Mail in a turn stays `in_turn` and is recovered at start. */
  close(): void {
    this.stopped = true;
    if (this.pruning !== undefined) this.timers.clear(this.pruning);
    this.pruning = undefined;
    for (const timer of this.waking.values()) this.timers.clear(timer);
    this.waking.clear();
    this.again.clear();
    this.store.close();
  }

  /** Removes old finished mail now and arms the next removal. */
  private prune(): void {
    if (this.stopped) return;
    this.removeOld();
    if (this.pruning !== undefined) this.timers.clear(this.pruning);
    this.pruning = this.timers.set(() => {
      this.pruning = undefined;
      this.prune();
    }, MAILBOX_PRUNE_EVERY_MS);
  }

  /** Only finished rows go; a failure leaves them for the next removal and blocks nothing. */
  private removeOld(): void {
    try {
      this.store.prune(this.now());
    } catch (cause) {
      process.emitWarning(`Could not remove old mail: ${diagnosticMessage(cause)}`, {
        code: "CODE60_MAILBOX",
      });
    }
  }

  private async pump(address: MailAddress): Promise<void> {
    while (!this.stopped) {
      const head = this.store.list(address, ["waiting"])[0];
      if (!head) return;
      if (this.ended.has(address)) {
        await this.escalate(head, { kind: "closed" });
        continue;
      }
      // A spent message is sent no more and would hold back all mail behind it: pass it on now.
      if (head.tries >= MAILBOX_LIMITS.tries) {
        await this.escalate(head, this.undelivered(head));
        continue;
      }
      // A spent message behind the head (a receiver that picks its mail) is passed on too.
      const spent = this.store
        .list(address, ["waiting"])
        .find((row) => row.tries >= MAILBOX_LIMITS.tries);
      if (spent) {
        await this.escalate(spent, this.undelivered(spent));
        continue;
      }
      const wait = head.nextTryAt ? Date.parse(head.nextTryAt) - this.now().getTime() : 0;
      if (wait > 0 && (!this.ports.picks?.(address) || !this.anyDue(address))) {
        this.wakeNext(address);
        return;
      }
      const receiver = await this.ports
        .receiver(address)
        .catch((cause: unknown) => ({ unreachable: diagnosticMessage(cause) }));
      if (this.stopped) return;
      // The conversation ended while its receiver was looked up: the loop passes the mail on.
      if (this.ended.has(address)) continue;
      if (receiver === "unwired") return;
      if (receiver === "gone") {
        this.ended.add(address);
        continue;
      }
      if ("unreachable" in receiver) {
        if (
          !this.fail(address, receiver.unreachable, "ids" in receiver ? receiver.ids : undefined)
        ) {
          this.wakeNext(address);
          return;
        }
        continue;
      }
      // Busy is not a failed try: the mail waits, and the receiver's turn end kicks again.
      if (!receiver.free()) return;
      const ids = receiver.pick?.(this.due(address));
      // Only a receiver that picks may skip a head that is not due yet.
      const batch =
        ids?.length === 0 || (!ids && wait > 0) ? undefined : this.store.takeBatch(address, ids);
      if (!batch) {
        this.wakeNext(address);
        return;
      }
      this.ports.changed(address);
      const outcome = await this.send(receiver, renderMailBatch(batch.rows));
      // Stopped during the turn, or cut short by the shutdown: the rows stay in it and are sent
      // again, as repeats, after start. Nobody is there to tell the agent to carry on.
      if (this.stopped || (this.windingDown && outcome === "interrupted")) return;
      if (outcome === "held") {
        // Held back by the receiver: it kicks the mailbox again once it lets the mail go.
        this.store.releaseBatch(batch.id);
        this.ports.changed(address);
        return;
      }
      if (outcome === "ended" || outcome === "interrupted") this.store.markDelivered(batch.id);
      else this.store.returnBatch(batch.id, outcome.failed);
      this.ports.changed(address);
    }
  }

  private async send(receiver: MailReceiver, text: string): Promise<MailTurnEnd | "held"> {
    try {
      const turn = await receiver.deliver(text);
      if (!turn.accepted) {
        // Nothing waits on a turn that never started.
        turn.ended.catch(() => {});
        return turn.held ? "held" : { failed: REFUSED_TURN };
      }
      return await turn.ended;
    } catch (cause) {
      return { failed: diagnosticMessage(cause) };
    }
  }

  /** The waiting messages of one mailbox that are due now and not spent, in acceptance order. */
  private due(address: MailAddress): MailRecord[] {
    const now = this.now().toISOString();
    return this.store
      .list(address, ["waiting"])
      .filter(
        (row) =>
          (row.nextTryAt === undefined || row.nextTryAt <= now) && row.tries < MAILBOX_LIMITS.tries,
      );
  }

  private anyDue(address: MailAddress): boolean {
    return this.due(address).length > 0;
  }

  /** Wakes the mailbox when its earliest waiting message in backoff becomes due. */
  private wakeNext(address: MailAddress): void {
    const now = this.now().getTime();
    const next = this.store
      .list(address, ["waiting"])
      .map((row) => (row.nextTryAt ? Date.parse(row.nextTryAt) : Number.NaN))
      .filter((at) => at > now)
      .sort((a, b) => a - b)[0];
    if (next !== undefined) this.wake(address, next - now);
  }

  /**
   * Counts one failed try for the mail that was due, or only for `ids`. False when nothing was
   * due.
   */
  private fail(address: MailAddress, reason: string, ids?: readonly string[]): boolean {
    const batch = this.store.takeBatch(address, ids);
    if (!batch) return false;
    this.store.returnBatch(batch.id, reason);
    this.ports.changed(address);
    return true;
  }

  private wake(address: MailAddress, delayMs: number): void {
    const armed = this.waking.get(address);
    if (armed !== undefined) this.timers.clear(armed);
    this.waking.set(
      address,
      this.timers.set(() => {
        this.waking.delete(address);
        this.kick(address);
      }, delayMs),
    );
  }

  private undelivered(row: MailRecord): MailEscalationCause {
    return { kind: "undelivered", tries: row.tries, reason: this.lastReason(row) };
  }

  private lastReason(row: MailRecord): string {
    return this.store.tries(row.id).at(-1)?.reason ?? "no reason recorded";
  }

  /**
   * The message an escalation notice passes on, found through the notices' sender keys, so each
   * step and the Inbox alert name the message the sender posted and not a notice about a notice.
   */
  private original(row: MailRecord): MailRecord {
    let found = row;
    for (let step = 0; step < MAX_STEPS; step++) {
      const prefix = escalationKey("");
      if (found.from !== "code60" || !found.key?.startsWith(prefix)) break;
      const earlier = this.store.get(found.key.slice(prefix.length));
      if (!earlier) break;
      found = earlier;
    }
    return found;
  }

  /**
   * Passes one undelivered message on by one step. The row leaves `waiting` only as `escalated`
   * (or as settled by a router that took it), so nothing is dropped on the way.
   */
  private async escalate(row: MailRecord, cause: MailEscalationCause): Promise<void> {
    const taken = await this.ports.spent(row).catch(() => "default" as const);
    if (this.stopped) return;
    if (taken === "handled") {
      const now = this.store.get(row.id);
      if (now?.state === "waiting" || now?.state === "in_turn") this.store.settle(row.id);
      this.ports.changed(row.to);
      return;
    }
    const original = this.original(row);
    const text = renderMailEscalation(original, cause);
    let step = this.ports.next(row.to);
    for (let hops = 0; step !== null && hops < MAX_STEPS; hops++) {
      try {
        this.store.escalate(row.id, step, { text });
        this.ports.changed(row.to);
        this.ports.changed(step);
        this.kick(step);
        return;
      } catch (error) {
        // That owner has no mailbox or its mailbox is full: go on from there, not from the start.
        if (!(error instanceof MailRefusedError)) throw error;
        step = this.ports.next(step);
      }
    }
    this.store.escalate(row.id, MAIL_PERSON);
    this.ports.changed(row.to);
    const reason =
      cause.kind === "closed" ? "That conversation has ended." : `Last try: ${cause.reason}`;
    this.ports.alert({
      dedupeKey: mailAlertKey(original.id),
      source: ALERT_SOURCE,
      severity: "warning",
      title: `Message not delivered: ${this.ports.label(original.to)}`,
      detail: `From ${this.ports.label(original.from)}, ${original.kind}. ${reason}`,
      target: this.ports.target(original.to) ?? { kind: "page", id: "inbox" },
    });
  }
}
