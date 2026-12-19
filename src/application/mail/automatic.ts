import {
  MAIL_ROUTES,
  type MailGroup,
  type MailRouteId,
  type MailRouteKind,
  type MailRouteTrust,
  mailReceiver,
  type OwnerAddress,
  parseOwner,
} from "../../bridge/index.js";
import type { PromptSender } from "../../core/index.js";
import { type ActiveTemplate, mailSender } from "./senders.js";

/**
 * One delivery path for automatic messages (REQ-1.1): a route renders its text as it does today
 * and calls `postAutomatic`; the mailbox's deliverer asks `nextTurn` for the next turn of a
 * conversation and reports back with `finish`. Between the two, this layer orders mail by route
 * rank behind a person's queue (REQ-3.2), joins or separates it per route (REQ-3.1), keeps holds
 * per address (REQ-3.7), runs the saved re-check just before a turn and drops stale mail
 * (REQ-3.5), runs before-turn hooks, and runs effects only once delivery is known (REQ-3.6).
 *
 * Re-checks, hooks and effects are saved with the message as data (a registered name and JSON
 * arguments), never as closures, so they survive a restart; the application fills the registry
 * at start. Retries with backoff, escalation and storage belong to the mailbox (Agent Comms
 * Part 3), not to this layer.
 */

/** JSON a saved re-check, hook or effect may carry. */
type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** A registered name and its saved arguments. */
interface SavedRef<Name extends string = string> {
  name: Name;
  args?: JsonValue;
}

/** The re-checks the application registers (design: "Posting, re-checks and effects"). */
type RecheckKind = "gate" | "debug-case-open" | "plan-accepted" | "feedback-pending";
/** The effects the application registers. */
type EffectKind =
  | "schedules.delivered"
  | "plan.running"
  | "plan.failed"
  | "debug.briefCounted"
  | "feedback.cleared"
  | "activity.received";

/** What this layer saves with each automatic message. */
interface AutomaticMeta {
  route: MailRouteId;
  taskId?: string;
  recheck?: SavedRef;
  /** Run in order once the message is taken into a turn, before the turn starts. */
  before?: SavedRef[];
  /** Run once the mailbox reports the message delivered. */
  delivered?: SavedRef[];
  /** Run once the mailbox reports the message failed: every try used. */
  failed?: SavedRef[];
}

/** Where a message stands; the same states as Part 3's `MailState`. */
export type PortMailState = "waiting" | "in_turn" | "delivered" | "settled" | "escalated";

/**
 * A post, shaped as Part 3's `MailPost` plus `automatic`. Part 3 has no field for it yet: it
 * needs one saved column (JSON) so the route and saved refs survive a restart.
 */
export interface PortMailPost {
  from: "code60";
  to: OwnerAddress;
  kind: MailRouteKind;
  trust: MailRouteTrust;
  text: string;
  key?: string;
  automatic?: AutomaticMeta;
}

/** A stored message, shaped as Part 3's `MailRecord`. */
export interface PortMailRecord extends PortMailPost {
  id: string;
  acceptedAt: string;
  seq: number;
  state: PortMailState;
  tries: number;
  repeat: boolean;
  nextTryAt?: string;
  batchId?: string;
}

export interface PortMailBatch {
  id: string;
  to: OwnerAddress;
  rows: PortMailRecord[];
}

/**
 * The narrow part of the mailbox store this layer uses. Replace with Part 3's `MailboxStore`
 * (`src/application/mailbox-store.ts`) when #911 merges: the names and shapes mirror it, with
 * two additions it needs first. `takeBatch` takes the ids to carry, in order, because Part 3's
 * takes every due message in acceptance order and so can neither rank nor separate routes; and
 * `PortMailPost.automatic` needs a saved column.
 */
export interface MailboxPort {
  insert(post: PortMailPost): PortMailRecord;
  /** A mailbox's messages in acceptance order. */
  list(to: OwnerAddress, states?: readonly PortMailState[]): PortMailRecord[];
  /** Moves the named waiting messages into one turn, in the order given. */
  takeBatch(to: OwnerAddress, ids: readonly string[]): PortMailBatch | undefined;
  markDelivered(batchId: string): PortMailRecord[];
  /** The batch did not reach its receiver: each message waits again with one more try counted. */
  returnBatch(batchId: string, reason: string): PortMailRecord[];
  settle(target: string | { from: string; key: string }): PortMailRecord[];
}

