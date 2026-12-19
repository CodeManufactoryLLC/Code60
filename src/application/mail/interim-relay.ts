/**
 * Interim: replace with Part 3's MailboxStore when #911 merges.
 *
 * Relay's and each Custom Assistant's automatic mail (`relay` and `assistant:<id>`) until the
 * mailbox exists: an in-memory `MailboxPort`, and the one deliverer that turns its mail into
 * turns through `AutomaticMail`. Routes keep no delivery code of their own (REQ-4.1): a refused
 * or failed turn goes back to the mailbox and counts a try, a message whose tries are spent
 * ends as failed, and a stale brief is dropped by its `debug-case-open` re-check.
 *
 * Order in a conversation: the person's queued messages, then Relay's own accepted plan and
 * review feedback (not yet mail), then the mail in route rank: worker results, schedule runs,
 * then briefs and workflow questions. Holds come from the conversation's saved state on every
 * pass, so they apply again at start: worker results wait for a person's request (`paused`), a
 * person's Stop or Cancel (`systemHeld`) holds schedule runs and the system lane
 * (`SEC-1.3.9`, `SEC-1.3.11`), and so does the scheduler's saved hold for schedule runs. A
 * schedule run starts its own task in a before-turn hook (`SEC-1.3.11`).
 *
 * Nothing here survives a restart (REQ-3.4 waits for Part 3): due schedule runs are read again
 * from the scheduler, and the Debugger briefs again a case it has not counted.
 */
import type { MailRouteId, OwnerAddress, ScheduleInbox } from "../../bridge/index.js";
import {
  AutomaticMail,
  type AutomaticPayload,
  type MailboxPort,
  type PortMailBatch,
  type PortMailPost,
  type PortMailRecord,
  type PortMailState,
} from "./automatic.js";
import { registerWorkerFrames } from "./frames.js";

/** One automatic turn the deliverer asks the conversation to send. */
export type RelayMailTurn = NonNullable<Awaited<ReturnType<AutomaticMail["nextTurn"]>>>;

/** The routes Relay and Custom Assistants take today. */
type RelayRoute = Extract<
  MailRouteId,
  "worker.updates" | "worker.stall" | "schedule.run" | "relay.brief" | "spec.build-question"
>;

export const WORKER_ROUTES: readonly RelayRoute[] = ["worker.updates", "worker.stall"];
/** Briefs and workflow questions: after every other lane, held by a person's Stop. */
const SYSTEM_ROUTES: readonly RelayRoute[] = ["relay.brief", "spec.build-question"];
const SCHEDULE_ROUTE: RelayRoute = "schedule.run";

/** The before-turn hook that gives a schedule run a task of its own (`SEC-1.3.11`). */
const SCHEDULE_TASK_HOOK = "schedule.task";

const OPEN: readonly PortMailState[] = ["waiting", "in_turn"];

/** The mailbox's backoff after a refused or failed turn: 1 s, doubling, at most a minute. */
function retryDelay(tries: number): number {
  return Math.min(60_000, 1_000 * 2 ** Math.max(0, tries - 1));
}

/** The conversation's run, as a delivery pass reads it. */
export interface RelayMailRun {
  id: string;
  turns: number;
}

/** What one Relay or Custom Assistant conversation gives its deliverer. */
export interface RelayMailHost {
  readonly address: OwnerAddress;
  /** The connection epoch: a pass started on an earlier connection does nothing. */
  epoch(): number;
  closing(): boolean;
  /** The run when it is idle and may take a turn now, or undefined. */
  idleRun(): RelayMailRun | undefined;
  /** A person's Send now owns the next turn. */
  interrupting(): boolean;
  /** A person's queued message may go now. */
  humanReady(): boolean;
  /** Sends the person's next queued message. */
  sendHuman(run: RelayMailRun): Promise<void>;
  /** Worker results wait for a person's request. */
  paused(): boolean;
  /** A person's Stop or Cancel. */
  systemHeld(): boolean;
  /** Whether a schedule run waits, and the scheduler's saved hold. */
  schedules(): { due: boolean; held: boolean } | undefined;
  takeSchedules(): Promise<{ text: string; inbox: ScheduleInbox } | undefined>;
  schedulesDelivered(inbox: ScheduleInbox): Promise<void>;
  /** Relay's own accepted plan or review feedback may go now. */
  ownWorkPending(): boolean;
  /** Sends Relay's own plan or feedback; it records its own failure. */
  deliverOwnWork(run: RelayMailRun): Promise<void>;
  /** Starts the task a schedule run goes under; runs before the turn. */
  scheduleTask(): void;
  /** Sends one automatic turn; false or a throw returns it to the mailbox. */
  sendTurn(run: RelayMailRun, turn: RelayMailTurn): Promise<boolean>;
  /** Worker results reached the conversation. */
  workersDelivered(): void;
  /** Runs one pass on the conversation's turn chain. */
  chain(work: () => Promise<void>): void;
}

