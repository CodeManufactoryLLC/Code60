import { describe, expect, it } from "vitest";
import { DEFAULT_PROMPT_TEMPLATES, MAILBOX_LIMITS, renderPrompt } from "../../bridge/index.js";
import { agentMessageSender, specChatSender, workerUpdatesSender } from "../../core/index.js";
import type { MailRecord } from "../mailbox-store.js";
import { chatMail, chatTurn, pickChatMail } from "./chat-mail.js";

const SPEC = "spec:0b6f7f5e-2c1a-4c1e-9b7a-3f1d2e4c5a6b" as const;
const CHAT = "chat:run-1" as const;

let seq = 0;
function row(key: string | undefined, from = "code60", text = key ?? "mail"): MailRecord {
  seq += 1;
  return {
    id: `m-${seq}`,
    seq,
    from,
    to: SPEC,
    kind: "notice",
    trust: "act",
    text,
    acceptedAt: "2026-12-19T00:00:00.000Z",
    state: "waiting",
    tries: 0,
    repeat: false,
    ...(key === undefined ? {} : { key }),
  } as MailRecord;
}

describe("chat mail routes", () => {
  it("reads each route from its sender key", () => {
    expect(chatMail(row("decision:1"))).toEqual({ route: "spec.decision" });
    expect(chatMail(row("gate:s:design:1"))).toEqual({ route: "spec.gate-request" });
    expect(chatMail(row("note:1"))).toEqual({ route: "spec.factory-note" });
    // An agent's message is that agent's mail, not one of Code60's routes.
    expect(chatMail(row("agent:message:m-1", "relay"))).toBeUndefined();
    expect(chatMail(row(`schedule:${"a".repeat(64)}`))).toEqual({ route: "schedule.run" });
    expect(chatMail(row("plan:p"))).toEqual({ route: "plan.accepted" });
    expect(chatMail(row("feedback:f"))).toEqual({ route: "review.feedback" });
    expect(chatMail(row("migrated:plan.accepted:p"))).toEqual({ route: "plan.accepted" });
    expect(chatMail(row("migrated:review.feedback:f"))).toEqual({ route: "review.feedback" });
    expect(chatMail(row("migrated:schedule.run:s"))).toBeUndefined();
    expect(chatMail(row("worker:w-1:2:idle"))).toEqual({ route: "worker.updates", runId: "w-1" });
    expect(chatMail(row("worker:w-1:2:stall-permission"))).toEqual({
      route: "worker.stall",
      runId: "w-1",
    });
    expect(chatMail(row("worker:w-1"))).toBeUndefined();
    expect(chatMail(row("question:q:spec:x", "workflow:w"))).toEqual({
      route: "spec.build-question",
    });
    expect(chatMail(row("other", "workflow:w"))).toBeUndefined();
    // Mail other conversations sent, escalation notices and keyless mail are no route's.
    expect(chatMail(row("decision:1", "relay"))).toBeUndefined();
    expect(chatMail(row("escalated:m-1"))).toBeUndefined();
    expect(chatMail(row(undefined))).toBeUndefined();
  });

  it("picks a Work Owner's items one a turn, by rank, whatever order they came in", () => {
    const note = row("note:1");
    const message = row("agent:message:m-1", "relay");
    const reply = row("agent:reply:m-2", "relay");
    const gate = row("gate:s:design:1");
    const question = row("question:q", "workflow:w");
    const decision = row("decision:1");
    const due = [note, message, reply, gate, question, decision];
    const order: string[] = [];
    const left = [...due];
    while (left.length) {
      const ids = pickChatMail(left, SPEC, () => undefined);
      expect(ids).toHaveLength(1);
      order.push(ids[0] as string);
      left.splice(
        left.findIndex((entry) => entry.id === ids[0]),
        1,
      );
    }
    // Agents' messages wait behind the Work Owner's own items, each alone, in arrival order.
    expect(order).toEqual([decision.id, question.id, gate.id, note.id, message.id, reply.id]);
    expect(pickChatMail([], SPEC, () => undefined)).toEqual([]);
  });

  it("joins worker results of one task, and other conversations' mail into one batch", () => {
    const tasks: Record<string, string> = { a: "task-1", b: "task-1", c: "task-2" };
    const a = row("worker:a:1:idle");
    const stall = row("worker:b:1:stall-permission");
    const c = row("worker:c:1:idle");
    const schedule = row(`schedule:${"b".repeat(64)}`);
    expect(pickChatMail([a, schedule, c, stall], CHAT, (runId) => tasks[runId])).toEqual([
      a.id,
      stall.id,
    ]);
    const relay = row("r-1", "relay");
    const assistant = row(undefined, "assistant:x");
    expect(pickChatMail([schedule, relay, c, assistant], CHAT, () => undefined)).toEqual([
      relay.id,
      assistant.id,
    ]);
    // An agent's message is never joined to that batch.
    const message = row("agent:message:m-1", "relay");
    expect(pickChatMail([relay, message, assistant], CHAT, () => undefined)).toEqual([
      relay.id,
      assistant.id,
    ]);
    // Once it is the oldest, it goes alone.
    const later = row("r-2", "relay");
    expect(pickChatMail([later, message], CHAT, () => undefined)).toEqual([message.id]);
    const many = Array.from({ length: MAILBOX_LIMITS.batch + 2 }, (_, index) =>
      row(`worker:r${index}:1:idle`),
    );
    expect(pickChatMail(many, CHAT, () => undefined)).toHaveLength(MAILBOX_LIMITS.batch);
  });

  it("renders a route's turn with its own text and sender, and leaves other batches alone", () => {
    const decision = row("decision:1", "code60", "--- Build decision ---");
    expect(chatTurn([decision], SPEC)).toEqual({
      text: "--- Build decision ---",
      sender: specChatSender("decision"),
    });
    const template = (id: string) =>
      id === "worker.updates.project" ? DEFAULT_PROMPT_TEMPLATES[id] : undefined;
    const results = [
      row("worker:a:1:idle", "code60", "- Worker a"),
      row("worker:b:1:stall-x", "code60", "- Worker b"),
    ];
    expect(chatTurn(results, CHAT, { template, taskId: "task-1" })).toEqual({
      text: renderPrompt(
        "worker.updates.project",
        DEFAULT_PROMPT_TEMPLATES["worker.updates.project"],
        {
          updates: "- Worker a\n- Worker b",
        },
      ),
      sender: workerUpdatesSender(
        "worker.updates.project",
        DEFAULT_PROMPT_TEMPLATES["worker.updates.project"],
        "task-1",
      ),
    });
    // Project review feedback is the person's own request, as before.
    const feedback = chatTurn([row("feedback:f", "code60", "Fix it")], CHAT);
    expect(feedback?.text).toBe("Fix it");
    expect(feedback?.sender).toBeUndefined();
    // An agent's message goes as its own turn, in its wrapper and from that agent.
    const message = row("agent:message:m-1", `spec:${SPEC.slice(5)}`, "--- Message from spec ---");
    expect(chatTurn([message], CHAT)).toEqual({
      text: "--- Message from spec ---",
      sender: agentMessageSender({ type: "spec", specId: SPEC.slice(5) }, "message"),
    });
    expect(chatTurn([{ ...message, repeat: true }], CHAT)).toBeUndefined();
    expect(chatTurn([message, row("x", "relay")], CHAT)).toBeUndefined();
    // A key that only looks like one, or from a sender that cannot message, is other mail.
    expect(chatTurn([row("agent:message:m-1", "assistant:x")], CHAT)).toBeUndefined();
    expect(chatTurn([row("agent:note:m-1", "relay")], CHAT)).toBeUndefined();
    // Mail of other conversations, a workflow's question, two alone routes or mixed groups go
    // as the mailbox's own batch.
    expect(chatTurn([row("x", "relay")], CHAT)).toBeUndefined();
    expect(chatTurn([row("question:q", "workflow:w")], SPEC)).toBeUndefined();
    expect(chatTurn([row("note:1"), row("note:2")], SPEC)).toBeUndefined();
    expect(chatTurn([row("worker:a:1:idle"), row("note:2")], SPEC)).toBeUndefined();
    expect(chatTurn([], SPEC)).toBeUndefined();
    // A possible repeat after a restart keeps the mailbox's repeat mark, and a worker result an
    // older Code60 posted already framed is not framed again.
    expect(chatTurn([{ ...decision, repeat: true }], SPEC)).toBeUndefined();
    expect(
      chatTurn([row("worker:a:1:idle", "code60", "Code60 generated this")], CHAT),
    ).toBeUndefined();
  });
});
