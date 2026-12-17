import { describe, expect, it } from "vitest";
import {
  actorLabel,
  agentActor,
  agentMessageSchema,
  PERSON,
  promptSender,
  SYSTEM,
  systemActor,
} from "./agent-message.js";

const message = {
  v: 1,
  id: "m1",
  channel: "dispatch",
  intent: "instruct",
  from: agentActor("relay"),
  to: agentActor("worker", "r1"),
  onBehalfOf: PERSON,
  trace: { traceId: "c1", runId: "r1" },
  parts: [
    { kind: "instruction", author: agentActor("relay"), authority: "may-instruct", chars: 5 },
  ],
  delivered: { sha256: "a".repeat(64), chars: 5 },
};

describe("agent message envelope", () => {
  it("accepts a complete envelope and rejects fields it does not define", () => {
    expect(agentMessageSchema.parse(message)).toEqual(message);
    expect(agentMessageSchema.safeParse({ ...message, extra: true }).success).toBe(false);
    expect(
      agentMessageSchema.safeParse({ ...message, from: { kind: "agent", role: "root" } }).success,
    ).toBe(false);
    expect(
      agentMessageSchema.safeParse({ ...message, delivered: { sha256: "short", chars: 5 } })
        .success,
    ).toBe(false);
  });

  it("names actors the way a transcript shows them", () => {
    expect(actorLabel(PERSON)).toBe("You");
    expect(actorLabel(SYSTEM)).toBe("Code60");
    expect(actorLabel(systemActor("line"))).toBe("Code60 (factory line)");
    expect(actorLabel(agentActor("relay"))).toBe("Relay");
    expect(actorLabel({ kind: "agent" })).toBe("Agent");
    expect(agentActor("worker", "r1")).toEqual({ kind: "agent", role: "worker", id: "r1" });
  });

  it("reads the legacy origin bit as the person or Code60 itself", () => {
    expect(promptSender(undefined)).toEqual({ channel: "request", from: PERSON });
    expect(promptSender("automatic")).toEqual({
      channel: "update",
      from: SYSTEM,
      automatic: true,
    });
    const relay = { channel: "dispatch" as const, from: agentActor("relay"), onBehalfOf: PERSON };
    expect(promptSender(relay)).toBe(relay);
  });
});
