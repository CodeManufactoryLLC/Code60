import { dirname, join } from "node:path";
import {
  type AlertTarget,
  isMailAddress,
  isOwnerAddress,
  MAILBOX_PREVIEW_CHARACTERS,
  type MailAddress,
  type MailSender,
  type MailState,
  parseMailAddress,
  type WaitingMail,
} from "../bridge/index.js";
import { mailSender } from "../core/index.js";
import { code60Paths, diagnosticMessage, privateDirectorySync } from "../platform/index.js";
import type { AlertInput } from "./alerts.js";
import type { ApplicationAgents } from "./application-agents.js";
import type { Projects } from "./host-project-state.js";
import type { HostRuns } from "./host-runs.js";
import { HeldMail } from "./mail/held-mail.js";
import { postAutomatic, withdrawnWhenSpent } from "./mail/post.js";
import {
  MAILBOX_STORE_ALERT,
  Mailbox,
  type MailboxOptions,
  type MailboxPorts,
  type MailReceiverResult,
} from "./mailbox.js";
import { ChatMailReceivers, PROJECT_NOT_OPEN } from "./mailbox-chat-receiver.js";
import { relayMailReceiver, type SystemTurns } from "./mailbox-relay-receiver.js";
import {
  type MailPost,
  type MailRecord,
  MailRefusedError,
  openMailboxStore,
} from "./mailbox-store.js";
import { type WorkerMailDeps, workerMailReceiver } from "./mailbox-worker-receiver.js";

/** The Inbox as the mailbox reaches it; the gateway attaches it before the mailbox starts. */
export interface MailboxAlerts {
  publish(input: AlertInput): void;
  /** Removes the alert with this dedupe key. */
  clear(dedupeKey: string): void;
}

type Relay = Pick<
  ApplicationAgents,
  "summaries" | "snapshots" | "mailTarget" | "workerMail" | "attachMail"
> &
  Partial<Pick<ApplicationAgents, "mailSpent" | "schedules">>;

/** The project workers as their mailboxes reach them: their reply queues and the hooks slot. */
type ProjectWorkers = Pick<HostRuns, "workerMessages" | "workerMail">;

const NOT_STARTED = "The mailbox has not started";

/**
 * The conversation mailboxes of this backend: opens the store, builds the delivery scheduler and
 * tells it what stands behind each address. Senders post here; receiver adapters kick it at each
 * turn end and tell it when a conversation ends for good.
 */
export class HostMailbox {
  private service: Mailbox | undefined;
  private alerts: MailboxAlerts | undefined;
  /** Why the mailbox cannot be used, when its file could not be opened. */
  private failure: string | undefined;
  private workers: ProjectWorkers | undefined;
  private systemTurns: SystemTurns | undefined;
  private relayHooks: Parameters<Relay["attachMail"]>[0] | undefined;
  /** Project chats and Work Owners as receivers; the update scheduler of each project asks it. */
  readonly chats: ChatMailReceivers<ReturnType<Projects["all"]>[number]>;
  /**
   * Worker results this mailbox refused for now (not started, off or full), kept on disk next to
   * it so a restart does not lose them, and posted again when it starts.
   */
  readonly held: HeldMail;

  constructor(
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly projects: Pick<Projects, "all" | "run">,
    private readonly relay: Relay,
    private readonly options: MailboxOptions = {},
    /** Tells the host that what waits in some mailbox changed, so the snapshot is sent again. */
    private readonly changed: () => void = () => {},
  ) {
    this.held = new HeldMail(join(dirname(code60Paths(env).mailbox), "held-mail.json"));
    void this.held.load();
    this.chats = new ChatMailReceivers({
      projects: () => this.projects.all(),
      run: (project, operation) => this.projects.run(project, operation),
      list: (address, states) => this.list(address, states),
      post: (post) => this.post(post),
      settle: (target) => this.settle(target),
      kick: (address) => this.kick(address),
      closed: (address) => this.closed(address),
      label: (sender) => this.label(sender),
      ...(options.now ? { now: options.now } : {}),
    });
    // A paused or ended schedule's waiting run is withdrawn from here, chat open or not (#1113).
    if (relay.schedules)
      relay.schedules.mail = {
        waiting: (from, keyPrefix) => this.waitingKeyed(from, keyPrefix),
        settle: (id) => this.settle(id),
      };
  }

