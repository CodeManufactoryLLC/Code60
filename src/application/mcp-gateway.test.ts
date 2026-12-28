import { describe, expect, it } from "vitest";
import { type GatewayCall, recordGatewayCall } from "./mcp-gateway.js";

describe("gateway call records", () => {
  it("writes a call to the chat's current run, and skips a chat that has ended", () => {
    const call: GatewayCall = {
      name: "code60_read_sessions",
      input: { sha256: "0".repeat(64), chars: 11 },
      outcome: "ok",
      durationMs: 1,
    };
    const written: unknown[] = [];
    const chat = {
      runs: () => [{ id: "run-1" }],
      toolCalled: (...entry: unknown[]) => written.push(entry),
    };
    recordGatewayCall(chat, call);
    recordGatewayCall(undefined, call);
    recordGatewayCall({ ...chat, runs: () => [] }, call);
    recordGatewayCall(
      {
        ...chat,
        toolCalled: () => {
          throw new Error("The run ended");
        },
      },
      call,
    );
    expect(written).toEqual([["run-1", call]]);
  });
});
