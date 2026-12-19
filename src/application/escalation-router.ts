import {
  formatOwner,
  isOwnerAddress,
  type OwnerAddress,
  parseOwner,
  type SpecChatBuildQuestion,
} from "../bridge/index.js";
import {
  type Escalation,
  markDelivered,
  type Reachability,
  startEscalation,
  step,
} from "../core/index.js";

import { questionMailItem } from "./mailbox-questions.js";

/** How often the router looks again without a change, so a step's time limit is kept. */
const ESCALATION_SWEEP_MS = 60_000;

/** What an item asks of its holder. */
type EscalationAsk =
  /** A question a workflow waits on. */
  | { kind: "question"; question: SpecChatBuildQuestion }
  /** A spec the Factory stopped in Needs attention, with the stage's name and the note. */
  | { kind: "attention"; specId: string; stage: string; note: string };

/** One item routed along its owner's chain (REQ-3.1, REQ-4.1). */
export type EscalationItem = EscalationAsk & {
  /** `${workflowId}:${questionId}`, or `attentionItemId` for a Needs attention stop. */
  itemId: string;
  /** The recorded owner; `null` sends the item straight to the person. */
  owner: OwnerAddress | null;
  /** The project folder the item belongs to. */
  repository: string;
};

/**
 * A record as the router reads it: a workflow, or a Factory task, with its open items and the
 * escalations saved on it.
 */
export interface EscalationRecord {
  /** Unique across every source: a workflow's id, or `factory:<taskId>`. */
  recordId: string;
  /** Every item still open. An item missing here is settled (REQ-4.5). */
  items: readonly EscalationItem[];
  saved: readonly Escalation[];
}

/** Where items come from and where their escalations are saved. */
export interface EscalationSource {
  records(): readonly EscalationRecord[];
  /** Replaces the escalations saved on a record; an empty list removes them. */
  save(recordId: string, escalations: readonly Escalation[]): void;
}

/**
 * Sends an item to one holder through the queue that kind of owner already uses (REQ-7.1).
 * `busy` is offered again at a later sweep; `unreachable` moves the item on at once (REQ-4.4).
 * `current` is false once the item no longer waits at this holder, so a delivery still waiting
 * there can be dropped (REQ-4.5).
 */
export type EscalationDelivery = (
  holder: OwnerAddress,
  item: EscalationItem,
  current: () => boolean,
) => Promise<Reachability>;

/** The queues each kind of owner uses today, which `ownerDelivery` sends through. */
export interface OwnerQueues {
  /**
   * A spec's Work Owner or a project chat: reachable once the question's turn is sent,
   * unreachable when the chat is gone, held or in a project that is not open.
   */
  chat(
    target: { repository: string; owner: { specId: string } | { chatId: string } },
    question: SpecChatBuildQuestion,
    current: () => boolean,
  ): Promise<Reachability>;
  /** Relay or an open Custom Assistant, through the system lane Debugger briefs use. */
  conversation(
    address: OwnerAddress,
    question: SpecChatBuildQuestion,
    current: () => boolean,
  ): Promise<Reachability>;
  /** A spec's Work Owner hears of its Needs attention stop as the Factory's note it gets today. */
  attention(
    repository: string,
    item: { itemId: string; specId: string; stage: string; note: string },
    current: () => boolean,
  ): Promise<Reachability>;
  /**
   * Relay takes a Needs attention stop through the Supervisor's case for it, the path it uses
   * today: unreachable while Relay escalation is off, today's turns are spent, a person's Stop
   * holds Relay or the case's briefs are used up (REQ-5.2).
   */
  relayCase(specId: string): Reachability;
}

/**
 * Sends an item to one holder through the queue that kind of owner uses today (REQ-7.1). A chat
 * that is gone, held, or in a project that is not open here, is unreachable, so the item moves on
 * at once (REQ-4.4).
 */
export function ownerDelivery(queues: OwnerQueues): EscalationDelivery {
  return async (holder, item, current) => {
    const owner = parseOwner(holder);
    if (item.kind === "attention") {
      if (owner.kind === "spec" && owner.specId === item.specId)
        return queues.attention(item.repository, item, current);
      return owner.kind === "relay" ? queues.relayCase(item.specId) : "unreachable";
    }
    if (owner.kind === "relay" || owner.kind === "assistant")
      return queues.conversation(holder, item.question, current);
    const target = owner.kind === "spec" ? { specId: owner.specId } : { chatId: owner.runId };
    return queues.chat({ repository: item.repository, owner: target }, item.question, current);
  };
}

/** A Factory task as the router's Factory source reads it. */
export interface FactoryEscalationTask {
  project: string;
  taskId: string;
  specId: string;
  /** Set while the task is in Needs attention, with when it entered it. */
  attention?: { stage: string; note: string; since: string };
  escalation?: Escalation;
}

