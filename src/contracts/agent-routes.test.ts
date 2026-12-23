import { describe, expect, it } from "vitest";
import {
  ADDRESS_TYPES,
  AGENT_ROUTES,
  type AgentAddress,
  formatAddress,
  isMessageKind,
  MESSAGE_KINDS,
  parseAddress,
  replyAllowed,
  routeAllows,
} from "./agent-routes.js";

const id = "3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b";
const otherId = "7d6c5b4a-3f2e-4d1c-9b8a-7f6e5d4c3b2a";

describe("addresses (REQ-2.1)", () => {
  it("parses relay, workstream:<id> and assistant:<id>, and formats them back", () => {
    expect(parseAddress("relay")).toEqual({ type: "relay" });
    expect(parseAddress(`workstream:${id}`)).toEqual({ type: "workstream", id });
    expect(formatAddress({ type: "relay" })).toBe("relay");
    expect(formatAddress({ type: "workstream", id })).toBe(`workstream:${id}`);
    expect(parseAddress(`assistant:${id}`)).toEqual({ type: "assistant", id });
    for (const address of ["relay", `workstream:${id}`, `assistant:${id}`])
      expect(formatAddress(parseAddress(address))).toBe(address);
  });

  it("reads an address with outer spaces or an upper-case id as the same address", () => {
    expect(parseAddress("  relay\n")).toEqual({ type: "relay" });
    expect(parseAddress(`workstream:${id.toUpperCase()}`)).toEqual({ type: "workstream", id });
  });

  it.each([
    "",
    "Relay",
    "relay:1",
    "workstream",
    "workstream:",
    "workstream:not-a-uuid",
    `workstream:${id}x`,
    `workstream: ${id}`,
    `chat:${id}`,
    `assistant:${id}x`,
    id,
    "relay workstream",
    // Work Owners of removed specs had this form.
    `spec:${id}`,
  ])("refuses the unknown address form %j, naming it", (value) => {
    expect(() => parseAddress(value)).toThrow(/^Unknown address /);
    expect(() => parseAddress(value)).toThrow(JSON.stringify(value.trim()));
  });

  it("says what follows workstream: when the id is wrong, and lists the forms otherwise", () => {
    expect(() => parseAddress("workstream:12")).toThrow(
      "workstream: is followed by the workstream's id (a UUID)",
    );
    expect(() => parseAddress("assistant:12")).toThrow(
      "assistant: is followed by the assistant's id (a UUID)",
    );
    expect(() => parseAddress("everyone")).toThrow("use relay, workstream:<id> or assistant:<id>");
  });

  it("refuses a value that is not text, and quotes at most 80 characters of a bad one", () => {
    expect(() => parseAddress(7 as unknown as string)).toThrow("An address is text");
    const long = "x".repeat(500);
    expect(() => parseAddress(long)).toThrow(`"${"x".repeat(80)}"`);
    expect(() => parseAddress(long)).not.toThrow("x".repeat(81));
  });
});

describe("message kinds", () => {
  it("are request, question and notice", () => {
    expect(MESSAGE_KINDS).toEqual(["request", "question", "notice"]);
    for (const kind of MESSAGE_KINDS) expect(isMessageKind(kind)).toBe(true);
    for (const value of ["reply", "Request", "", undefined, 1])
      expect(isMessageKind(value)).toBe(false);
  });
});

describe("the route table (REQ-3.1, REQ-3.3, REQ-3.5)", () => {
  it("covers every address type", () => {
    expect([...ADDRESS_TYPES].sort()).toEqual(["assistant", "relay", "workstream"]);
  });

  it("opens direct communication among Work Owners, Relay and assistants", () => {
    const allowed: string[] = [];
    for (const from of ADDRESS_TYPES)
      for (const to of ADDRESS_TYPES)
        for (const kind of MESSAGE_KINDS)
          if (routeAllows(from, to, kind)) allowed.push(`${from} to ${to} ${kind}`);
    expect(allowed).toEqual([
      "relay to workstream request",
      "relay to workstream question",
      "relay to workstream notice",
      "workstream to relay request",
      "workstream to relay question",
      "workstream to relay notice",
      "workstream to workstream request",
      "workstream to workstream question",
      "workstream to workstream notice",
      "workstream to assistant request",
      "workstream to assistant question",
      "workstream to assistant notice",
      "assistant to workstream request",
      "assistant to workstream question",
      "assistant to workstream notice",
    ]);
  });

  it("has only the Work Owner, Relay and assistant routes", () => {
    expect(AGENT_ROUTES).toEqual([
      { from: "relay", to: "workstream", kinds: MESSAGE_KINDS },
      { from: "workstream", to: "relay", kinds: MESSAGE_KINDS },
      { from: "workstream", to: "workstream", kinds: MESSAGE_KINDS },
      { from: "assistant", to: "workstream", kinds: MESSAGE_KINDS },
      { from: "workstream", to: "assistant", kinds: MESSAGE_KINDS },
    ]);
  });

  it("allows Work Owner peers and rejects Relay sending to itself", () => {
    for (const kind of MESSAGE_KINDS) {
      expect(routeAllows("workstream", "workstream", kind)).toBe(true);
      expect(routeAllows("workstream", "relay", kind)).toBe(true);
      expect(routeAllows("relay", "relay", kind)).toBe(false);
    }
  });

  it("refuses a sender, receiver or kind the table does not name", () => {
    expect(routeAllows("chat" as never, "workstream", "request")).toBe(false);
    expect(routeAllows("relay", "chat" as never, "request")).toBe(false);
    expect(routeAllows("relay", "workstream", "reply" as never)).toBe(false);
  });
});

describe("replies (REQ-3.4)", () => {
  const relay: AgentAddress = { type: "relay" };
  const owner: AgentAddress = { type: "workstream", id };
  const otherOwner: AgentAddress = { type: "workstream", id: otherId };

  it("lets the receiver of a message reply to it, whatever the send routes are", () => {
    expect(replyAllowed(owner, { from: relay, to: owner })).toBe(true);
    expect(routeAllows("workstream", "relay", "question")).toBe(true);
    expect(replyAllowed(relay, { from: owner, to: relay })).toBe(true);
    expect(replyAllowed(otherOwner, { from: owner, to: otherOwner })).toBe(true);
  });

  it("refuses a reply from the sender or from a conversation the message was not sent to", () => {
    expect(replyAllowed(relay, { from: relay, to: owner })).toBe(false);
    expect(replyAllowed(otherOwner, { from: relay, to: owner })).toBe(false);
  });
});
