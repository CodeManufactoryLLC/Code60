import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AgentSession } from "../agents/index.js";
import { renderWorkflowPeer, type WorkflowEvent } from "../contracts/index.js";
import { closeSession, collectOutput, promptTurn } from "./kernel/index.js";

const request = z.union([
  z.strictObject({
    to: z.string().trim().min(1).max(80),
    message: z.string().trim().min(1).max(16000),
  }),
  z.strictObject({ read: z.string().uuid(), wait: z.boolean().optional() }),
  z.strictObject({ list: z.literal(true) }),
]);

interface Ports {
  history(): Promise<WorkflowEvent[]>;
  inScope(event: WorkflowEvent): boolean;
  record(kind: string, data: object): Promise<boolean>;
  owner(message: string, signal: AbortSignal): Promise<string | undefined>;
  open(signal: AbortSignal, restoreId?: string): Promise<AgentSession>;
  charge(): { signal: AbortSignal; finish(): void };
}

// Cease waiting even when a remote turn has not acknowledged cancellation yet.
function waitForReply<T>(work: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** Scoped to the requesting session. No shared transcript between the implementer and verifier.
 * Messages are ordinary run events. A restart can read them but never resends a pending request. */
export class BuildConversations {
  private readonly closed = new AbortController();
  private readonly peers = new Map<string, AgentSession>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly threads = new Map<string, Promise<void>>();

  constructor(
    private readonly sender: string,
    private readonly ports: Ports,
  ) {}

  /** Only addressed notes are shared. Private advisers and other agents' transcripts stay private. */
  async inbox() {
    return this.incoming(await this.ports.history());
  }

  incoming(events: readonly WorkflowEvent[], after = 0) {
    const role = this.sender.split(":")[0];
    return events
      .filter(
        (e) =>
          e.sequence > after &&
          this.ports.inScope(e) &&
          e.kind === "collaboration_sent" &&
          (e.detail.to === role || e.detail.to === "build"),
      )
      .slice(-50)
      .map(({ detail: { id, role: from, message } }) => ({ id, from, message, untrusted: true }));
  }

  private async history() {
    return (await this.ports.history()).filter(
      (e) =>
        this.ports.inScope(e) &&
        e.detail.sender === this.sender &&
        (e.kind === "collaboration_sent" || e.kind === "collaboration_reply"),
    );
  }

  async call(raw: unknown, signal: AbortSignal) {
    const input = request.parse(raw);
    const history = await this.history();
    signal.throwIfAborted();
    this.closed.signal.throwIfAborted();
    if ("list" in input)
      return [
        ...history
          .filter((e) => e.kind === "collaboration_sent")
          .slice(-50)
          .map(({ detail: { id, to } }) => ({ id, to, pending: this.pending.has(String(id)) })),
        ...(await this.inbox()),
      ];
    if ("read" in input) {
      const sent = history.find(
        (e) => e.kind === "collaboration_sent" && e.detail.id === input.read,
      );
      if (!sent) {
        const received = (await this.inbox()).find((note) => note.id === input.read);
        if (received) return { ...received, status: "received" };
        throw new Error("No such message in this conversation.");
      }
      if (
        sent.detail.to === "worker" ||
        sent.detail.to === "verifier" ||
        sent.detail.to === "build"
      )
        return { ...sent.detail, status: "posted", untrusted: true };
      const pending = this.pending.get(input.read);
      if (pending && !input.wait) return { id: input.read, status: "pending" };
      if (pending) await waitForReply(pending, signal);
      signal.throwIfAborted();
      const reply = (await this.history()).find(
        (e) => e.kind === "collaboration_reply" && e.detail.id === input.read,
      );
      return {
        id: input.read,
        to: sent.detail.to,
        message: sent.detail.message,
        status: reply?.detail.status ?? "interrupted",
        reply: reply?.detail.reply,
        untrusted: true,
      };
    }
    const { to, message } = input;
    const id = randomUUID();
    const saved = await this.ports.record("collaboration_sent", {
      id,
      to,
      message,
      sender: this.sender,
    });
    if (!saved) throw new Error("Could not save the message.");
    signal.throwIfAborted();
    this.closed.signal.throwIfAborted();
    // Worker and verifier turns alternate. Leave a note for the actual role without
    // launching a namesake adviser, waiting for an inactive role or forcing a turn.
    if (to === "worker" || to === "verifier" || to === "build") return { id, to, status: "posted" };
    // Preserve turn ordering within one native conversation, never across colleagues.
    const thread = (this.threads.get(to) ?? Promise.resolve())
      .then(async () => {
        const stop = this.closed.signal;
        if (stop.aborted) return;
        let reply: string | undefined;
        try {
          reply =
            to === "owner"
              ? await waitForReply(this.ports.owner(message, stop), stop)
              : await this.advise(to, message);
        } catch {
          // A colleague being unavailable does not fail the requesting worker's turn.
        }
        if (!stop.aborted)
          await this.ports.record("collaboration_reply", {
            id,
            to,
            sender: this.sender,
            status: reply ? "answered" : "unavailable",
            reply,
            peer: this.peers.get(to)?.sessionId,
          });
      })
      .catch(() => {})
      .finally(() => {
        this.pending.delete(id);
        if (this.threads.get(to) === thread) this.threads.delete(to);
      });
    this.pending.set(id, thread);
    this.threads.set(to, thread);
    return { id, to, status: "sent" };
  }

  private async advise(to: string, message: string) {
    const stop = this.closed.signal;
    let peer = this.peers.get(to);
    if (!peer) {
      const previous = (await this.history())
        .filter((e) => e.detail.to === to && typeof e.detail.peer === "string")
        .at(-1);
      stop.throwIfAborted();
      peer = await this.ports.open(stop, previous?.detail.peer as string | undefined);
      if (stop.aborted) {
        await closeSession(peer, 1500);
        return;
      }
      this.peers.set(to, peer);
    }
    const overflow = new AbortController();
    const charge = this.ports.charge();
    const signal = AbortSignal.any([stop, charge.signal, overflow.signal]);
    const output = collectOutput(peer, 16000, () => overflow.abort());
    try {
      const reason = await promptTurn(peer, renderWorkflowPeer(message), signal, {
        exitError: () => new Error("Adviser exited."),
      });
      if (reason === "end_turn") return output.text().trim();
    } catch {
      this.peers.delete(to);
      await closeSession(peer, 1500);
    } finally {
      output.dispose();
      charge.finish();
    }
    return;
  }

  async close() {
    this.closed.abort();
    await Promise.allSettled([...this.pending.values()]);
    await Promise.allSettled([...this.peers.values()].map((peer) => closeSession(peer, 1500)));
    this.peers.clear();
  }
}