  attachAlerts(alerts: MailboxAlerts): void {
    this.alerts = alerts;
  }

  /**
   * Connects Relay, the Custom Assistants and the workers to their mailboxes: each tells the
   * mailbox when a turn of its ends, so waiting mail goes at that free turn, and when it ends for
   * good, so its mail is passed on. `systemTurns` says when Code60 may start no turn of its own in
   * Relay or an assistant; without it mail turns are not limited.
   */
  attachReceivers(workers: ProjectWorkers, systemTurns?: SystemTurns): void {
    this.workers = workers;
    this.systemTurns = systemTurns;
    const worker = {
      turnEnded: (runId: string) => this.kickText(`worker:${runId}`),
      finished: (runId: string) => this.closedText(`worker:${runId}`),
    };
    workers.workerMail = worker;
    this.relayHooks = {
      turnEnded: (address) => this.kick(address),
      closed: (address) => this.closedText(address),
      worker,
      held: this.held,
      // Relay's and the assistants' automatic mail (worker results, schedule runs, briefs,
      // messages and feedback) is posted here and lasts a restart.
      mailbox: {
        post: (post) => this.post(post),
        list: (address, states) => this.list(address, states),
        settle: (target) => this.settle(target),
      },
    };
    this.relay.attachMail(this.relayHooks);
  }

  /**
   * Opens the store and looks at every mailbox with waiting mail; mail a turn was carrying when
   * Code60 stopped waits again as a repeat. A store that cannot be used raises one Inbox alert and
   * every post then throws the reason.
   */
  start(): void {
    if (this.service || this.failure) return;
    const path = code60Paths(this.env).mailbox;
    try {
      privateDirectorySync(dirname(path));
      const store = openMailboxStore(path, {
        exists: (address) => this.exists(address),
        ...(this.options.now ? { now: this.options.now } : {}),
      });
      this.service = new Mailbox(store, this.ports(), this.options);
      this.service.start();
      // Worker results an earlier process could not post go first, then senders that waited for
      // the mailbox look again now that it takes mail.
      void this.held.load().then(() => this.postHeld());
      if (this.relayHooks) this.relay.attachMail(this.relayHooks);
      this.changed();
    } catch (cause) {
      this.failure = `The mailbox could not be opened: ${diagnosticMessage(cause)}`;
      this.alerts?.publish({
        dedupeKey: MAILBOX_STORE_ALERT,
        source: "mailbox",
        severity: "error",
        title: "Messages between conversations are off",
        detail: this.failure,
        target: { kind: "page", id: "inbox" },
      });
    }
  }

  /** Accepts a message for a conversation, or throws the reason it was refused. */
  post(post: MailPost): MailRecord {
    return this.require().post(post);
  }

  /** The sender's matter is closed: its message is settled wherever it stands. */
  settle(target: string | { from: string; key: string }): MailRecord[] {
    return this.require().settle(target);
  }

  list(address: MailAddress, states?: readonly MailState[]): MailRecord[] {
    return this.service?.list(address, states) ?? [];
  }

  /** A receiver's turn ended, or it became reachable: its waiting mail is looked at again. */
  kick(address: MailAddress): void {
    this.service?.kick(address);
  }

  /** The waiting messages one sender posted whose key starts with `keyPrefix`; throws while off. */
  waitingKeyed(from: MailSender, keyPrefix: string): MailRecord[] {
    return this.require().waitingKeyed(from, keyPrefix);
  }

  private kickText(address: string): void {
    if (isMailAddress(address)) this.kick(address);
  }

  /** The mailbox records a failure to pass mail on; the rows stay waiting for the next look. */
  private closedText(address: string): void {
    if (isMailAddress(address)) void this.closed(address).catch(() => {});
  }

  /** A conversation was deleted or ended for good: its waiting mail is passed on at once. */
  closed(address: MailAddress): Promise<void> {
    this.postHeld(address);
    this.dropHeld(address, "its conversation ended for good");
    return this.service?.closed(address) ?? Promise.resolve();
  }