/** The Debugger's side of a brief: whether its cases are still open, and counting it. */
export interface RelayBriefPort {
  open(caseIds: readonly string[]): boolean;
  counted(caseIds: readonly string[]): void | Promise<void>;
}

/** An in-memory `MailboxPort` for Relay and Custom Assistants. Ended mail is not kept. */
export class InterimRelayStore implements MailboxPort {
  private rows: PortMailRecord[] = [];
  private seq = 0;
  private batches = 0;

  /**
   * `retryMs` is the mailbox's own backoff (as Part 3's has): a returned message waits that
   * long, by its try count, before it may go again.
   */
  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly retryMs: (tries: number) => number = retryDelay,
  ) {}

  insert(post: PortMailPost): PortMailRecord {
    const existing =
      post.key === undefined
        ? undefined
        : this.rows.find((row) => row.to === post.to && row.key === post.key);
    if (existing) return { ...existing };
    const row: PortMailRecord = {
      ...post,
      id: `mail-${++this.seq}`,
      acceptedAt: new Date().toISOString(),
      seq: this.seq,
      state: "waiting",
      tries: 0,
      repeat: false,
    };
    this.rows.push(row);
    return { ...row };
  }

  list(to: OwnerAddress, states?: readonly PortMailState[]): PortMailRecord[] {
    return this.rows
      .filter((row) => row.to === to && (!states || states.includes(row.state)))
      .map((row) => ({ ...row }));
  }

  takeBatch(to: OwnerAddress, ids: readonly string[]): PortMailBatch | undefined {
    const rows = ids
      .map((id) => this.rows.find((row) => row.id === id))
      .filter((row): row is PortMailRecord => row?.to === to && row.state === "waiting");
    if (!rows.length) return undefined;
    const id = `batch-${++this.batches}`;
    for (const row of rows) {
      row.state = "in_turn";
      row.batchId = id;
    }
    return { id, to, rows: rows.map((row) => ({ ...row })) };
  }

  markDelivered(batchId: string): PortMailRecord[] {
    return this.end((row) => row.batchId === batchId && row.state === "in_turn", "delivered");
  }

  returnBatch(batchId: string, _reason: string): PortMailRecord[] {
    const rows = this.rows.filter((row) => row.batchId === batchId && row.state === "in_turn");
    for (const row of rows) {
      row.state = "waiting";
      row.tries++;
      row.nextTryAt = new Date(this.now().getTime() + this.retryMs(row.tries)).toISOString();
      delete row.batchId;
    }
    return rows.map((row) => ({ ...row }));
  }

  settle(target: string | { from: string; key: string }): PortMailRecord[] {
    return this.end(
      (row) =>
        OPEN.includes(row.state) &&
        (typeof target === "string"
          ? row.id === target
          : row.from === target.from && row.key === target.key),
      "settled",
    );
  }

  private end(match: (row: PortMailRecord) => boolean, state: PortMailState): PortMailRecord[] {
    const ended = this.rows.filter(match);
    this.rows = this.rows.filter((row) => !ended.includes(row));
    return ended.map((row) => ({ ...row, state }));
  }
}

/**
 * The automatic mail of every Relay and Custom Assistant conversation: one store and one
 * `AutomaticMail` with the re-checks, hooks, effects and frames these routes save by name.
 */