type MailOutcome = "delivered" | "failed" | "dropped";

export interface AutomaticPayload {
  /** Rendered from the catalog, as today. For a route sent together, one item of the turn. */
  text: string;
  taskId?: string;
  /** Posting again with the key of a message still open gives that message back. */
  key?: string;
  recheck?: SavedRef<RecheckKind>;
  before?: SavedRef[];
  delivered?: SavedRef<EffectKind>[];
  failed?: SavedRef<EffectKind>[];
}

/** One automatic turn for the deliverer to start, and to report back with `finish`. */
interface AutomaticTurn {
  batchId: string;
  to: OwnerAddress;
  route: MailRouteId;
  mailIds: string[];
  text: string;
  /** Undefined: send as a person's own request (`origin: undefined`), as the route does today. */
  sender: PromptSender | undefined;
  /** The task the turn belongs to, as the route passes it today (plans, feedback, workers). */
  taskId?: string;
  /** True when a turn may already have carried one of the messages before a restart. */
  repeat: boolean;
}

/** Joins the items of a route sent together into one turn's text. */
export type Frame = (
  items: readonly { text: string; taskId?: string }[],
  to: OwnerAddress,
) => string;

export type Recheck = (args: JsonValue | undefined) => boolean | Promise<boolean>;
export type BeforeTurn = (args: JsonValue | undefined, mail: PortMailRecord) => unknown;
export type Effect = (
  args: JsonValue | undefined,
  context: { outcome: Exclude<MailOutcome, "dropped">; mail: PortMailRecord },
) => unknown;

export interface AutomaticMailOptions {
  /** Failed tries after which a message is spent; Part 3's `MAILBOX_LIMITS.tries`. */
  tries?: number;
  now?: () => Date;
  /** The active template of a prompt, for senders and frames that use it. */
  template?: ActiveTemplate;
  /** Told of every message that ends: delivered, failed or dropped as stale. */
  outcome?: (event: { mail: PortMailRecord; outcome: MailOutcome }) => void;
  /** Told of a saved name nothing registered, or a hook or effect that threw. */
  warn?: (message: string) => void;
}

/** A hold on one conversation's automatic mail: every route, or only the routes named. */
type Hold = ReadonlySet<MailRouteId> | "all";

const DEFAULT_TRIES = 6;

export class AutomaticMail {
  private readonly rechecks = new Map<string, Recheck>();
  private readonly hooks = new Map<string, BeforeTurn>();
  private readonly effects = new Map<string, Effect>();
  private readonly frames = new Map<string, Frame>();
  private readonly holds = new Map<OwnerAddress, Map<string, Hold>>();
  /** One turn decision at a time per conversation. */
  private readonly turns = new Map<OwnerAddress, Promise<unknown>>();

  constructor(
    private readonly port: MailboxPort,
    private readonly options: AutomaticMailOptions = {},
  ) {}

  registerRecheck(name: RecheckKind, recheck: Recheck): void {
    this.rechecks.set(name, recheck);
  }
  registerBeforeTurn(name: string, hook: BeforeTurn): void {
    this.hooks.set(name, hook);
  }
  registerEffect(name: EffectKind, effect: Effect): void {
    this.effects.set(name, effect);
  }
  /** The frame for a `together` batch name, for one conversation kind or every kind. */
  registerFrame(batch: string, frame: Frame, kind?: ReturnType<typeof parseOwner>["kind"]): void {
    this.frames.set(kind ? `${batch}@${kind}` : batch, frame);
  }

  /**
   * Posts one automatic message to a conversation's mailbox at its owner address, with the
   * route's kind and trust from the route table. Throws when the route never goes to that kind
   * of conversation, or a saved argument is not JSON.
   */
  async postAutomatic<R extends MailRouteId>(
    route: R,
    to: OwnerAddress,
    payload: AutomaticPayload,
  ): Promise<string> {
    if (!mailReceiver(route, parseOwner(to).kind))
      throw new Error(`Route ${route} does not go to ${to}`);
    if (payload.text.trim() === "") throw new Error(`Route ${route} posted no text`);
    const automatic: AutomaticMeta = { route };
    if (payload.taskId !== undefined) automatic.taskId = payload.taskId;
    if (payload.recheck) automatic.recheck = saved(payload.recheck);
    for (const field of ["before", "delivered", "failed"] as const) {
      const refs = payload[field];
      if (refs?.length) automatic[field] = refs.map(saved);
    }
    const { kind, trust } = MAIL_ROUTES[route];
    const post: PortMailPost = { from: "code60", to, kind, trust, text: payload.text, automatic };
    if (payload.key !== undefined) post.key = payload.key;
    return this.port.insert(post).id;
  }

