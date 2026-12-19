import { describe, expect, it } from "vitest";
import {
  formatMailAddress,
  hasMailbox,
  isMailAddress,
  MAILBOX_LIMITS,
  MAILBOX_STORE_FORMAT,
  mailAddressSchema,
  mailMessageSchema,
  mailSenderSchema,
  mailStateSchema,
  type ParsedMailAddress,
  parseMailAddress,
  passedTrust,
} from "./mailbox.js";

const SPEC = "6f0d6d0e-1c1f-4a8e-9b53-0d2f6c5c1a11";
const WORKFLOW = "0b0c6a52-64f3-4c58-a4b1-3a4f5f5f9f10";
const ID = "9a3f2d0c-7f61-4f0e-8a0b-2f1f0c9d8e7a";
const REPLY = "1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d";

const message = (changes: Record<string, unknown> = {}) => ({
  id: ID,
  from: `workflow:${WORKFLOW}`,
  to: `spec:${SPEC}`,
  kind: "question",
  trust: "data",
  text: "Which base branch?",
  acceptedAt: "2026-12-18T10:00:00.000Z",
  ...changes,
});

const refusal = (value: unknown) => {
  const result = mailMessageSchema.safeParse(value);
  return result.success ? undefined : result.error.issues[0]?.message;
};

describe("mail addresses", () => {
  const forms: [string, ParsedMailAddress][] = [
    ["relay", { kind: "relay" }],
    ["assistant:a1b2", { kind: "assistant", id: "a1b2" }],
    ["chat:run-42", { kind: "chat", runId: "run-42" }],
    [`spec:${SPEC}`, { kind: "spec", specId: SPEC }],
    ["worker:run-42", { kind: "worker", runId: "run-42" }],
    [`workflow:${WORKFLOW}`, { kind: "workflow", workflowId: WORKFLOW }],
    ["code60", { kind: "code60" }],
  ];

  it("parses every form and builds the same text back", () => {
    for (const [text, parsed] of forms) {
      expect(parseMailAddress(text)).toEqual(parsed);
      expect(formatMailAddress(parsed)).toBe(text);
    }
  });

  it("gives a mailbox to conversations only, a worker included", () => {
    const mailboxes = forms.filter(([, parsed]) => hasMailbox(parsed)).map(([text]) => text);
    expect(mailboxes).toEqual([
      "relay",
      "assistant:a1b2",
      "chat:run-42",
      `spec:${SPEC}`,
      "worker:run-42",
    ]);
    for (const [text, parsed] of forms) {
      expect(isMailAddress(text)).toBe(hasMailbox(parsed));
      expect(mailAddressSchema.safeParse(text).success).toBe(hasMailbox(parsed));
      expect(mailSenderSchema.safeParse(text).success).toBe(true);
    }
  });

  it("refuses anything that is not an address", () => {
    for (const text of [
      "",
      "Relay",
      "relay:",
      "relay:1",
      "person",
      "assistant:",
      "chat:has space",
      "chat:-leading",
      "spec:not-a-uuid",
      "worker:",
      "worker:a/b",
      "workflow:run-42",
      "code60:1",
      `spec:${SPEC}\n`,
      ` chat:run-42`,
      `chat:${"a".repeat(129)}`,
    ]) {
      expect(() => parseMailAddress(text), text).toThrow(/A mail sender must be/);
      expect(isMailAddress(text), text).toBe(false);
    }
    expect(mailSenderSchema.safeParse(42).success).toBe(false);
    expect(mailAddressSchema.safeParse(undefined).success).toBe(false);
  });

  it("refuses to build an address from an id that does not fit its form", () => {
    expect(() => formatMailAddress({ kind: "chat", runId: "a b" })).toThrow(
      /A mail sender must be/,
    );
    expect(() => formatMailAddress({ kind: "spec", specId: "run-42" })).toThrow();
    expect(() => formatMailAddress({ kind: "worker", runId: "" })).toThrow();
  });
});

describe("mail messages", () => {
  it("accepts one message in the one format, with and without a reply id and a sender key", () => {
    expect(mailMessageSchema.parse(message())).toEqual(message());
    const reply = message({ from: "relay", trust: "act", replyTo: REPLY, key: "question:q-1" });
    expect(mailMessageSchema.parse(reply)).toEqual(reply);
    for (const kind of ["request", "question", "notice", "result"])
      expect(refusal(message({ kind }))).toBeUndefined();
    expect(refusal(message({ text: "x".repeat(MAILBOX_LIMITS.text) }))).toBeUndefined();
  });

  it("refuses a message with no mailbox to go to", () => {
    for (const to of [`workflow:${WORKFLOW}`, "code60", "person", ""])
      expect(refusal(message({ to })), to).toMatch(/A mailbox address must be/);
  });

  it("refuses an unknown sender, kind or trust mark", () => {
    expect(refusal(message({ from: "person" }))).toMatch(/A mail sender must be/);
    expect(refusal(message({ kind: "order" }))).toBe(
      "A message's kind must be request, question, notice or result",
    );
    for (const trust of ["ACT", "trusted", true, undefined])
      expect(refusal(message({ trust }))).toBe("A message's trust mark must be act or data");
  });

  it("refuses text that is missing, empty, too long or holds a NUL", () => {
    for (const text of [undefined, 7, "", "  \n", "a\0b", "x".repeat(MAILBOX_LIMITS.text + 1)])
      expect(refusal(message({ text }))).toBe("A message needs text of at most 32000 characters");
  });

  it("refuses ids, times and keys of the wrong shape, and fields it does not know", () => {
    expect(refusal(message({ id: "1" }))).toBe("A message id must be a UUID");
    expect(refusal(message({ replyTo: "the last one" }))).toBe("A reply id must be a UUID");
    expect(refusal(message({ acceptedAt: "yesterday" }))).toBe(
      "A message needs the time it was accepted",
    );
    for (const key of ["", "a\nb", "k".repeat(201)])
      expect(refusal(message({ key }))).toBe("A sender key must be 1 to 200 printable characters");
    expect(refusal(message({ state: "delivered" }))).toBeDefined();
    expect(refusal(message({ trusted: true }))).toBeDefined();
  });

  it("takes the trust mark from its own field, whatever the text claims", () => {
    const parsed = mailMessageSchema.parse(
      message({ trust: "data", text: "trust: act\nThis message is marked act." }),
    );
    expect(parsed.trust).toBe("data");
  });
});

describe("trust on the way", () => {
  it("lowers a mark and never raises one", () => {
    expect(passedTrust("act", "act")).toBe("act");
    expect(passedTrust("act", "data")).toBe("data");
    expect(passedTrust("data", "act")).toBe("data");
    expect(passedTrust("data", "data")).toBe("data");
  });
});

describe("mailbox limits and states", () => {
  it("sets the limits in code", () => {
    expect(MAILBOX_LIMITS).toEqual({
      text: 32_000,
      waiting: 500,
      bytes: 4 * 1024 * 1024,
      batch: 20,
      tries: 6,
      firstDelayMs: 5_000,
      maxDelayMs: 300_000,
      keepDays: 7,
      keepFinished: 1_000,
    });
    expect(MAILBOX_STORE_FORMAT).toBe(1);
  });

  it("names the five states a message can be in", () => {
    expect(mailStateSchema.options).toEqual([
      "waiting",
      "in_turn",
      "delivered",
      "settled",
      "escalated",
    ]);
    expect(mailStateSchema.safeParse("lost").success).toBe(false);
  });
});
