import { describe, expect, it } from "vitest";
import { renderConflictRequest, systemActor } from "../../bridge/index.js";
import {
  briefSender,
  conflictSender,
  reviewSender,
  scheduleRunSender,
  workerUpdatesSender,
} from "../../core/index.js";
import type { MailRecord } from "../mailbox-store.js";
import { pickRelayMail, relayKeys, relayMail, relayTurn } from "./relay-mail.js";
import { relayFeedbackSender } from "./senders.js";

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
    expect(relayMail(row(relayKeys.feedback("rev", "batch", "p")))).toEqual({
      route: "review.feedback",
      reviewId: "rev",
      batchId: "batch",
    });
    // Mail other conversations sent, a notice that passed a message on, or a malformed key.
    expect(relayMail(row(relayKeys.worker("t1", "r1", 2), "x", "workflow:w"))).toBeUndefined();
    expect(relayMail(row("escalated:mail-1"))).toBeUndefined();
    expect(relayMail(row(undefined))).toBeUndefined();
    expect(relayMail(row("feedback:rev:batch"))).toBeUndefined();
    // Plans and workflow questions an earlier Code60 saved: no route's, so the mailbox sends them.
    expect(relayMail(row("plan:plan-1:3:p"))).toBeUndefined();
    expect(relayMail(row("question:w:q"))).toBeUndefined();
  });

  it("sends a brief first, then feedback, other mail, worker results, schedule runs and agents' messages", () => {
    const rows = [
      row("agent-message:m-1:relay", "message"),
      row(relayKeys.schedule("p"), "schedule"),
      row(relayKeys.worker("t1", "r1", 1), "worker"),
      row("note", "other", "workflow:w"),
      row(relayKeys.feedback("rev", "b", "p"), "feedback"),
      row(relayKeys.brief(["c"], "p"), "brief"),
    ];
    const order: (string | undefined)[] = [];
    let waiting = rows;
    while (waiting.length) {
      const ids = pickRelayMail(waiting, "relay", free);
      order.push(...ids.map((id) => waiting.find((entry) => entry.id === id)?.text));
      waiting = waiting.filter((entry) => !ids.includes(entry.id));
    }
    expect(order).toEqual(["brief", "feedback", "other", "worker", "schedule", "message"]);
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
    expect(
      relayTurn([row(relayKeys.feedback("r", "b", "p"), "Fix")], "assistant:a1"),
    ).toMatchObject({
      sender: reviewSender("review.feedback-prefix.relay"),
    });
    expect(relayTurn([row(relayKeys.schedule("p"), "Run")], "relay")).toMatchObject({
      sender: scheduleRunSender(),
    });
    expect(relayTurn([row("note", "Mail", "workflow:w")], "relay")).toBeUndefined();
    expect(relayTurn([row("plan:plan-1:3:p", "Old plan")], "relay")).toBeUndefined();
    expect(relayTurn([], "relay")).toBeUndefined();
  });
});

describe("who sends a Relay feedback turn", () => {
  const id = "01900000-0000-4000-8000-00000000f001";
  const other = "01900000-0000-4000-8000-00000000f002";
  const person = reviewSender("review.feedback-prefix.relay");
  const conflict = `Feedback ${id}: ${renderConflictRequest("found", "Resolve a.ts.")}`;

  it("sends a conflict request Code60 wrote as Code60's, never as the person's feedback", () => {
    const sender = relayFeedbackSender(conflict, person);
    expect(sender).toEqual(conflictSender("review.conflict-revision.relay"));
    expect(sender?.onBehalfOf).toBeUndefined();
    expect(sender?.part?.author).toEqual({ kind: "system" });
  });

  it("leaves feedback the person wrote with its own sender", () => {
    expect(relayFeedbackSender(`Feedback ${id}: Rename the helper.`, person)).toBe(person);
    expect(relayFeedbackSender("Rename the helper.", undefined)).toBeUndefined();
    // A turn that also carries the person's comment stays theirs.
    expect(relayFeedbackSender(`${conflict}\nFeedback ${other}: Rename the helper.`, person)).toBe(
      person,
    );
  });
});