  /**
   * Holds a conversation's automatic mail, all of it or only `routes`, until `release`. Holds are
   * kept in memory: each owner applies its saved held state again at start (a chat's pause,
   * Relay's Stop, the scheduler's saved schedule hold) before the deliverer asks for a turn.
   */
  hold(to: OwnerAddress, id: string, routes?: readonly MailRouteId[]): void {
    const holds = this.holds.get(to) ?? new Map<string, Hold>();
    holds.set(id, routes ? new Set(routes) : "all");
    this.holds.set(to, holds);
  }
  release(to: OwnerAddress, id: string): void {
    const holds = this.holds.get(to);
    holds?.delete(id);
    if (holds?.size === 0) this.holds.delete(to);
  }
  held(to: OwnerAddress, route: MailRouteId): boolean {
    for (const hold of this.holds.get(to)?.values() ?? [])
      if (hold === "all" || hold.has(route)) return true;
    return false;
  }

  /**
   * The next automatic turn for a conversation that is free, or undefined when none may go now:
   * a person's message waits (it goes first), the mail is held, or nothing is due. Stale mail is
   * dropped on the way. The messages it returns are in a turn until `finish`.
   */
  nextTurn(to: OwnerAddress, state: { personWaiting?: boolean } = {}) {
    return this.serial(to, () => this.decide(to, state.personWaiting === true));
  }

  /** The deliverer's report on a turn: effects follow the outcome, never run before it. */
  async finish(
    batchId: string,
    result: { delivered: true } | { delivered: false; reason: string },
  ): Promise<void> {
    if (result.delivered) {
      for (const mail of this.port.markDelivered(batchId)) await this.ended(mail, "delivered");
      return;
    }
    const limit = this.options.tries ?? DEFAULT_TRIES;
    for (const mail of this.port.returnBatch(batchId, result.reason))
      if (mail.tries >= limit) await this.ended(mail, "failed");
  }

  private async decide(to: OwnerAddress, personWaiting: boolean) {
    if (personWaiting) return undefined;
    const kind = parseOwner(to).kind;
    const limit = this.options.tries ?? DEFAULT_TRIES;
    const now = (this.options.now?.() ?? new Date()).toISOString();
    const rank = (mail: PortMailRecord) =>
      mailReceiver(routeOf(mail), kind)?.rank ?? Number.MAX_SAFE_INTEGER;
    let waiting = this.port
      .list(to, ["waiting"])
      .filter(
        (mail) =>
          isRoute(mail.automatic?.route) &&
          mail.tries < limit &&
          (mail.nextTryAt === undefined || mail.nextTryAt <= now) &&
          !this.held(to, routeOf(mail)),
      )
      .sort((a, b) => rank(a) - rank(b) || a.seq - b.seq);
    // Rows a re-check cannot answer yet stay waiting; they are skipped, never dropped.
    const current = async (mail: PortMailRecord): Promise<boolean> => {
      const check = await this.current(mail);
      if (check === "stale") {
        this.port.settle(mail.id);
        this.options.outcome?.({ mail, outcome: "dropped" });
      }
      waiting = check === "current" ? waiting : waiting.filter((entry) => entry !== mail);
      return check === "current";
    };
    let head = waiting[0];
    while (head && !(await current(head))) head = waiting[0];
    if (!head) return undefined;
    const route = routeOf(head);
    const group: MailGroup = MAIL_ROUTES[route].group;
    const carried = [head];
    if (group.mode === "together") {
      const taskId = head.automatic?.taskId;
      for (const mail of waiting.slice(1)) {
        if (carried.length >= group.limit) break;
        const other: MailGroup = MAIL_ROUTES[routeOf(mail)].group;
        if (other.mode !== "together" || other.batch !== group.batch) continue;
        if (group.by === "task" && mail.automatic?.taskId !== taskId) continue;
        if (await current(mail)) carried.push(mail);
      }
    }
    const batch = this.port.takeBatch(
      to,
      carried.map((mail) => mail.id),
    );
    if (!batch) return undefined;
    // A hook that throws returns the batch as a failed try (Part 3 has no way to put a batch back
    // uncounted); hooks must therefore be safe to run again on the next try.
    for (const mail of batch.rows)
      for (const ref of mail.automatic?.before ?? []) {
        const hook = this.hooks.get(ref.name);
        try {
          if (!hook) throw new Error(`no before-turn hook named ${ref.name}`);
          await hook(ref.args, mail);
        } catch (cause) {
          const reason = `Before the turn: ${cause instanceof Error ? cause.message : String(cause)}`;
          this.options.warn?.(reason);
          await this.finish(batch.id, { delivered: false, reason });
          return undefined;
        }
      }
    const taskId = head.automatic?.taskId;
    const text = group.mode === "together" ? this.frame(group.batch, batch.rows, to) : head.text;
    const turn: AutomaticTurn = {
      batchId: batch.id,
      to,
      route,
      mailIds: batch.rows.map((mail) => mail.id),
      text,
      sender: mailSender(route, to, {
        ...(this.options.template ? { template: this.options.template } : {}),
        taskId,
      }),
      repeat: batch.rows.some((mail) => mail.repeat),
      ...(taskId === undefined ? {} : { taskId }),
    };
    return turn;
  }

