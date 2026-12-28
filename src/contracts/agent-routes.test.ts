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
  it("parses relay, campaign:<id> and assistant:<id>, and formats them back", () => {
    expect(parseAddress("relay")).toEqual({ type: "relay" });
    expect(parseAddress(`campaign:${id}`)).toEqual({ type: "campaign", id });
    expect(formatAddress({ type: "relay" })).toBe("relay");
    expect(formatAddress({ type: "campaign", id })).toBe(`campaign:${id}`);
    expect(parseAddress(`assistant:${id}`)).toEqual({ type: "assistant", id });
    for (const address of ["relay", `campaign:${id}`, `assistant:${id}`])
      expect(formatAddress(parseAddress(address))).toBe(address);
  });

  it("parses side:<id>, the address of a campaign's side chat, and formats it back", () => {
    expect(parseAddress(`side:${id}`)).toEqual({ type: "side", id });
    expect(parseAddress(` side:${id.toUpperCase()} `)).toEqual({ type: "side", id });
    expect(formatAddress({ type: "side", id })).toBe(`side:${id}`);
    expect(() => parseAddress("side:12")).toThrow(
      "side: is followed by the side chat's id (a UUID)",
    );
  });

  it("reads an address with outer spaces or an upper-case id as the same address", () => {
    expect(parseAddress("  relay\n")).toEqual({ type: "relay" });
    expect(parseAddress(`campaign:${id.toUpperCase()}`)).toEqual({ type: "campaign", id });
  });

  it.each([
    "",
    "Relay",
    "relay:1",
    "campaign",
    "campaign:",
    "campaign:not-a-uuid",
    `campaign:${id}x`,
    `campaign: ${id}`,
    `chat:${id}`,
    `assistant:${id}x`,
    id,
    "relay campaign",
    // Work Owners of removed specs had this form.
    `spec:${id}`,
  ])("refuses the unknown address form %j, naming it", (value) => {
    expect(() => parseAddress(value)).toThrow(/^Unknown address /);
    expect(() => parseAddress(value)).toThrow(JSON.stringify(value.trim()));
  });

  it("says what follows campaign: when the id is wrong, and lists the forms otherwise", () => {
    expect(() => parseAddress("campaign:12")).toThrow(
      "campaign: is followed by the campaign's id (a UUID)",
    );
    expect(() => parseAddress("assistant:12")).toThrow(
      "assistant: is followed by the assistant's id (a UUID)",
    );
    expect(() => parseAddress("everyone")).toThrow(
      "use relay, campaign:<id>, assistant:<id> or side:<id>",
    );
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
    expect([...ADDRESS_TYPES].sort()).toEqual(["assistant", "campaign", "relay", "side"]);
  });

  it("opens direct communication among Work Owners, Relay and assistants", () => {
    const allowed: string[] = [];
    for (const from of ADDRESS_TYPES)
      for (const to of ADDRESS_TYPES)
        for (const kind of MESSAGE_KINDS)
          if (routeAllows(from, to, kind)) allowed.push(`${from} to ${to} ${kind}`);
    expect(allowed).toEqual([
      "relay to campaign request",
      "relay to campaign question",
      "relay to campaign notice",
      "campaign to relay request",
      "campaign to relay question",
      "campaign to relay notice",
      "campaign to campaign request",
      "campaign to campaign question",
      "campaign to campaign notice",
      "campaign to assistant request",
      "campaign to assistant question",
      "campaign to assistant notice",
      "campaign to side request",
      "campaign to side question",
      "campaign to side notice",
      "assistant to campaign request",
      "assistant to campaign question",
      "assistant to campaign notice",
      "side to campaign request",
      "side to campaign question",
      "side to campaign notice",
    ]);
  });

  it("has only the Work Owner, Relay, assistant and side chat routes", () => {
    expect(AGENT_ROUTES).toEqual([
      { from: "relay", to: "campaign", kinds: MESSAGE_KINDS },
      { from: "campaign", to: "relay", kinds: MESSAGE_KINDS },
      { from: "campaign", to: "campaign", kinds: MESSAGE_KINDS },
      { from: "assistant", to: "campaign", kinds: MESSAGE_KINDS },
      { from: "campaign", to: "assistant", kinds: MESSAGE_KINDS },
      { from: "side", to: "campaign", kinds: MESSAGE_KINDS },
      { from: "campaign", to: "side", kinds: MESSAGE_KINDS },
    ]);
  });

  it("opens nothing to a side chat but its Work Owner, and nothing from Relay to it", () => {
    for (const kind of MESSAGE_KINDS)
      for (const other of ["relay", "assistant", "side"] as const) {
        expect(routeAllows("side", other, kind)).toBe(false);
        expect(routeAllows(other, "side", kind)).toBe(false);
      }
  });

  it("allows Work Owner peers and rejects Relay sending to itself", () => {
    for (const kind of MESSAGE_KINDS) {
      expect(routeAllows("campaign", "campaign", kind)).toBe(true);
      expect(routeAllows("campaign", "relay", kind)).toBe(true);
      expect(routeAllows("relay", "relay", kind)).toBe(false);
    }
  });

  it("refuses a sender, receiver or kind the table does not name", () => {
    expect(routeAllows("chat" as never, "campaign", "request")).toBe(false);
    expect(routeAllows("relay", "chat" as never, "request")).toBe(false);
    expect(routeAllows("relay", "campaign", "reply" as never)).toBe(false);
  });
});

describe("replies (REQ-3.4)", () => {
  const relay: AgentAddress = { type: "relay" };
  const owner: AgentAddress = { type: "campaign", id };
  const otherOwner: AgentAddress = { type: "campaign", id: otherId };

  it("lets the receiver of a message reply to it, whatever the send routes are", () => {
    expect(replyAllowed(owner, { from: relay, to: owner })).toBe(true);
    expect(routeAllows("campaign", "relay", "question")).toBe(true);
    expect(replyAllowed(relay, { from: owner, to: relay })).toBe(true);
    expect(replyAllowed(otherOwner, { from: owner, to: otherOwner })).toBe(true);
  });

  it("refuses a reply from the sender or from a conversation the message was not sent to", () => {
    expect(replyAllowed(relay, { from: relay, to: owner })).toBe(false);
    expect(replyAllowed(otherOwner, { from: relay, to: owner })).toBe(false);
  });
});