export class InterimRelayMail {
  readonly store: InterimRelayStore;
  readonly mail: AutomaticMail;
  readonly now: () => Date;
  private readonly lanes = new Map<OwnerAddress, RelayLanes>();
  private briefs: RelayBriefPort | undefined;

  constructor(
    options: { tries?: number; now?: () => Date; retryMs?: (tries: number) => number } = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.store = new InterimRelayStore(this.now, options.retryMs);
    this.mail = new AutomaticMail(this.store, {
      now: this.now,
      ...(options.tries === undefined ? {} : { tries: options.tries }),
      outcome: ({ mail, outcome }) => {
        // Tries spent: Part 3 escalates the message; here it ends.
        if (outcome === "failed") this.store.settle(mail.id);
        this.lanes.get(mail.to)?.ended(mail.id, outcome === "delivered");
      },
      warn: (message) => process.emitWarning(message, { code: "CODE60_RELAY_MAIL" }),
    });
    registerWorkerFrames(this.mail);
    const host = (mail: PortMailRecord) => this.lanes.get(mail.to)?.host;
    const caseIds = (args: unknown): string[] =>
      Array.isArray((args as { caseIds?: unknown } | undefined)?.caseIds)
        ? (args as { caseIds: unknown[] }).caseIds.filter(
            (id): id is string => typeof id === "string",
          )
        : [];
    // Without the Debugger attached a brief stands.
    this.mail.registerRecheck(
      "debug-case-open",
      (args) => this.briefs?.open(caseIds(args)) ?? true,
    );
    this.mail.registerEffect("debug.briefCounted", (args) => this.briefs?.counted(caseIds(args)));
    this.mail.registerBeforeTurn(SCHEDULE_TASK_HOOK, (_args, mail) => {
      const owner = host(mail);
      if (!owner) throw new Error("The conversation is closed");
      owner.scheduleTask();
    });
    this.mail.registerEffect("schedules.delivered", (args, { mail }) =>
      host(mail)?.schedulesDelivered(args as unknown as ScheduleInbox),
    );
    // Once per turn, however many results it carried.
    let lastBatch: string | undefined;
    this.mail.registerEffect("activity.received", (_args, { mail }) => {
      if (mail.batchId !== undefined && mail.batchId === lastBatch) return;
      lastBatch = mail.batchId;
      host(mail)?.workersDelivered();
    });
  }

  /** The Debugger's re-check and count for briefs (`debug-case-open`, `debug.briefCounted`). */
  attachBriefs(briefs: RelayBriefPort): void {
    this.briefs = briefs;
  }

  /** One conversation's lanes. A conversation opened again at the same address replaces them. */
  attach(host: RelayMailHost): RelayLanes {
    this.lanes.get(host.address)?.detach();
    const lanes = new RelayLanes(this, host);
    this.lanes.set(host.address, lanes);
    return lanes;
  }

  /** @internal */
  forget(lanes: RelayLanes): void {
    if (this.lanes.get(lanes.host.address) === lanes) this.lanes.delete(lanes.host.address);
  }
}

/** One conversation's automatic lanes: what it posted, and the passes that deliver it. */
export class RelayLanes {
  /** A pass is on the turn chain and has not started yet; another wake joins it. */
  private queued = false;
  /** Wakes a pass when the earliest returned message may go again (the mailbox's backoff). */
  private retry: ReturnType<typeof setTimeout> | undefined;
  private readonly waiters = new Map<string, (delivered: boolean) => void>();
  /** A workflow question's holder check, asked just before its turn: false drops it. */
  private readonly currents = new Map<string, () => boolean>();
  private detached = false;

  constructor(
    readonly owner: InterimRelayMail,
    readonly host: RelayMailHost,
  ) {}

  private get to(): OwnerAddress {
    return this.host.address;
  }

  /** Posts worker results or a stall notice. */
  async postWorker(
    route: "worker.updates" | "worker.stall",
    payload: Pick<AutomaticPayload, "text" | "taskId" | "key">,
  ): Promise<void> {
    await this.owner.mail.postAutomatic(route, this.to, {
      ...payload,
      delivered: [{ name: "activity.received" }],
    });
    this.wake();
  }