/**
 * The item id of one Needs attention stop: the spec and when it stopped there, so a later stop of
 * the same spec starts its own chain and never meets an earlier stop's delivery.
 */
export function attentionItemId(specId: string, since: string): string {
  const at = Date.parse(since);
  return `spec:${specId}:attention:${Number.isFinite(at) ? at : 0}`;
}

/**
 * The Factory's Needs attention stops as a source (REQ-3.1): each goes to its spec's Work Owner
 * first, and its escalation is saved on the Factory task. A task that left Needs attention still
 * listed with an escalation is settled, so that escalation is removed.
 */
export function factoryEscalationSource(ports: {
  tasks(): readonly FactoryEscalationTask[];
  save(project: string, taskId: string, escalation: Escalation | undefined): Promise<void>;
}): EscalationSource {
  const where = new Map<string, { project: string; taskId: string }>();
  return {
    records: () =>
      ports.tasks().map((task) => {
        const recordId = `factory:${task.taskId}`;
        where.set(recordId, { project: task.project, taskId: task.taskId });
        const stop = task.attention;
        const items: EscalationItem[] = stop
          ? [
              {
                kind: "attention",
                itemId: attentionItemId(task.specId, stop.since),
                owner: formatOwner({ kind: "spec", specId: task.specId }),
                repository: task.project,
                specId: task.specId,
                stage: stop.stage,
                note: stop.note,
              },
            ]
          : [];
        return { recordId, items, saved: task.escalation ? [task.escalation] : [] };
      }),
    save: (recordId, escalations) => {
      const task = where.get(recordId);
      if (!task) return;
      void ports.save(task.project, task.taskId, escalations[0]).catch(() => {
        /* The task keeps its last saved escalation; the next change saves again. */
      });
    },
  };
}

export interface EscalationRouterOptions {
  now?: () => Date;
  /** Starts the sweep timer; returns its cancel. Tests pass their own. */
  every?: (run: () => void, ms: number) => () => void;
}

/** What readers (alerts, incidents, the UI) are told about one item. */
export interface EscalationHolder {
  /** `null` is the person. */
  holder: OwnerAddress | null;
  since: string;
  movesAt: string | null;
  delivered: boolean;
}

const defaultEvery = (run: () => void, ms: number) => {
  const timer = setInterval(run, ms);
  timer.unref?.();
  return () => clearInterval(timer);
};

/**
 * The escalation router: on every workflow change and once a minute it moves each open question
 * along its one chain with `step()`, sends it once to each new holder, saves the result on the
 * workflow record so a restart resumes from the saved holder, and drops it once it is settled.
 * A `code60_decide_workflow` decision is not one of these items: it keeps its own path and fixed
 * default (KB-SUB-001).
 */
export class EscalationRouter {
  private readonly now: () => Date;
  private readonly every: NonNullable<EscalationRouterOptions["every"]>;
  /** The latest escalation of every open item, by item id. */
  private readonly latest = new Map<
    string,
    { source: EscalationSource; recordId: string; escalation: Escalation }
  >();
  /** The holder each item's delivery found unreachable, so `step()` moves it on. */
  private readonly unreachable = new Map<string, OwnerAddress>();
  /**
   * Deliveries in flight, as `${itemId}\n${holder}`. One that still waits at an earlier holder
   * never holds up the next one; it is dropped there once `current` says so (REQ-4.3).
   */
  private readonly sending = new Set<string>();
  private readonly sources: readonly EscalationSource[];
  private readonly listeners = new Set<() => void>();
  private cancel: (() => void) | undefined;
  private sweeping = false;
  private again = false;
  /** Nothing is routed before `start`, so no item moves on while the host is still starting. */
  private stopped = true;

  constructor(
    sources: EscalationSource | readonly EscalationSource[],
    private readonly deliver: EscalationDelivery,
    options: EscalationRouterOptions = {},
  ) {
    this.sources = Array.isArray(sources) ? sources : [sources as EscalationSource];
    this.now = options.now ?? (() => new Date());
    this.every = options.every ?? defaultEvery;
  }

  /** Sweeps now and then once a minute until `stop`. */
  start(): void {
    this.stopped = false;
    this.cancel ??= this.every(() => this.sweep(), ESCALATION_SWEEP_MS);
    this.sweep();
  }

  stop(): void {
    this.stopped = true;
    this.cancel?.();
    this.cancel = undefined;
  }

  /** Who holds an item now and when it moves on; undefined when it is not open. */
  holderOf(itemId: string): EscalationHolder | undefined {
    const entry = this.latest.get(itemId)?.escalation;
    return (
      entry && {
        holder: entry.holder,
        since: entry.since,
        movesAt: entry.movesAt,
        delivered: entry.delivered,
      }
    );
  }

  /** The open escalations of one record: a workflow's id, or `factory:<taskId>`. */
  escalationsFor(recordId: string): Escalation[] {
    return [...this.latest.values()]
      .filter((entry) => entry.recordId === recordId)
      .map((entry) => structuredClone(entry.escalation));
  }