  /**
   * The receiver never comes back, so held results the running mailbox would not take now never
   * go: they are dropped with a warning that counts them, rather than kept and retried forever.
   * Before the mailbox started they stay, and its start posts them, to be passed on.
   */
  private dropHeld(address: MailAddress, why: string): void {
    if (!this.service || !isOwnerAddress(address)) return;
    const dropped = this.held.drop(address);
    if (dropped)
      process.emitWarning(
        `${dropped} held worker result${dropped === 1 ? "" : "s"} for ${address} could not be posted and ${dropped === 1 ? "was" : "were"} dropped: ${why}`,
        { code: "CODE60_MAILBOX" },
      );
  }

  /**
   * Posts the held worker results of one receiver, or of all, oldest first, each receiver's
   * stopping at the first refusal.
   */
  private postHeld(only?: MailAddress): void {
    const service = this.service;
    if (!service) return;
    for (const to of this.held.receivers()) {
      if (only !== undefined && to !== only) continue;
      this.held.flush(to, ({ route, key, text }) => {
        try {
          if (route === "worker.stall") postAutomatic("worker.stall", to, { text, key }, service);
          else postAutomatic("worker.updates", to, { text, key }, service);
          return true;
        } catch {
          return false;
        }
      });
    }
  }

  /** A conversation was deleted: its waiting mail is passed on, then its mailbox goes. */
  forget(address: MailAddress): Promise<number> {
    this.postHeld(address);
    this.dropHeld(address, "its conversation was deleted");
    return this.service?.forget(address) ?? Promise.resolve(0);
  }

  /** Code60 began to shut down: mail of a turn it cuts short is sent again after the start. */
  shuttingDown(): void {
    this.service?.shuttingDown();
  }

  close(): void {
    this.service?.close();
    this.service = undefined;
    this.failure ??= "The mailbox is closed";
  }

  private require(): Mailbox {
    if (this.failure) throw new MailRefusedError("invalid", this.failure);
    if (!this.service) throw new MailRefusedError("invalid", NOT_STARTED);
    return this.service;
  }

  private ports(): MailboxPorts {
    return {
      receiver: (address) => this.receiver(address),
      spent: async (message) =>
        this.relay.mailSpent?.(message) || withdrawnWhenSpent(message) ? "handled" : "default",
      next: (address) => this.next(address),
      // Every conversation but a worker ranks its own mail, so mail behind a head in backoff goes.
      picks: (address) => !address.startsWith("worker:"),
      alert: (input) => this.alerts?.publish(input),
      clearAlert: (key) => this.alerts?.clear(key),
      changed: () => this.changed(),
      label: (address) => this.label(address),
      target: (address) => this.target(address),
    };
  }

  /**
   * What stands behind an address: a project chat or Work Owner, Relay or a Custom Assistant, or
   * a worker of any of them. Until `attachReceivers` ran, mail for Relay, assistants and workers
   * is kept and held like mail for a busy receiver, with no try counted.
   */
  private async receiver(address: MailAddress): Promise<MailReceiverResult> {
    const parsed = parseMailAddress(address);
    if (parsed.kind === "chat") return this.chats.receiver(address, parsed);
    // A spec's chat of an earlier Code60: nothing takes its mail any more.
    if (parsed.kind === "spec") return "gone";
    if (!this.workers) return "unwired";
    if (parsed.kind === "worker")
      return workerMailReceiver(
        { worker: (runId) => this.workerTarget(runId), sender: mailSender() },
        address,
      );
    return relayMailReceiver(
      {
        target: (to) => this.relay.mailTarget(to),
        sender: mailSender(),
        systemTurns: this.systemTurns,
        waiting: (to) => this.list(to, ["waiting"]),
      },
      address,
    );
  }

  /**
   * The reply queues that hold a worker: Relay's or an assistant's, or those of the open project
   * whose chat dispatched it, used in that project's scope. A worker no open owner knows is tried
   * again: its project may not be loaded yet, and a worker that finished closes its own mailbox.
   */
  private workerTarget(runId: string): ReturnType<WorkerMailDeps["worker"]> {
    const agent = this.relay.workerMail(runId);
    if (agent) return agent;
    const workers = this.workers;
    const owner = this.projects
      .all()
      .find((project) => !project.closed && project.state.conversations.worker(runId));
    if (!workers || !owner) return { unreachable: PROJECT_NOT_OPEN };
    const messages = workers.workerMessages;
    return {
      mailState: (id) => this.projects.run(owner, () => messages.mailState(id)),
      deliverMail: (id, text, sender) =>
        this.projects.run(owner, () => messages.deliverMail(id, text, sender)),
    };
  }

