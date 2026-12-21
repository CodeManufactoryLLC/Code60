import { randomUUID } from "node:crypto";
import {
  type CommsDelivery,
  MAILBOX_LIMITS,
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
import type { ChatMail, ChatSession, ConversationCoordinator } from "./conversation-coordinator.js";
import {
  postAutomatic,
  type SpecGateCheck,
  specDecisionKey,
  specDecisionOf,
  specGateKey,
  specItemKey,
  workOwnerItem,
} from "./mail/post.js";

/**
 * What the Work Owners of one project need from the application host. Every call runs in that
 * project's scope.
 */
export interface SpecChatsPorts {
  conversations(): ConversationCoordinator;
  /** Starts the spec's Work Owner without making it the project's current chat. */
  create(specId: string): Promise<ChatSession>;
  /**
   * Sends a Work Owner one batch of its mail as an automatic turn, taking up a saved chat that has
   * no live session for it: `text` is what the transcript shows, `delivered` what the agent is
   * sent. False when the chat did not take the turn.
   */
  resume(session: ChatSession, text: string, delivered: string): Promise<unknown>;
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
 * on the line; Relay messages it. Each item is posted to the spec's mailbox, `spec:<specId>`,
 * after the Work Owner is started or reopened (KB-ARCH-009). The mailbox sends what waits at the
 * chat's next free turn, in the order it accepted it; a saved chat without a live session is
 * taken up again for it.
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
    if (decision.signal.aborted || (decision.timeoutMs === 0 && held(session))) return undefined;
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
      if (decision.timeoutMs > 0) timer = setTimer(() => resolve(undefined), decision.timeoutMs);
      onAbort = () => resolve(undefined);
      decision.signal.addEventListener("abort", onAbort, { once: true });
      if (decision.signal.aborted) resolve(undefined);
    });
    const key = specDecisionKey(id);
    try {
      this.post((mail) =>
        postAutomatic(
          "spec.decision",
          `spec:${specId}`,
          { text: decisionMessage(point, id, decision.data), key },
          mail,
        ),
      );
      return await answer;
    } catch {
      // A chat that could not be reached leaves the point's default.
      return undefined;
    } finally {
      if (timer !== undefined) clearTimer(timer);
      decision.signal.removeEventListener("abort", onAbort);
      session.specDecisions.delete(id);
      this.withdraw(key);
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
      next:
        args.reply.kind === "escalate" && args.reply.question
          ? "Ask the person your question in this chat with your recommendation. After they reply, pass their answer to the waiting build with code60_answer_workflow."
          : "The build goes on with your decision. Say in your reply what you decided and why.",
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
   * The Factory moved the spec on its line. Its Work Owner hears of it; Done ends the delivery and Needs attention reopens a closed one. A spec without one gets none.
   * With `current`, the escalation router's offer of a Needs attention stop: unreachable when no
   * Work Owner exists or a hold keeps it from a turn (REQ-4.4), busy when `current` says it is no
   * longer wanted, and reachable once the note is in the Work Owner's mailbox.
   */
  async moved(
    specId: string,
    status: string,
    stage: string,
    note: string,
    current?: () => boolean,
    attentionId?: string,
  ): Promise<Reachability> {
    const session = this.find(specId);
    if (!session) return "unreachable";
    if (status === DONE) {
      // Retire delivery-specific requests without closing the capability conversation.
      this.withdrawItems(specId);
      return "reachable";
    }
    if (session.archived && status !== ATTENTION) return "reachable";
    if (current && held(session)) return "unreachable";
    if (session.archived) {
      session.archived = false;
      await this.ports.save(session);
    }
    if (current && !wanted(current)) return "busy";
    const text = renderSpecChatFactoryNote(stage, note.trim());
    const key = specItemKey("note", attentionId ?? randomUUID());
    this.post((mail) => {
      const row = postAutomatic("spec.factory-note", `spec:${specId}`, { text, key }, mail);
      // A Needs attention stop is asked again just before its turn, while this process runs.
      if (current) this.ports.conversations().recheck(row.id, current);
    });
    return "reachable";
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

  /**
   * A Factory line gate's request to write the spec's next step (spec.gate-request, already
   * rendered), for the spec's Work Owner, started or reopened as play does. It is saved in the
   * spec's mailbox with its re-check as data, `check`, which is asked again just before the
   * mail is taken into a turn; a request no longer wanted is withdrawn without one. False, so the
   * gate asks no one and tries again later, when it is already not wanted; true once it is posted.
   */
  async gateRequest(specId: string, text: string, check: SpecGateCheck): Promise<boolean> {
    if (check.specId !== specId) throw new Error("A gate request names another spec");
    if (!this.ports.conversations().gateCurrent(check)) return false;
    await this.open(specId);
    this.post((mail) =>
      postAutomatic("spec.gate-request", `spec:${specId}`, { text, key: specGateKey(check) }, mail),
    );
    return true;
  }

  /**
   * Posts a message or a reply another agent sent to the Work Owner's mailbox (`agent.message`,
   * `agent.reply`), which delivers it at its next free turn behind the decisions its build waits
   * on. `send` posts it, with the route and sender key `AgentMessages` gives it. Resolves now
   * when nothing else waits and the Work Owner is free, so the message is its next turn, and
   * queued when it waits for one. Throws why the mailbox refused it.
   */
  async agentMessage(
    session: ChatSession,
    send: (mail: ChatMail) => unknown,
  ): Promise<CommsDelivery> {
    const run = session.chat?.runs()[0];
    const now =
      this.ports.conversations().chatMail().open(session).length === 0 &&
      !!run &&
      run.status === "idle" &&
      !session.restored;
    this.post(send);
    return now ? "now" : "queued";
  }

  /**
   * Sends a chat one batch of its mail as an automatic turn: `label` and the batch are what the
   * transcript shows, the batch alone is what the agent is sent. A saved chat with no live session
   * is taken up again for it. A build decision the batch carries remembers the turn, so a turn
   * that ends without answering it lets its default apply at once. False when the chat did not
   * take the turn.
   */
  async mail(session: ChatSession, label: string, batch: string): Promise<boolean> {
    const saved = !session.chat || session.restored;
    const before = session.chat?.runs()[0]?.turns ?? 0;
    const taken = await this.ports.resume(session, `${label}\n\n${batch}`, batch);
    if (taken === false) return false;
    if (saved) session.updatesPaused = false;
    const turn = saved ? (session.chat?.runs()[0]?.turns ?? 1) : before + 1;
    for (const id of this.decisionsInTurn(session)) {
      const pending = session.specDecisions.get(id);
      if (pending) pending.turn = turn;
    }
    this.ports.changed();
    return true;
  }

  /** The build decisions in the batch of mail the chat's turn carries. */
  private decisionsInTurn(session: ChatSession): string[] {
    try {
      return this.ports
        .conversations()
        .chatMail()
        .open(session)
        .flatMap((row) => {
          const id = row.state === "in_turn" ? specDecisionOf(row) : undefined;
          return id ? [id] : [];
        });
    } catch {
      return [];
    }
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
   * Posts one Work Owner item to the spec's mailbox (KB-ARCH-009), which delivers it at the
   * chat's next free turn. Nothing here cancels, steers or interrupts a running turn. Throws why
   * the mailbox refused it.
   */
  private post(send: (mail: ChatMail) => unknown): void {
    const conversations = this.ports.conversations();
    send(conversations.chatMail());
    conversations.scheduleUpdates();
    this.ports.changed();
  }

  /** Withdraws every Work Owner item still waiting at the spec's mailbox. */
  private withdrawItems(specId: string): void {
    try {
      const mail = this.ports.conversations().chatMail();
      for (const row of mail.list(`spec:${specId}`, ["waiting"]))
        if (workOwnerItem(row)) mail.settle(row.id);
    } catch {
      // A mailbox that is off holds nothing to withdraw.
    }
  }

  /** Withdraws a Work Owner item's mail wherever it stands, by its sender key. */
  private withdraw(key: string): void {
    try {
      this.ports.conversations().chatMail().settle({ from: "code60", key });
    } catch {
      // A mailbox that is off holds nothing to withdraw.
    }
  }
}

/** Whether an offer is still wanted; a check that throws says no. */
function wanted(current: () => boolean): boolean {
  try {
    return current() === true;
  } catch {
    return false;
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

/** Keep the question and its routing intact even when a task exceeds the mailbox limit. */
function decisionMessage(point: keyof typeof SPEC_CHAT_DECISION_REPLIES, id: string, data: string) {
  const full = renderSpecChatDecision(point, id, data);
  if (full.length <= MAILBOX_LIMITS.text) return full;
  if (point === "verification") {
    // Never ask the owner to waive a finding it cannot see. Drop optional context first.
    const report = JSON.parse(data);
    delete report.previousFeedback;
    delete report.candidate.summary;
    const compact = renderSpecChatDecision(
      point,
      id,
      JSON.stringify({ ...report, contextTruncated: true }),
    );
    if (compact.length > MAILBOX_LIMITS.text)
      throw new Error("Verification report exceeds mailbox capacity.");
    return compact;
  }
  if (point !== "question") return full;
  const { task, ...question } = JSON.parse(data);
  let preview = task.instructions;
  for (;;) {
    const text = renderSpecChatDecision(
      point,
      id,
      JSON.stringify({
        ...question,
        contextTruncated: true,
        task: { name: task.name, instructions: preview },
      }),
    );
    if (text.length <= MAILBOX_LIMITS.text || !preview) return text;
    preview = preview.slice(0, Math.floor(preview.length / 2));
  }
}