  /** Posts a brief or workflow question; returns its mail id once it is in the mailbox. */
  async post(
    route: "relay.brief" | "spec.build-question",
    payload: AutomaticPayload,
    current?: () => boolean,
  ): Promise<string> {
    const id = await this.owner.mail.postAutomatic(route, this.to, payload);
    if (current) this.currents.set(id, current);
    this.wake();
    return id;
  }

  /**
   * Resolves true once a message was delivered, false once it ended otherwise: dropped as
   * stale, its tries spent, or the conversation closed.
   */
  outcome(id: string): Promise<boolean> {
    if (this.detached || !this.owner.store.list(this.to, OPEN).some((row) => row.id === id))
      return Promise.resolve(false);
    return new Promise((resolve) => {
      const earlier = this.waiters.get(id);
      this.waiters.set(id, (delivered) => {
        earlier?.(delivered);
        resolve(delivered);
      });
    });
  }

  /** The open mail of some routes, waiting or in a turn. */
  open(routes: readonly MailRouteId[]): PortMailRecord[] {
    return this.owner.store
      .list(this.to, OPEN)
      .filter((row) => row.automatic && routes.includes(row.automatic.route));
  }

  /** Whether a brief or question waits for its turn. */
  systemWaiting(): boolean {
    return this.open(SYSTEM_ROUTES).length > 0;
  }

  /**
   * Settles the waiting mail of some routes, as a reconnect ends the tasks worker results
   * belong to. Mail already in a turn is left to that turn.
   */
  clear(routes: readonly MailRouteId[]): void {
    if (this.detached) return;
    for (const row of this.open(routes))
      if (row.state === "waiting")
        for (const ended of this.owner.store.settle(row.id)) this.ended(ended.id, false);
  }

  /**
   * The conversation closed: all its mail goes with it, waiting or in a turn, and every caller
   * waiting on it is answered, so nothing it left reaches a conversation opened later at the
   * same address.
   */
  detach(): void {
    if (this.detached) return;
    this.detached = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    for (const row of this.owner.store.list(this.to, OPEN))
      for (const ended of this.owner.store.settle(row.id)) this.ended(ended.id, false);
    for (const id of [...this.waiters.keys()]) this.ended(id, false);
    this.owner.forget(this);
  }

  /** @internal Settles a caller waiting on a message. */
  ended(id: string, delivered: boolean): void {
    this.currents.delete(id);
    const waiter = this.waiters.get(id);
    this.waiters.delete(id);
    waiter?.(delivered);
  }

  /** Puts one delivery pass on the conversation's turn chain when something may go. */
  wake(): void {
    const host = this.host;
    if (this.queued || this.detached || host.closing()) return;
    this.dropMoved();
    this.applyHolds();
    const schedules = host.schedules();
    const scheduleDue = !host.systemHeld() && !!schedules?.due && !schedules.held;
    const mailWaiting = this.owner.store
      .list(this.to, ["waiting"])
      .some((row) => !this.owner.mail.held(this.to, row.automatic?.route as MailRouteId));
    const ownWork = !host.paused() && host.ownWorkPending();
    if (!host.humanReady() && !ownWork && !scheduleDue && !mailWaiting) return;
    this.queued = true;
    host.chain(async () => {
      this.queued = false;
      await this.pass();
    });
  }

  /**
   * Drops waiting workflow questions that moved on from this conversation (their holder check
   * says false), so a held question does not keep its caller waiting.
   */
  private dropMoved(): void {
    for (const row of this.owner.store.list(this.to, ["waiting"]))
      if (this.currents.get(row.id)?.() === false)
        for (const ended of this.owner.store.settle(row.id)) this.ended(ended.id, false);
  }

