import { randomUUID } from "node:crypto";
import {
  type CommsDelivery,
  renderSpecChatDecision,
  renderSpecChatFactoryNote,
  type SPEC_CHAT_DECISION_REPLIES,
  SPEC_CHAT_LIMITS,
  SPEC_CHAT_UNTRUSTED_NOTICE,
  type SpecChatDecisionResult,
  type SpecChatListResult,
  type SpecChatOpenRequest,
  type SpecChatSummary,
  type SpecChatToolArgs,
} from "../bridge/index.js";
import { ACTIVE_STATUSES, type Reachability, type WorkflowChatDecision } from "../core/index.js";
import {
  type AgentMessageOrigin,
  type ChatSession,
  type ConversationCoordinator,
  queueSpecItem,
  type SpecChatItem,
  type SpecChatItemKind,
  stillCurrent,
} from "./conversation-coordinator.js";

/**
 * What the Work Owners of one project need from the application host. Every call runs in that
 * project's scope.
 */
export interface SpecChatsPorts {
  conversations(): ConversationCoordinator;
  /** Starts the spec's Work Owner without making it the project's current chat. */
  create(specId: string): Promise<ChatSession>;
  /**
   * Takes up a saved chat that has no live session, with `text` as its next turn. A batch of mail
   * is sent to a live session as well, with `delivered` as the text the agent is sent; false then
   * means the chat did not take it.
   */
  resume(
    session: ChatSession,
    text: string,
    kind: SpecChatItemKind | "mailbox",
    agent?: AgentMessageOrigin,
    delivered?: string,
  ): Promise<unknown>;
  /** Saves the chat, such as after it was closed or reopened. */
  save(session: ChatSession): Promise<void>;
  changed(): void;
  /** Timers, so tests can drive the time a decision has. */
  setTimeout?(callback: () => void, ms: number): unknown;
  clearTimeout?(handle: unknown): void;
}

/** The statuses that tell a spec's Work Owner what became of its build, in the Factory's ids. */
const DONE = "done";
const ATTENTION = "factory-attention";

/** Text of a reply or state, cut to `limit` characters from its end. */
const tail = (text: string, limit: number): string =>
  text.length > limit ? `…${text.slice(text.length - limit + 1)}` : text;

/**
 * One chat per spec, its Work Owner, from its first written step to its merge (SEC-2.4.7).
 * The Work Owner is a project chat bound to its spec: the Factory sends it each
 * decision of the spec's build in place of a workflow coordinator, and tells it when the spec moves
 * on the line; Relay and other agents message it. Items wait for the chat's next free turn, decisions first; a
 * saved chat without a live session is taken up again for them.
 */
export class SpecChats {
  constructor(private readonly ports: SpecChatsPorts) {}

  /** The spec's Work Owner: its open one, else its closed one, else none. */
  find(specId: string): ChatSession | undefined {
    const chats = this.ports
      .conversations()
      .sessions.filter((session) => session.spec?.id === specId)
      .sort((a, b) => b.selectedAt - a.selectedAt);
    return chats.find((session) => !session.archived) ?? chats[0];
  }

  /** The spec's Work Owner, reopened when it was closed and started when the spec has none. */
  async open(specId: string): Promise<ChatSession> {
    const found = this.find(specId);
    if (!found) return this.ports.create(specId);
    if (found.archived) {
      found.archived = false;
      await this.ports.save(found);
      this.ports.changed();
    }
    return found;
  }

  /**
   * New chat for a spec that has a Work Owner shows the one it has, open again if it was closed;
   * with none, undefined, so a new one starts.
   */
  async reopen(specId: string): Promise<ChatSession | undefined> {
    const found = this.find(specId);
    if (!found) return undefined;
    if (found.archived) {
      found.archived = false;
      await this.ports.save(found);
    }
    this.ports.conversations().current = found;
    this.ports.changed();
    return found;
  }

  /**
   * Hands one decision of the spec's build to its Work Owner and waits for its answer. Resolves
   * undefined, so the point's default applies, when the chat cannot take it, does not answer in
   * the turn it arrived, or the time runs out, and at once when the workflow stops.
   */
  async decide(specId: string, decision: WorkflowChatDecision, workflowId: string) {
    if (decision.signal.aborted) return undefined;
    const session = await this.open(specId);
    if (session.specDecisions.size >= SPEC_CHAT_LIMITS.waiting) return undefined;
    const id = randomUUID();
    const setTimer = this.ports.setTimeout ?? ((callback, ms) => setTimeout(callback, ms));
    const clearTimer =
      this.ports.clearTimeout ??
      ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    const point = decision.point as keyof typeof SPEC_CHAT_DECISION_REPLIES;
    let timer: unknown;
    let onAbort = () => {};
    const answer = new Promise<unknown>((resolve) => {
      session.specDecisions.set(id, {
        id,
        workflowId,
        point,
        check: decision.check,
        settle: resolve,
      });
      timer = setTimer(() => resolve(undefined), decision.timeoutMs);
      onAbort = () => resolve(undefined);
      decision.signal.addEventListener("abort", onAbort, { once: true });
      if (decision.signal.aborted) resolve(undefined);
    });
    try {
      await this.push(session, {
        kind: "decision",
        decision: id,
        text: renderSpecChatDecision(point, id, decision.data),
      });
      return await answer;
    } catch {
      // A chat that could not be reached leaves the point's default.
      return undefined;
    } finally {
      clearTimer(timer);
      decision.signal.removeEventListener("abort", onAbort);
      session.specDecisions.delete(id);
      session.specInbox = session.specInbox.filter((item) => item.decision !== id);
      this.ports.changed();
    }
  }

