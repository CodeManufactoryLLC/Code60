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

const specId = "3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b";
const otherSpecId = "7d6c5b4a-3f2e-4d1c-9b8a-7f6e5d4c3b2a";

describe("addresses (REQ-2.1)", () => {
  it("parses relay and spec:<specId>, and formats them back", () => {
    expect(parseAddress("relay")).toEqual({ type: "relay" });
    expect(parseAddress(`spec:${specId}`)).toEqual({ type: "spec", specId });
    expect(formatAddress({ type: "relay" })).toBe("relay");
    expect(formatAddress({ type: "spec", specId })).toBe(`spec:${specId}`);
    for (const address of ["relay", `spec:${specId}`])
      expect(formatAddress(parseAddress(address))).toBe(address);
  });

  it("reads an address with outer spaces or an upper-case id as the same address", () => {
    expect(parseAddress("  relay\n")).toEqual({ type: "relay" });
    expect(parseAddress(`spec:${specId.toUpperCase()}`)).toEqual({ type: "spec", specId });
  });

  it.each([
    "",
    "Relay",
    "relay:1",
    "spec",
    "spec:",
    "spec:not-a-uuid",
    `spec:${specId}x`,
    `spec: ${specId}`,
    `chat:${specId}`,
    `assistant:${specId}`,
    specId,
    "relay spec",
  ])("refuses the unknown address form %j, naming it", (value) => {
    expect(() => parseAddress(value)).toThrow(/^Unknown address /);
    expect(() => parseAddress(value)).toThrow(JSON.stringify(value.trim()));
  });

  it("says what follows spec: when the id is wrong, and lists the forms otherwise", () => {
    expect(() => parseAddress("spec:12")).toThrow("spec: is followed by the spec's id (a UUID)");
    expect(() => parseAddress("everyone")).toThrow("use relay or spec:<specId>");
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
    expect([...ADDRESS_TYPES].sort()).toEqual(["relay", "spec"]);
  });

  it("opens direct communication among Work Owners and Relay", () => {
    const allowed: string[] = [];
    for (const from of ADDRESS_TYPES)
      for (const to of ADDRESS_TYPES)
        for (const kind of MESSAGE_KINDS)
          if (routeAllows(from, to, kind)) allowed.push(`${from} to ${to} ${kind}`);
    expect(allowed).toEqual([
      "relay to spec request",
      "relay to spec question",
      "relay to spec notice",
      "spec to relay request",
      "spec to relay question",
      "spec to relay notice",
      "spec to spec request",
      "spec to spec question",
      "spec to spec notice",
    ]);
  });

  it("has only the project and Relay routes", () => {
    expect(AGENT_ROUTES).toEqual([
      { from: "relay", to: "spec", kinds: MESSAGE_KINDS },
      { from: "spec", to: "relay", kinds: MESSAGE_KINDS },
      { from: "spec", to: "spec", kinds: MESSAGE_KINDS },
    ]);
  });

  it("allows project peers and rejects Relay sending to itself", () => {
    for (const kind of MESSAGE_KINDS) {
      expect(routeAllows("spec", "spec", kind)).toBe(true);
      expect(routeAllows("spec", "relay", kind)).toBe(true);
      expect(routeAllows("relay", "relay", kind)).toBe(false);
    }
  });

  it("refuses a sender, receiver or kind the table does not name", () => {
    expect(routeAllows("chat" as never, "spec", "request")).toBe(false);
    expect(routeAllows("relay", "chat" as never, "request")).toBe(false);
    expect(routeAllows("relay", "spec", "reply" as never)).toBe(false);
  });
});

describe("replies (REQ-3.4)", () => {
  const relay: AgentAddress = { type: "relay" };
  const owner: AgentAddress = { type: "spec", specId };
  const otherOwner: AgentAddress = { type: "spec", specId: otherSpecId };

  it("lets the receiver of a message reply to it, whatever the send routes are", () => {
    expect(replyAllowed(owner, { from: relay, to: owner })).toBe(true);
    expect(routeAllows("spec", "relay", "question")).toBe(true);
    expect(replyAllowed(relay, { from: owner, to: relay })).toBe(true);
    expect(replyAllowed(otherOwner, { from: owner, to: otherOwner })).toBe(true);
  });

  it("refuses a reply from the sender or from a conversation the message was not sent to", () => {
    expect(replyAllowed(relay, { from: relay, to: owner })).toBe(false);
    expect(replyAllowed(otherOwner, { from: relay, to: owner })).toBe(false);
  });
});