  /** Whether a message still holds, by its saved re-check. A throw counts as stale. */
  private async current(mail: PortMailRecord): Promise<"current" | "stale" | "unknown"> {
    const ref = mail.automatic?.recheck;
    if (!ref) return "current";
    const recheck = this.rechecks.get(ref.name);
    if (!recheck) {
      this.options.warn?.(`No re-check named ${ref.name}; message ${mail.id} keeps waiting`);
      return "unknown";
    }
    try {
      return (await recheck(ref.args)) === true ? "current" : "stale";
    } catch {
      return "stale";
    }
  }

  private frame(batch: string, rows: readonly PortMailRecord[], to: OwnerAddress): string {
    const frame = this.frames.get(`${batch}@${parseOwner(to).kind}`) ?? this.frames.get(batch);
    const items = rows.map((mail) => ({
      text: mail.text,
      ...(mail.automatic?.taskId === undefined ? {} : { taskId: mail.automatic.taskId }),
    }));
    return frame ? frame(items, to) : items.map((item) => item.text).join("\n\n");
  }

  private async ended(mail: PortMailRecord, outcome: "delivered" | "failed"): Promise<void> {
    this.options.outcome?.({ mail, outcome });
    for (const ref of mail.automatic?.[outcome] ?? []) {
      const effect = this.effects.get(ref.name);
      if (!effect) {
        this.options.warn?.(`No effect named ${ref.name} for message ${mail.id}`);
        continue;
      }
      try {
        await effect(ref.args, { outcome, mail });
      } catch (cause) {
        this.options.warn?.(
          `Effect ${ref.name} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
      }
    }
  }

  private serial<T>(to: OwnerAddress, work: () => Promise<T>): Promise<T> {
    const previous = this.turns.get(to) ?? Promise.resolve();
    const next = previous.then(work, work);
    const settled = next.catch(() => undefined);
    this.turns.set(to, settled);
    void settled.then(() => {
      if (this.turns.get(to) === settled) this.turns.delete(to);
    });
    return next;
  }
}

const isRoute = (route: string | undefined): route is MailRouteId =>
  route !== undefined && Object.hasOwn(MAIL_ROUTES, route);

/** The route of a row `decide` kept: only rows with a known route are kept. */
function routeOf(mail: PortMailRecord): MailRouteId {
  return mail.automatic?.route as MailRouteId;
}

/** Whether a value is plain JSON: no functions, undefined, non-finite numbers or class instances. */
function isJson(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJson);
  if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return false;
  return Object.values(value).every(isJson);
}

/** A copy of a saved ref that is plain JSON, or a throw. */
function saved(ref: SavedRef): SavedRef {
  if (typeof ref.name !== "string" || ref.name === "") throw new Error("A saved ref needs a name");
  if (ref.args === undefined) return { name: ref.name };
  if (!isJson(ref.args)) throw new Error(`Saved ref ${ref.name} has arguments that are not JSON`);
  return { name: ref.name, args: JSON.parse(JSON.stringify(ref.args)) as JsonValue };
}