  /** `code60_decide_workflow`: the chat's answer to one of its build's waiting decisions. */
  answer(
    session: ChatSession,
    args: SpecChatToolArgs<"code60_decide_workflow">,
  ): SpecChatDecisionResult {
    const pending = session.specDecisions.get(args.decision);
    if (!pending)
      throw new Error(
        "No decision of this chat's build waits with that id: it was decided, timed out or withdrawn. Use the id from the latest decision message.",
      );
    const problem = pending.check(args.reply);
    if (problem)
      throw new Error(`${problem}. Call again with a reply of the shape the message gives.`);
    session.specDecisions.delete(args.decision);
    pending.settle(args.reply);
    this.ports.changed();
    return {
      accepted: true,
      next: "The build goes on with your decision. Say in your reply what you decided and why.",
    };
  }

  /**
   * Between turns: a decision delivered in a turn that has ended unanswered falls back to its
   * default now, rather than when its time runs out.
   */
  idle(session: ChatSession): void {
    if (session.specDecisions.size === 0) return;
    const run = session.chat?.runs()[0];
    if (!run || run.status !== "idle" || run.stopping) return;
    for (const pending of [...session.specDecisions.values()])
      if (pending.turn !== undefined && run.turns >= pending.turn) {
        session.specDecisions.delete(pending.id);
        pending.settle(undefined);
      }
  }

  /**
   * The Factory moved the spec on its line. Its Work Owner hears of it; Done closes the Work Owner
   * as read-only history and Needs attention reopens a closed one. A spec without one gets none.
   * With `current`, the escalation router's offer of a Needs attention stop: unreachable when no
   * Work Owner exists or a hold keeps it from a turn (REQ-4.4), and reachable only once the note
   * is sent, while `current` is asked again just before (REQ-4.5).
   */
  async moved(
    specId: string,
    status: string,
    stage: string,
    note: string,
    current?: () => boolean,
  ): Promise<Reachability> {
    const session = this.find(specId);
    if (!session) return "unreachable";
    if (status === DONE) {
      if (session.archived) return "reachable";
      session.archived = true;
      await this.ports.save(session);
      this.ports.changed();
      return "reachable";
    }
    if (session.archived && status !== ATTENTION) return "reachable";
    if (current && held(session)) return "unreachable";
    if (session.archived) {
      session.archived = false;
      await this.ports.save(session);
    }
    const item = {
      kind: "factory-note" as const,
      text: renderSpecChatFactoryNote(stage, note.trim()),
    };
    if (!current) {
      await this.push(session, item);
      return "reachable";
    }
    return this.offer(session, { ...item, current });
  }

  /**
   * Whether the chat that holds a workflow's question can take it now: a spec's build goes to its
   * spec's Work Owner, started or reopened as need be; a workflow a project chat started goes to
   * that chat. False when that chat no longer exists or a hold keeps it from a turn (REQ-4.4).
   * The question itself goes through the chat's mailbox.
   */
  async takesQuestion(owner: { specId: string } | { chatId: string }): Promise<boolean> {
    const session =
      "specId" in owner
        ? await this.open(owner.specId)
        : this.ports.conversations().sessions.find((entry) => entry.run?.id === owner.chatId);
    return session !== undefined && !held(session);
  }

  /** Queues an item and resolves once it is sent (reachable) or dropped as not current (busy). */
  private offer(session: ChatSession, item: SpecChatItem): Promise<Reachability> {
    return new Promise((resolve, reject) => {
      this.push(session, {
        ...item,
        sent: (dispatched) => resolve(dispatched ? "reachable" : "busy"),
      }).catch(reject);
    });
  }

  /**
   * A Factory line gate's request to write the spec's next step (spec.gate-request, already
   * rendered), for the spec's Work Owner, started or reopened as play does. It waits for the next
   * free turn, after decisions and build questions, and `current` is asked again just before that
   * turn; a request no longer current is dropped without one. False, so the gate asks no one and
   * tries again later, when `current` is already false; true once the request is queued or sent.
   */
  async gateRequest(specId: string, text: string, current: () => boolean): Promise<boolean> {
    if (!stillCurrent({ kind: "gate-request", text, current })) return false;
    const session = await this.open(specId);
    return this.push(session, { kind: "gate-request", text, current });
  }

