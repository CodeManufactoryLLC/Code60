import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createMcpGateway,
  type GatewayCall,
  type McpGateway,
  recordGatewayCall,
} from "./mcp-gateway.js";

let gateway: McpGateway | undefined;
afterEach(async () => {
  await gateway?.close();
  gateway = undefined;
});

describe("Code60 private MCP gateway", () => {
  it("cancels owned work when its HTTP caller disconnects", async () => {
    let observed: AbortSignal | undefined;
    gateway = await createMcpGateway(async (_name, _args, signal) => {
      observed = signal;
      return new Promise((resolve) =>
        signal.addEventListener("abort", () => resolve({ cancelled: true }), { once: true }),
      );
    });
    const cancellation = new AbortController();
    const call = fetch(gateway.url, {
      method: "POST",
      headers: { authorization: `Bearer ${gateway.token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "code60_browser", arguments: { action: "list-tools" } }),
      signal: cancellation.signal,
    });
    const rejected = expect(call).rejects.toThrow();
    await vi.waitFor(() => expect(observed).toBeDefined());
    cancellation.abort();
    await rejected;
    await vi.waitFor(() => expect(observed?.aborted).toBe(true));
  });
  it("redacts credential-bearing tool errors without altering successful payloads", async () => {
    gateway = await createMcpGateway(async () => {
      throw new Error(`connection failed: api_key=${["synthetic", "credential"].join("-")}`);
    });
    const response = await fetch(gateway.url, {
      method: "POST",
      headers: { authorization: `Bearer ${gateway.token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "code60_read_sessions", arguments: {} }),
    });
    expect(await response.json()).toEqual({ error: "connection failed: api_key=[REDACTED]" });
  });

  it("tells its observer of each call by digest, outcome and redacted error, and survives a failing observer", async () => {
    const calls: GatewayCall[] = [];
    gateway = await createMcpGateway(
      async (name) => {
        if (name === "code60_fail") throw new Error("refused: api_key=synthetic-credential");
        return { rows: [] };
      },
      (call) => {
        calls.push(call);
        throw new Error("the record store is full");
      },
    );
    const post = (name: string, args: unknown) =>
      fetch(gateway?.url ?? "", {
        method: "POST",
        headers: { authorization: `Bearer ${gateway?.token}`, "content-type": "application/json" },
        body: JSON.stringify({ name, arguments: args }),
      });
    expect((await post("code60_read_sessions", { limit: 2 })).status).toBe(200);
    expect((await post("code60_fail", {})).status).toBe(400);
    expect(calls).toMatchObject([
      { name: "code60_read_sessions", outcome: "ok", input: { chars: 11 } },
      { name: "code60_fail", outcome: "error", error: "refused: api_key=[REDACTED]" },
    ]);
    expect(calls[0]?.input.sha256).toBe(createHash("sha256").update('{"limit":2}').digest("hex"));
    // The input itself is never part of the record.
    expect(JSON.stringify(calls)).not.toContain("limit");

    const written: unknown[] = [];
    const chat = {
      runs: () => [{ id: "run-1" }],
      toolCalled: (...call: unknown[]) => written.push(call),
    };
    recordGatewayCall(chat, calls[0] as GatewayCall);
    recordGatewayCall(undefined, calls[0] as GatewayCall);
    recordGatewayCall({ ...chat, runs: () => [] }, calls[0] as GatewayCall);
    expect(written).toEqual([["run-1", calls[0]]]);
  });

  it("returns a fixed error for thrown non-Error values instead of stringifying them", async () => {
    gateway = await createMcpGateway(async () => {
      throw { detail: "internal state", stack: "at private (/path/file.ts:1:1)" };
    });
    const response = await fetch(gateway.url, {
      method: "POST",
      headers: { authorization: `Bearer ${gateway.token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "code60_read_sessions", arguments: {} }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Tool request failed" });
  });

  it("authenticates loopback requests and forwards only validated envelopes", async () => {
    const handler = vi.fn(async () => ({ rows: [] }));
    gateway = await createMcpGateway(handler);
    expect(new URL(gateway.url).hostname).toBe("127.0.0.1");
    const call = (token: string, body: unknown) =>
      fetch(gateway?.url as string, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const unauthorized = await call("wrong", { name: "code60_read_sessions", arguments: {} });
    expect(unauthorized.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
    const invalid = await call(gateway.token, { name: "code60_read_sessions", sql: "no" });
    expect(invalid.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
    const valid = await call(gateway.token, { name: "code60_read_sessions", arguments: {} });
    expect(await valid.json()).toEqual({ result: { rows: [] } });
    expect(handler).toHaveBeenCalledWith("code60_read_sessions", {}, expect.any(AbortSignal));
    expect(valid.headers.get("cache-control")).toBe("no-store");
    await gateway.close();
    await expect(call(gateway.token, {})).rejects.toThrow();
  });

  it("returns bounded errors and stops accepting requests after close", async () => {
    gateway = await createMcpGateway(async () => {
      throw new Error("Read failed");
    });
    const response = await fetch(gateway.url, {
      method: "POST",
      headers: { authorization: `Bearer ${gateway.token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "code60_read_messages", arguments: {} }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Read failed" });
    const missing = await fetch(gateway.url);
    expect(missing.status).toBe(404);
  });
});