  /**
   * A holder that was sent an item can no longer take it (a limit reached after delivery, or it
   * passed the item on itself): the item moves to the next step now (REQ-4.4). Nothing happens
   * when that holder no longer holds the item.
   */
  release(itemId: string, holder: OwnerAddress): void {
    if (this.latest.get(itemId)?.escalation.holder !== holder) return;
    this.unreachable.set(itemId, holder);
    this.sweep();
  }

  /** Re-read the source at turn end. Only unresolved Work Owner items can advance. */
  ownerTurnEnded(message: Parameters<typeof questionMailItem>[0]): void {
    if (!message.to.startsWith("spec:")) return;
    const item = questionMailItem(message);
    if (item && isOwnerAddress(item.holder)) this.release(item.itemId, item.holder);
  }

  /** Called after any holder moves, is delivered to, or is settled. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Moves every open item as far as its saved state and the clock require. Never throws. */
  sweep(): void {
    if (this.stopped) return;
    // A delivery that settles during a sweep asks for one more, run right after this one.
    if (this.sweeping) {
      this.again = true;
      return;
    }
    this.sweeping = true;
    let changed = false;
    try {
      do {
        this.again = false;
        changed = this.pass() || changed;
      } while (this.again);
    } finally {
      this.sweeping = false;
    }
    if (changed) this.emit();
  }

  private pass(): boolean {
    const now = this.now();
    const open = new Set<string>();
    let changed = false;
    for (const source of this.sources) {
      let records: readonly EscalationRecord[];
      try {
        records = source.records();
      } catch {
        // A source that cannot be read now (no database) keeps its items as they were.
        for (const [itemId, entry] of this.latest) if (entry.source === source) open.add(itemId);
        continue;
      }
      for (const record of records) changed = this.place(source, record, now, open) || changed;
    }
    // Settled: offered to no later step, and a delivery still waiting is dropped (REQ-4.5).
    for (const itemId of [...this.latest.keys()]) {
      if (open.has(itemId)) continue;
      this.latest.delete(itemId);
      this.unreachable.delete(itemId);
      changed = true;
    }
    return changed;
  }

  /** Steps each open item of one record, offers it to a new holder, and saves what moved. */
  private place(
    source: EscalationSource,
    record: EscalationRecord,
    now: Date,
    open: Set<string>,
  ): boolean {
    const saved = new Map(record.saved.map((entry) => [entry.itemId, entry]));
    const next: Escalation[] = [];
    let dirty = record.saved.some(
      (entry) => !record.items.some((item) => item.itemId === entry.itemId),
    );
    for (const item of record.items) {
      open.add(item.itemId);
      const before = this.latest.get(item.itemId)?.escalation ?? saved.get(item.itemId);
      const after = step(before ?? startEscalation(item.itemId, item.owner, now), {
        now,
        reachable: (address) =>
          this.unreachable.get(item.itemId) === address ? "unreachable" : "reachable",
      });
      if (after !== before) dirty = true;
      this.latest.set(item.itemId, { source, recordId: record.recordId, escalation: after });
      next.push(after);
      const holder = after.holder;
      if (holder !== null && !after.delivered && !this.sending.has(`${item.itemId}\n${holder}`))
        this.send(item, holder);
    }
    if (dirty) this.save(source, record.recordId, next);
    return dirty;
  }

  private save(source: EscalationSource, recordId: string, escalations: readonly Escalation[]) {
    try {
      source.save(recordId, escalations);
    } catch {
      /* The record keeps its last saved escalations; the next sweep saves again. */
    }
  }

  /** Offers an item once to its holder; at most one delivery per item and holder is in flight. */
  private send(item: EscalationItem, holder: OwnerAddress): void {
    const key = `${item.itemId}\n${holder}`;
    this.sending.add(key);
    const current = () =>
      !this.stopped && this.latest.get(item.itemId)?.escalation.holder === holder;
    void Promise.resolve()
      .then(() => this.deliver(holder, item, current))
      .catch((): Reachability => "busy")
      .then((result) => {
        this.sending.delete(key);
        if (this.stopped) return;
        const entry = this.latest.get(item.itemId);
        // Settled or moved on while it was being sent: nothing more to record for this holder.
        if (!entry || entry.escalation.holder !== holder) return;
        if (result === "reachable") {
          entry.escalation = markDelivered(entry.escalation);
          this.save(entry.source, entry.recordId, this.escalationsFor(entry.recordId));
          this.emit();
          return;
        }
        if (result === "unreachable") {
          this.unreachable.set(item.itemId, holder);
          this.sweep();
        }
        // Busy: offered again at the next sweep, while the step's time limit still runs.
      });
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        /* A reader's failure must not stop routing. */
      }
    }
  }
}