  /**
   * Queues a message or a reply another agent sent for the Work Owner's next free turn, behind
   * the decisions its build waits on. `delivered` is called once a turn has taken it. Resolves
   * now when it started the Work Owner's next turn at once, and queued when it waits for one.
   */
  async agentMessage(
    session: ChatSession,
    message: { text: string; agent: AgentMessageOrigin; delivered?: () => void },
  ): Promise<CommsDelivery> {
    const run = session.chat?.runs()[0];
    const now =
      session.specInbox.length === 0 && !!run && run.status === "idle" && !session.restored;
    await this.push(session, { kind: "agent-message", ...message });
    return now ? "now" : "queued";
  }

  /**
   * Sends a chat one batch of its mail as an automatic turn: `label` and the batch are what the
   * transcript shows, the batch alone is what the agent is sent. A saved chat with no live session
   * is taken up again for it, as for any other item. False when the chat did not take the turn.
   */
  async mail(session: ChatSession, label: string, batch: string): Promise<boolean> {
    const saved = !session.chat || session.restored;
    const taken = await this.ports.resume(
      session,
      `${label}\n\n${batch}`,
      "mailbox",
      undefined,
      batch,
    );
    if (taken === false) return false;
    if (saved) session.updatesPaused = false;
    this.ports.changed();
    return true;
  }

  /**
   * `code60_list_spec_chats`: the project's Work Owners, newest first. `open` gives the requests
   * and questions sent to a spec's Work Owner that still wait for its reply.
   */
  list(open?: (specId: string) => SpecChatOpenRequest[]): SpecChatListResult {
    const chats = this.ports
      .conversations()
      .sessions.filter((session) => session.spec?.id && session.run)
      .sort((a, b) => b.selectedAt - a.selectedAt);
    const shown = chats.slice(0, SPEC_CHAT_LIMITS.chats);
    return {
      untrusted: true,
      notice: SPEC_CHAT_UNTRUSTED_NOTICE,
      chats: shown.map((session) => summary(session, open)),
      more: chats.length - shown.length,
      next: "Message a Work Owner with code60_send to spec:<specId>; its reply comes back to you as a turn of its own. Read the spec's build with code60_factory_status.",
    };
  }

  /**
   * Queues an item in its place (decisions, questions, gate requests, then the rest) and has it
   * delivered at the next free turn. Nothing here cancels, steers or interrupts a running turn.
   * False when the item was dropped instead: a gate request no longer current.
   */
  private async push(session: ChatSession, item: SpecChatItem): Promise<boolean> {
    if (!session.chat || session.restored) {
      // An item no longer needed is not worth waking a saved chat for. A saved chat with no live
      // session is taken up again with this item as its turn.
      if (!stillCurrent(item)) {
        item.sent?.(false);
        return false;
      }
      await this.ports.resume(session, item.text, item.kind, item.agent);
      item.sent?.(true);
      item.delivered?.();
      const decision = item.decision ? session.specDecisions.get(item.decision) : undefined;
      if (decision) decision.turn = session.chat?.runs()[0]?.turns ?? 1;
      session.updatesPaused = false;
      this.ports.changed();
      return true;
    }
    queueSpecItem(session.specInbox, item);
    this.ports.conversations().scheduleUpdates();
    this.ports.changed();
    return true;
  }
}

/**
 * Whether a hold keeps a live chat from taking a turn (REQ-4.4): a person's Stop or a refused
 * send pauses its automatic messages, and a chat whose run ended cannot take one. A saved chat
 * with no live session is not held: it is taken up again with the item as its turn.
 */
function held(session: ChatSession): boolean {
  if (session.revoked) return true;
  if (!session.chat || session.restored) return false;
  const run = session.chat.runs()[0];
  return session.updatesPaused || !run || !ACTIVE_STATUSES.has(run.status);
}

/** One Work Owner as `code60_list_spec_chats` shows it. */
function summary(
  session: ChatSession,
  open?: (specId: string) => SpecChatOpenRequest[],
): SpecChatSummary {
  const run = session.run;
  const working = !!run && ACTIVE_STATUSES.has(run.status) && run.status !== "idle";
  const reply = lastReply(session);
  const state = session.workingState?.snapshot();
  const waiting = session.spec?.id ? (open?.(session.spec.id) ?? []) : [];
  return {
    specId: session.spec?.id ?? "",
    ...(session.title ? { title: session.title } : {}),
    chatId: run?.id ?? "",
    status: working ? "working" : session.specDecisions.size > 0 ? "waiting" : "idle",
    ...(session.archived ? { closed: true as const } : {}),
    ...(reply ? { lastReply: tail(reply, SPEC_CHAT_LIMITS.reply) } : {}),
    ...(state ? { state: tail(state, SPEC_CHAT_LIMITS.state) } : {}),
    ...(waiting.length ? { open: waiting } : {}),
  };
}

/** The chat's reply since its last prompt, as loaded. */
function lastReply(session: ChatSession): string {
  const events = session.chatEvents;
  let text = "";
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]?.event as { type?: string; text?: string } | undefined;
    if (event?.type === "prompt") break;
    if (event?.type === "message" && typeof event.text === "string") text = event.text + text;
  }
  return text.trim();
}
