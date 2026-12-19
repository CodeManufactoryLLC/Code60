import { describe, expect, it } from "vitest";
import {
  chatMailAddresses,
  mailboxSummary,
  parseMailboxRead,
  workerMailAddresses,
} from "./mailbox.js";
import { OPERATIONS } from "./operations.js";

const SPEC = "0b9f3a52-6f0e-4f0a-9d5e-2f6f3c1f7a10";

describe("readMailbox request", () => {
  it("accepts one mailbox address and nothing else", () => {
    for (const address of ["relay", "assistant:helper", "chat:run-1", `spec:${SPEC}`, "worker:w1"])
      expect(parseMailboxRead({ address })).toEqual({ address });
    // A sender that is not a conversation has no mailbox to read.
    for (const address of ["code60", `workflow:${SPEC}`, "chat:", "inbox", "", 7, undefined])
      expect(() => parseMailboxRead({ address })).toThrow();
    expect(() => parseMailboxRead({ address: "relay", states: ["delivered"] })).toThrow();
    expect(() => parseMailboxRead(undefined)).toThrow();
  });

  it("is the mailbox-read operation, replayed like any other read", () => {
    expect(OPERATIONS["mailbox-read"].parse({ address: "relay" })).toEqual({ address: "relay" });
    expect(() => OPERATIONS["mailbox-read"].parse({ address: "person" })).toThrow();
    expect(OPERATIONS["mailbox-read"].replay).toBe(true);
  });
});

describe("a conversation's mailboxes", () => {
  it("names Relay, a Custom Assistant, a project chat, a Work Owner and a worker", () => {
    const run = { id: "run-1" };
    expect(chatMailAddresses({ kind: "relay", run })).toEqual(["relay"]);
    expect(chatMailAddresses({ kind: "relay", customAgentId: "helper", run })).toEqual([
      "assistant:helper",
    ]);
    expect(chatMailAddresses({ kind: "project", run })).toEqual(["chat:run-1"]);
    expect(chatMailAddresses({ kind: "project", spec: { id: SPEC }, run })).toEqual([
      `spec:${SPEC}`,
      "chat:run-1",
    ]);
    // A Work Owner that has not made its spec yet, and a chat with no run, have less to name.
    expect(chatMailAddresses({ kind: "project", spec: {}, run })).toEqual(["chat:run-1"]);
    expect(chatMailAddresses({ kind: "project", run: null })).toEqual([]);
    expect(workerMailAddresses("w1")).toEqual(["worker:w1"]);
    expect(workerMailAddresses("not an id")).toEqual([]);
  });

  it("puts the count on a snapshot entry only when something waits", () => {
    const counts = new Map([
      ["chat:run-1", 2],
      [`spec:${SPEC}`, 1],
    ]);
    expect(mailboxSummary(counts, ["chat:run-1"])).toEqual({ mailbox: { waiting: 2 } });
    expect(mailboxSummary(counts, [`spec:${SPEC}`, "chat:run-1"])).toEqual({
      mailbox: { waiting: 3 },
    });
    expect(mailboxSummary(counts, ["relay"])).toEqual({});
    expect(mailboxSummary(counts, [])).toEqual({});
  });
});
