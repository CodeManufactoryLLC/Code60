import { describe, expect, it } from "vitest";
import { systemActor } from "../../bridge/index.js";
import {
  briefSender,
  personActionSender,
  reviewSender,
  scheduleRunSender,
  workerUpdatesSender,
} from "../../core/index.js";
import type { MailRecord } from "../mailbox-store.js";
import { pickRelayMail, relayKeys, relayMail, relayTurn } from "./relay-mail.js";

let seq = 0;
/** A waiting message in Relay's mailbox, from Code60 under `key` or from another sender. */
function row(key: string | undefined, text = key ?? "mail", from = "code60"): MailRecord {
  seq++;
  return {
    id: `mail-${seq}`,
    from: from as MailRecord["from"],
    to: "relay",
    kind: "notice",
    trust: "data",
    text,
    acceptedAt: new Date(seq).toISOString(),
    seq,
    state: "waiting",
    tries: 0,
    repeat: false,
    ...(key === undefined ? {} : { key }),
  };
}
type Can = Parameters<typeof pickRelayMail>[2];
const free: Can = { held: () => false, other: true };
const pick = (rows: MailRecord[], can: Can = free) =>
  pickRelayMail(rows, "relay", can).map((id) => rows.find((entry) => entry.id === id)?.text);

describe("Relay's routes in the lasting mailbox", () => {
  it("reads each route and what it is about from its sender key, and nothing else", () => {
    expect(relayMail(row(relayKeys.worker("t1", "r1", 2)))).toEqual({
      route: "worker.updates",
      taskId: "t1",
      runId: "r1",
    });
    expect(relayMail(row(relayKeys.stall("t1", "r1", 2, "permission:5")))).toEqual({
      route: "worker.stall",
      taskId: "t1",
      runId: "r1",
    });
    expect(relayMail(row(relayKeys.schedule("p")))).toEqual({ route: "schedule.run" });
    expect(relayMail(row(relayKeys.brief(["b", "a"], "p")))).toEqual({
      route: "relay.brief",
      caseIds: ["a", "b"],
    });
    expect(relayMail(row(relayKeys.brief([], "p")))).toEqual({ route: "relay.brief", caseIds: [] });
    expect(relayMail(row(relayKeys.question("w", "q")))).toEqual({
      route: "spec.build-question",
      workflowId: "w",
      questionId: "q",
    });
    expect(relayMail(row(relayKeys.plan("plan-1", 3, "p")))).toEqual({
      route: "plan.accepted",
      planId: "plan-1",
      revision: 3,
    });
    expect(relayMail(row(relayKeys.feedback("rev", "batch", "p")))).toEqual({
      route: "review.feedback",
      reviewId: "rev",
      batchId: "batch",
    });
    // Mail other conversations sent, a notice that passed a message on, or a malformed key.
    expect(relayMail(row(relayKeys.worker("t1", "r1", 2), "x", "workflow:w"))).toBeUndefined();
    expect(relayMail(row("escalated:mail-1"))).toBeUndefined();
    expect(relayMail(row(undefined))).toBeUndefined();
    expect(relayMail(row("plan:plan-1:three:p"))).toBeUndefined();
  });

  it("sends a brief first, then Relay's plan and feedback, other mail, worker results, schedule runs and questions", () => {
    const rows = [
      row(relayKeys.question("w", "q"), "question"),
      row(relayKeys.schedule("p"), "schedule"),
      row(relayKeys.worker("t1", "r1", 1), "worker"),
      row("note", "other", "workflow:w"),
      row(relayKeys.feedback("rev", "b", "p"), "feedback"),
      row(relayKeys.plan("plan", 1, "p"), "plan"),
      row(relayKeys.brief(["c"], "p"), "brief"),
    ];
    const order: (string | undefined)[] = [];
    let waiting = rows;
    while (waiting.length) {
      const ids = pickRelayMail(waiting, "relay", free);
      order.push(...ids.map((id) => waiting.find((entry) => entry.id === id)?.text));
      waiting = waiting.filter((entry) => !ids.includes(entry.id));
    }
    expect(order).toEqual(["brief", "plan", "feedback", "other", "worker", "schedule", "question"]);
  });

  it("joins worker results of one task, up to 20, and other conversations' mail into one batch", () => {
    const results = Array.from({ length: 22 }, (_, index) =>
      row(relayKeys.worker("t1", `r${index}`, 1), `result ${index}`),
    );
    const otherTask = row(relayKeys.stall("t2", "r9", 1, "silent:10"), "other task");
    const stall = row(relayKeys.stall("t1", "r1", 2, "silent:10"), "stall");
    expect(pick([...results, otherTask, stall])).toEqual(
      results.slice(0, 20).map((entry) => entry.text),
    );
    const mail = [row("a", "first", "workflow:w"), row("b", "second", "chat:c")];
    expect(pick([...mail, row(relayKeys.worker("t1", "r1", 1), "worker")])).toEqual([
      "first",
      "second",
    ]);
  });

  it("takes an agent's message or reply alone, never joined to other mail, and holds it as other mail", () => {
    const SPEC = "spec:0b6f7f5e-2c1a-4c1e-9b7a-3f1d2e4c5a6b";
    const reply = row("agent:reply:m-1", "reply", SPEC);
    const mail = [row("a", "first", "workflow:w"), row("b", "second", "chat:c")];
    expect(pick([reply, ...mail])).toEqual(["reply"]);
    // Behind older mail it waits its turn, and is not carried with that batch.
    const later = row("agent:message:m-2", "later", SPEC);
    expect(pick([...mail, later])).toEqual(["first", "second"]);
    // Relay's own routes still go first; a person's Stop holds it with other conversations' mail.
    expect(pick([reply, row(relayKeys.plan("p", 1, "x"), "plan")])).toEqual(["plan"]);
    expect(pick([reply], { held: () => false, other: false })).toEqual([]);
    expect(relayMail(reply)).toBeUndefined();
    expect(relayTurn([reply], "relay")).toBeUndefined();
  });

  it("skips held routes and, when it may not go, other conversations' mail", () => {
    const rows = [
      row(relayKeys.worker("t1", "r1", 1), "worker"),
      row("note", "other", "workflow:w"),
      row(relayKeys.schedule("p"), "schedule"),
    ];
    expect(pick(rows, { held: (route) => route !== "schedule.run", other: false })).toEqual([
      "schedule",
    ]);
    expect(pick(rows, { held: () => true, other: false })).toEqual([]);
    expect(pick(rows, { held: () => true, other: true })).toEqual(["other"]);
  });

  it("renders Relay's own turns as their routes did, and leaves other mail to the mailbox", () => {
    const results = [
      row(relayKeys.worker("t1", "r1", 1), "Result one"),
      row(relayKeys.stall("t1", "r2", 1, "silent:10"), "Stalled two"),
    ];
    expect(relayTurn(results, "relay")).toMatchObject({
      text: [
        "Worker results for originating task t1. Target labels are authoritative provenance, not completion proof.",
        "Result one",
        "Stalled two",
      ].join("\n"),
      sender: workerUpdatesSender("worker.updates.relay", undefined, "t1"),
      taskId: "t1",
    });
    expect(relayTurn([row(relayKeys.brief(["c"], "p"), "Brief")], "relay")).toMatchObject({
      text: "Brief",
      sender: briefSender(systemActor("supervisor")),
    });
    expect(relayTurn([row(relayKeys.plan("plan", 1, "p"), "Plan")], "assistant:a1")).toMatchObject({
      sender: personActionSender("plan.accepted.relay"),
    });
    expect(relayTurn([row(relayKeys.feedback("r", "b", "p"), "Fix")], "relay")).toMatchObject({
      sender: reviewSender("review.feedback-prefix.relay"),
    });
    expect(relayTurn([row(relayKeys.schedule("p"), "Run")], "relay")).toMatchObject({
      sender: scheduleRunSender(),
    });
    expect(relayTurn([row("note", "Mail", "workflow:w")], "relay")).toBeUndefined();
    expect(relayTurn([], "relay")).toBeUndefined();
  });
});