  private sessions() {
    return this.projects
      .all()
      .flatMap((owner) =>
        owner.closed
          ? []
          : owner.state.conversations.sessions.map((session) => ({ owner, session })),
      );
  }

  private chat(runId: string) {
    return this.sessions().find(({ session }) => session.run?.id === runId)?.session;
  }

  /** The conversation that dispatched a worker, when it is still open here. */
  private dispatcher(runId: string): MailAddress | undefined {
    for (const { owner, session } of this.sessions()) {
      const worker = owner.state.conversations.worker(runId);
      if (worker?.generation !== session.chatGeneration) continue;
      if (session.run?.id) return `chat:${session.run.id}`;
    }
    const agent = this.relay.snapshots(true).find((chat) => chat.workers?.includes(runId));
    if (!agent) return undefined;
    return agent.customAgentId ? `assistant:${agent.customAgentId}` : "relay";
  }

  private assistant(id: string) {
    return this.relay.summaries().find((agent) => agent.id === id && !agent.archived);
  }

  /** Whether a conversation stands behind an address, so it has a mailbox. */
  private exists(address: MailAddress): boolean {
    const parsed = parseMailAddress(address);
    switch (parsed.kind) {
      case "relay":
        return true;
      case "assistant":
        return this.assistant(parsed.id) !== undefined;
      case "chat":
        return this.chat(parsed.runId) !== undefined;
      case "worker":
        return this.dispatcher(parsed.runId) !== undefined;
      case "spec":
      case "workflow":
      case "code60":
        return false;
    }
  }

  /** Where undelivered mail goes: a worker's to its dispatcher, any other to the person (null). */
  private next(address: MailAddress): MailAddress | null {
    const parsed = parseMailAddress(address);
    return parsed.kind === "worker" ? (this.dispatcher(parsed.runId) ?? null) : null;
  }

  private label(address: MailSender): string {
    const parsed = parseMailAddress(address);
    switch (parsed.kind) {
      case "relay":
        return "Relay";
      case "assistant":
        return this.assistant(parsed.id)?.name ?? "Custom Assistant";
      case "chat":
        return this.chat(parsed.runId)?.title?.trim() || "Project chat";
      case "spec":
        return "Work Owner";
      case "worker":
        return "Worker";
      case "workflow":
        return "Workflow";
      case "code60":
        return "Code60";
    }
  }

  private target(address: MailAddress): AlertTarget | undefined {
    const parsed = parseMailAddress(address);
    switch (parsed.kind) {
      case "relay":
        return { kind: "relay" };
      case "assistant":
        return this.assistant(parsed.id) ? { kind: "custom-agent", id: parsed.id } : undefined;
      case "chat":
        return this.chat(parsed.runId) ? { kind: "conversation", id: parsed.runId } : undefined;
      default:
        return undefined;
    }
  }

  /**
   * How many messages each conversation's mailbox holds that are waiting or in a turn, for the
   * snapshot. A mailbox that cannot be read counts as empty: the snapshot must still be built.
   */
  waiting(): ReadonlyMap<string, number> {
    try {
      return this.service?.counts() ?? new Map();
    } catch {
      return new Map();
    }
  }

  /** What waits for one conversation, oldest first, as the person is shown it. */
  read(address: MailAddress): WaitingMail[] {
    return this.list(address, ["waiting", "in_turn"]).map((row) => ({
      id: row.id,
      sender: this.label(row.from),
      kind: row.kind,
      acceptedAt: row.acceptedAt,
      tries: row.tries,
      ...(row.nextTryAt ? { nextTryAt: row.nextTryAt } : {}),
      inTurn: row.state === "in_turn",
      text: [...row.text].slice(0, MAILBOX_PREVIEW_CHARACTERS).join(""),
    }));
  }
}