  /** Wakes a pass once the earliest message in backoff may go again. */
  private retryLater(): void {
    if (this.retry || this.detached) return;
    const now = this.owner.now().getTime();
    const next = this.owner.store
      .list(this.to, ["waiting"])
      .map((row) => (row.nextTryAt ? Date.parse(row.nextTryAt) : Number.NaN))
      .filter((at) => at > now)
      .sort((a, b) => a - b)[0];
    if (next === undefined) return;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      this.wake();
    }, next - now);
    (this.retry as { unref?: () => void }).unref?.();
  }

  /** The conversation's saved held state, as mailbox holds. */
  private applyHolds(): void {
    const { mail } = this.owner;
    const set = (id: string, on: boolean, routes: readonly MailRouteId[]) =>
      on ? mail.hold(this.to, id, routes) : mail.release(this.to, id);
    set("stop", this.host.systemHeld(), [SCHEDULE_ROUTE, ...SYSTEM_ROUTES]);
    set("paused", this.host.paused(), WORKER_ROUTES);
    set("schedules", this.host.schedules()?.held === true, [SCHEDULE_ROUTE]);
  }

  /** One delivery: the person first, then Relay's own work, then the mail in rank order. */
  private async pass(): Promise<void> {
    try {
      await this.deliverOne();
    } finally {
      this.retryLater();
    }
  }

  private async deliverOne(): Promise<void> {
    const host = this.host;
    const epoch = host.epoch();
    const run = host.idleRun();
    if (this.detached || !run || host.interrupting()) return;
    if (host.humanReady()) return host.sendHuman(run);
    this.applyHolds();
    if (!host.paused() && host.ownWorkPending()) {
      // Plans and feedback record their own failure; the mail is not paused by it.
      await host.deliverOwnWork(run).catch(() => {});
      return;
    }
    const mail = this.owner.mail;
    this.dropMoved();
    // A schedule run's text is read in the pass that sends it, so its runs and notices are
    // current: one outranked in an earlier pass is read again. A refused one keeps its tries.
    for (const row of this.open([SCHEDULE_ROUTE]))
      if (row.state === "waiting" && row.tries === 0) this.owner.store.settle(row.id);
    const schedules = host.schedules();
    const workersWaiting = this.open(WORKER_ROUTES).some(
      (row) => row.state === "waiting" && !mail.held(this.to, row.automatic?.route as MailRouteId),
    );
    if (
      !workersWaiting &&
      !host.systemHeld() &&
      schedules?.due &&
      !schedules.held &&
      !this.open([SCHEDULE_ROUTE]).length
    ) {
      const delivery = await host.takeSchedules().catch(() => undefined);
      // The connection changed or the run got busy while the schedule was read.
      if (this.detached || epoch !== host.epoch() || !host.idleRun()) return;
      if (delivery)
        await mail.postAutomatic(SCHEDULE_ROUTE, this.to, {
          text: delivery.text,
          key: SCHEDULE_ROUTE,
          before: [{ name: SCHEDULE_TASK_HOOK }],
          delivered: [
            {
              name: "schedules.delivered",
              args: JSON.parse(JSON.stringify(delivery.inbox)) as never,
            },
          ],
        });
    }
    // A message in backoff (a schedule run whose task could not start, a refused turn) is
    // skipped until it may go again, so it never blocks the mail behind it.
    // A before-turn hook that threw returns its message into backoff and gives no turn; the mail
    // behind it may still go in this pass.
    const turn = (await mail.nextTurn(this.to)) ?? (await mail.nextTurn(this.to));
    if (!turn) return;
    if (turn.mailIds.some((id) => this.currents.get(id)?.() === false)) {
      // The question moved on from this conversation: drop it, uncounted.
      await mail.finish(turn.batchId, { delivered: false, reason: "No longer current" });
      for (const id of turn.mailIds) {
        this.owner.store.settle(id);
        this.ended(id, false);
      }
      return;
    }
    let sent = false;
    let failure: unknown;
    try {
      sent = await host.sendTurn(run, turn);
    } catch (cause) {
      failure = cause;
    }
    await mail.finish(
      turn.batchId,
      sent
        ? { delivered: true }
        : {
            delivered: false,
            reason:
              failure instanceof Error ? failure.message : "The conversation refused the turn",
          },
    );
  }
}
