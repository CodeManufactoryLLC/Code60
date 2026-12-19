import { dirname } from "node:path";
import {
  type AlertTarget,
  MAILBOX_PREVIEW_CHARACTERS,
  type MailAddress,
  type MailSender,
  type MailState,
  parseMailAddress,
  type WaitingMail,
} from "../bridge/index.js";
import { code60Paths, diagnosticMessage, privateDirectorySync } from "../platform/index.js";
import type { AlertInput } from "./alerts.js";
import type { ApplicationAgents } from "./application-agents.js";
import type { Projects } from "./host-project-state.js";
import {
  MAILBOX_STORE_ALERT,
  Mailbox,
  type MailboxOptions,
  type MailboxPorts,
  type MailReceiverResult,
} from "./mailbox.js";
import { ChatMailReceivers } from "./mailbox-chat-receiver.js";
import {
  type MailPost,
  type MailRecord,
  MailRefusedError,
  openMailboxStore,
} from "./mailbox-store.js";

/** The Inbox as the mailbox reaches it; the gateway attaches it before the mailbox starts. */
export interface MailboxAlerts {
  publish(input: AlertInput): void;
  /** Removes the alert with this dedupe key. */
  clear(dedupeKey: string): void;
}

type Relay = Pick<ApplicationAgents, "summaries" | "snapshots">;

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
  /** Project chats and Work Owners as receivers; the update scheduler of each project asks it. */
  readonly chats: ChatMailReceivers<ReturnType<Projects["all"]>[number]>;

  constructor(
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly projects: Pick<Projects, "all" | "run">,
    private readonly relay: Relay,
    private readonly options: MailboxOptions = {},
    /** Tells the host that what waits in some mailbox changed, so the snapshot is sent again. */
    private readonly changed: () => void = () => {},
  ) {
    this.chats = new ChatMailReceivers({
      projects: () => this.projects.all(),
      run: (project, operation) => this.projects.run(project, operation),
      list: (address, states) => this.list(address, states),
      kick: (address) => this.kick(address),
      closed: (address) => this.closed(address),
      label: (sender) => this.label(sender),
      ...(options.now ? { now: options.now } : {}),
    });
  }

  attachAlerts(alerts: MailboxAlerts): void {
    this.alerts = alerts;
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

  /** A conversation was deleted or ended for good: its waiting mail is passed on at once. */
  closed(address: MailAddress): Promise<void> {
    return this.service?.closed(address) ?? Promise.resolve();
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
      // Nothing owns escalation items yet; Agent Comms Part 2's router answers here.
      spent: async () => "default",
      next: (address) => this.next(address),
      alert: (input) => this.alerts?.publish(input),
      clearAlert: (key) => this.alerts?.clear(key),
      changed: () => this.changed(),
      label: (address) => this.label(address),
      target: (address) => this.target(address),
    };
  }

  /**
   * What stands behind an address. Project chats and Work Owners are served; for Relay, Custom
   * Assistants and workers no adapter is wired yet, so their mail is kept and held like mail for
   * a busy receiver, with no try counted.
   */
  private async receiver(address: MailAddress): Promise<MailReceiverResult> {
    const parsed = parseMailAddress(address);
    if (parsed.kind === "chat" || parsed.kind === "spec")
      return this.chats.receiver(address, parsed);
    return "unwired";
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

  private specChat(specId: string) {
    return this.sessions().find(({ session }) => session.spec?.id === specId)?.session;
  }

  /** The conversation that dispatched a worker, when it is still open here. */
  private dispatcher(runId: string): MailAddress | undefined {
    for (const { owner, session } of this.sessions()) {
      const worker = owner.state.conversations.worker(runId);
      if (worker?.generation !== session.chatGeneration) continue;
      if (session.spec?.id) return `spec:${session.spec.id}`;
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
      case "spec":
        return this.specChat(parsed.specId) !== undefined;
      case "worker":
        return this.dispatcher(parsed.runId) !== undefined;
      case "workflow":
      case "code60":
        return false;
    }
  }

  /**
   * The next owner in line, null for the person. A local stand-in for the chain of Agent Comms
   * Part 2: replace it with Part 2's `nextStep` and the worker's `ExecutionOwner.address` once
   * Part 2 lands.
   */
  private next(address: MailAddress): MailAddress | null {
    const parsed = parseMailAddress(address);
    if (parsed.kind === "spec") return "relay";
    if (parsed.kind === "worker") return this.dispatcher(parsed.runId) ?? null;
    return null;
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
        return this.specChat(parsed.specId)?.title?.trim() || "Work Owner";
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
      case "spec": {
        const runId = this.specChat(parsed.specId)?.run?.id;
        return runId ? { kind: "conversation", id: runId } : undefined;
      }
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
