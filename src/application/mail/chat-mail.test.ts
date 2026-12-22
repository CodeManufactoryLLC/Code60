import { describe, expect, it } from "vitest";
import { DEFAULT_PROMPT_TEMPLATES, MAILBOX_LIMITS, renderPrompt } from "../../bridge/index.js";
import { workerUpdatesSender, workstreamEventSender } from "../../core/index.js";
import type { MailRecord } from "../mailbox-store.js";
import { chatMail, chatTurn, pickChatMail } from "./chat-mail.js";

const WORKSTREAM = "0b6f7f5e-2c1a-4c1e-9b7a-3f1d2e4c5a6b";
const CHAT = "chat:run-1" as const;

let seq = 0;
function row(key: string | undefined, from = "code60", text = key ?? "mail"): MailRecord {
  seq += 1;
  return {
    id: `m-${seq}`,
    seq,
    from,
    to: CHAT,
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
    expect(chatMail(row("agent-message:m-1:relay"))).toEqual({
      route: "agent.message",
      from: { type: "relay" },
    });
    expect(chatMail(row(`agent-reply:m-2:workstream:${WORKSTREAM}`))).toEqual({
      route: "agent.reply",
      from: { type: "workstream", id: WORKSTREAM },
    });
    // An agent key without a stamped sender, or with an address no route knows, is no route's.
    expect(chatMail(row("agent-message:m-1"))).toBeUndefined();
    expect(chatMail(row("agent-message:m-1:chat:run-1"))).toBeUndefined();
    expect(chatMail(row(`agent-message:m-1:spec:${WORKSTREAM}`))).toBeUndefined();
    expect(chatMail(row("workstream:review:1"))).toEqual({ route: "workstream.event" });
    expect(chatMail(row(`schedule:${"a".repeat(64)}`))).toEqual({ route: "schedule.run" });
    expect(chatMail(row("feedback:f"))).toEqual({ route: "review.feedback" });
    expect(chatMail(row("migrated:review.feedback:f"))).toEqual({ route: "review.feedback" });
    expect(chatMail(row("migrated:schedule.run:s"))).toBeUndefined();
    expect(chatMail(row("worker:w-1:2:idle"))).toEqual({ route: "worker.updates", runId: "w-1" });
    expect(chatMail(row("worker:w-1:2:stall-permission"))).toEqual({
      route: "worker.stall",
      runId: "w-1",
    });
    expect(chatMail(row("worker:w-1"))).toBeUndefined();
    // What specs, plans and workflows saved before they were removed: no route's.
    for (const key of [
      "decision:1",
      "gate:s:design:1",
      "note:1",
      "plan:p",
      "migrated:plan.accepted:p",
    ])
      expect(chatMail(row(key))).toBeUndefined();
    expect(chatMail(row("question:q:spec:x", "workflow:w"))).toBeUndefined();
    expect(chatMail(row("other", "workflow:w"))).toBeUndefined();
    // Mail other conversations sent, escalation notices and keyless mail are no route's.
    expect(chatMail(row("feedback:f", "relay"))).toBeUndefined();
    expect(chatMail(row("escalated:m-1"))).toBeUndefined();
    expect(chatMail(row(undefined))).toBeUndefined();
  });

  it("picks one item a turn, by rank, whatever order they came in", () => {
    const event = row("workstream:review:1");
    const message = row("agent-message:m-1:relay");
    const schedule = row(`schedule:${"a".repeat(64)}`);
    const mail = row("r-1", "relay");
    const feedback = row("feedback:f");
    const due = [event, schedule, message, mail, feedback];
    const order: string[] = [];
    const left = [...due];
    while (left.length) {
      const ids = pickChatMail(left, CHAT, () => undefined);
      expect(ids).toHaveLength(1);
      order.push(ids[0] as string);
      left.splice(
        left.findIndex((entry) => entry.id === ids[0]),
        1,
      );
    }
    expect(order).toEqual([feedback.id, event.id, message.id, mail.id, schedule.id]);
    expect(pickChatMail([], CHAT, () => undefined)).toEqual([]);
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
    const many = Array.from({ length: MAILBOX_LIMITS.batch + 2 }, (_, index) =>
      row(`worker:r${index}:1:idle`),
    );
    expect(pickChatMail(many, CHAT, () => undefined)).toHaveLength(MAILBOX_LIMITS.batch);
  });

  it("gives a Work Owner everything that reports in one turn, and requests one a turn", () => {
    const tasks: Record<string, string> = { a: "task-1", b: "task-2" };
    const pick = (due: Parameters<typeof pickChatMail>[0]) =>
      pickChatMail(due, CHAT, (runId) => tasks[runId], true);
    const a = row("worker:a:1:idle");
    const b = row("worker:b:1:stall-permission");
    const event = row("workstream:review:1");
    const relay = row("r-1", "relay");
    const reports = [event.id, relay.id, a.id, b.id];
    const schedule = row(`schedule:${"c".repeat(64)}`);
    expect(pick([a, schedule, b, relay, event])).toEqual(reports);
    const message = row("agent-message:m-1:relay");
    expect(pick([message, a])).toEqual([message.id]);
    expect(pick([schedule])).toEqual([schedule.id]);
    // More than one route in a turn goes as the mailbox's batch, which names each message.
    expect(chatTurn([event, a], CHAT)).toBeUndefined();
    const many = Array.from({ length: MAILBOX_LIMITS.batch + 2 }, (_, index) =>
      row(`worker:r${index}:1:idle`),
    );
    expect(pick(many)).toHaveLength(MAILBOX_LIMITS.batch);
  });

  it("renders a route's turn with its own text and sender, and leaves other batches alone", () => {
    const event = row("workstream:review:1", "code60", "--- Review ---");
    expect(chatTurn([event], CHAT)).toEqual({
      text: "--- Review ---",
      sender: workstreamEventSender(),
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
    // Mail of other conversations, an old workflow's question, two alone routes or mixed groups go
    // as the mailbox's own batch.
    expect(chatTurn([row("x", "relay")], CHAT)).toBeUndefined();
    expect(chatTurn([row("question:q", "workflow:w")], CHAT)).toBeUndefined();
    expect(chatTurn([row("workstream:1"), row("workstream:2")], CHAT)).toBeUndefined();
    expect(chatTurn([row("worker:a:1:idle"), row("workstream:2")], CHAT)).toBeUndefined();
    expect(chatTurn([], CHAT)).toBeUndefined();
    // A possible repeat after a restart keeps the mailbox's repeat mark, and a worker result an
    // older Code60 posted already framed is not framed again.
    expect(chatTurn([{ ...event, repeat: true }], CHAT)).toBeUndefined();
    expect(
      chatTurn([row("worker:a:1:idle", "code60", "Code60 generated this")], CHAT),
    ).toBeUndefined();
  });
});
