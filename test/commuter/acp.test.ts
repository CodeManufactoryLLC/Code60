import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  fauxText,
  fauxThinking,
  fauxToolCall,
} from "@earendil-works/pi-ai/compat";
import { afterEach, describe, expect, it } from "vitest";
import { parseCommand } from "../../src/commuter/commands.js";
import { CODE60_SCRIPT_SERVER } from "../../src/commuter/mcp.js";
import { isAuthErrorMessage } from "../../src/commuter/session.js";
import { CODE_MODE_SERVER_NAME } from "../../src/contracts/index.js";
import { syntheticSecret } from "../support/synthetic-secrets.js";
import { createHarness, type Harness, tick } from "./harness.js";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

/** Settings that let pi compact even a tiny conversation. */
const COMPACT_SETTINGS = {
  compaction: { enabled: true, reserveTokens: 1000, keepRecentTokens: 1 },
};

describe("initialize and session/new", () => {
  it("advertises capabilities and the _code60 control surface", async () => {
    h = await createHarness();
    expect(h.init.agentInfo?.name).toBe("code60-agent");
    expect(h.init.agentCapabilities?.loadSession).toBe(true);
    expect(h.init.agentCapabilities?.sessionCapabilities?.list).toEqual({});
    const meta = h.init.agentCapabilities?._meta?.code60 as { extMethods: string[] };
    expect(meta.extMethods).toContain("_code60/compact");
    expect(meta.extMethods).toContain("_code60/usage");
  });

  it("sends slash commands and config options for a new session", async () => {
    h = await createHarness();
    const commands = h.ofType("available_commands_update")[0]?.availableCommands.map((c) => c.name);
    expect(commands).toEqual(
      expect.arrayContaining(["compact", "autocompact", "stats", "budget", "model", "thinking"]),
    );
    const ids = h.created.configOptions?.map((o) => o.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "model",
        "thinking",
        "auto_compaction",
        "permissions",
        "queue_mode",
        "budget_max_cost",
      ]),
    );
    expect(h.created.configOptions?.find((o) => o.id === "model")?.currentValue).toBe(
      `${h.model.provider}/faux-1`,
    );
  });
});

describe("prompting", () => {
  it("streams text and thinking, and reports per-turn usage", async () => {
    h = await createHarness();
    h.faux.setResponses([
      fauxAssistantMessage([fauxThinking("let me think"), fauxText("Hello from pi")]),
    ]);
    const res = await h.prompt("hi");
    expect(res.stopReason).toBe("end_turn");
    expect(h.agentText()).toContain("Hello from pi");
    expect(h.ofType("agent_thought_chunk").length).toBeGreaterThan(0);

    const usage = ((res._meta ?? {}).code60 as any).usage;
    expect(usage.turn.messages).toBe(1);
    expect(usage.turn.tokens.total).toBeGreaterThan(0);
    expect(usage.sessionCostUsd).toBeGreaterThan(0);
    expect(usage.priced).toBe(true);
  });

  it("sends usage_update with cumulative cost after each assistant message", async () => {
    h = await createHarness();
    h.faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
    await h.prompt("first");
    await h.prompt("second");
    await tick();
    const updates = h.ofType("usage_update").filter((u) => u.cost);
    expect(updates.length).toBeGreaterThanOrEqual(2);
    const costs = updates.map((u) => u.cost!.amount);
    expect(costs.at(-1)!).toBeGreaterThan(costs[0]!);
    expect(updates.at(-1)!.size).toBe(200_000);
    expect(updates.at(-1)!.cost!.currency).toBe("USD");
  });

  it("matches _code60/usage with pi's persisted session stats", async () => {
    h = await createHarness();
    h.faux.setResponses([fauxAssistantMessage("a")]);
    await h.prompt("x");
    const snap = await h.ext("usage");
    const { stats } = await h.ext("stats");
    expect(snap.session.costUsd).toBeCloseTo(stats.cost, 10);
    expect(snap.session.tokens.total).toBe(stats.tokens.total);
    expect(snap.byModel[`${h.model.provider}/faux-1`].messages).toBe(1);
    expect(snap.context.size).toBe(200_000);
    await tick();
    expect(h.extNotifications.some((n) => n.method === "_code60/usage")).toBe(true);
  });

  it("flags unpriced models", async () => {
    h = await createHarness();
    await h.ext("set_model", { model: `${h.model.provider}/faux-free` });
    h.faux.setResponses([fauxAssistantMessage("free")]);
    await h.prompt("x");
    const snap = await h.ext("usage");
    expect(snap.priced).toBe(false);
    expect(snap.byModel[`${h.model.provider}/faux-free`].priced).toBe(false);
  });

  it("maps model errors and cancellation to ACP stop reasons", async () => {
    h = await createHarness({ tokensPerSecond: 5 });
    h.faux.setResponses([
      fauxAssistantMessage("this is a fairly long answer that streams slowly ".repeat(5)),
    ]);
    const pending = h.prompt("go");
    await tick(150);
    await h.agent.notify("session/cancel", { sessionId: h.sessionId });
    const res = await pending;
    expect(res.stopReason).toBe("cancelled");
  });
});

describe("compaction triggered by the client", () => {
  async function withHistory(caps = {}) {
    const harness = await createHarness({ settings: COMPACT_SETTINGS, clientCapabilities: caps });
    harness.faux.setResponses([
      fauxAssistantMessage("answer one ".repeat(40)),
      fauxAssistantMessage("answer two ".repeat(40)),
      fauxAssistantMessage("answer three ".repeat(40)),
    ]);
    await harness.prompt("question one ".repeat(40));
    await harness.prompt("question two ".repeat(40));
    await harness.prompt("question three");
    return harness;
  }

  it("/compact passes instructions to pi and reports through compaction_update", async () => {
    h = await withHistory({ session: { compaction: {} } });
    let summaryRequest = "";
    const summarize = (context: unknown) => {
      summaryRequest += JSON.stringify(context);
      return fauxAssistantMessage("SUMMARY: user asked three questions");
    };
    h.faux.setResponses([summarize, summarize]);
    const res = await h.prompt("/compact focus on the database schema");
    expect(res.stopReason).toBe("end_turn");
    expect(((res._meta ?? {}).code60 as any).command).toBe("compact");
    expect(summaryRequest).toContain("focus on the database schema");
    expect(h.agentText()).toContain("Context compacted");
    await tick();

    const statuses = h.ofType("compaction_update").map((u) => u.status);
    expect(statuses).toEqual(["in_progress", "completed"]);
    const done = h.ofType("compaction_update")[1]!;
    expect(JSON.stringify(done.summary)).toContain("SUMMARY");
    const ext = h.extNotifications
      .filter((n) => n.method === "_code60/compaction")
      .map((n) => n.params.status);
    expect(ext).toEqual(["in_progress", "completed"]);
  });

  it("_code60/compact returns the CompactionResult", async () => {
    h = await withHistory();
    h.faux.setResponses([
      fauxAssistantMessage("SUMMARY via ext method"),
      fauxAssistantMessage("SUMMARY via ext method"),
    ]);
    const result = await h.ext("compact", { instructions: "keep TODOs" });
    expect(result.summary).toContain("SUMMARY via ext method");
    expect(result.tokensBefore).toBeGreaterThan(0);
    // Clients without the compaction capability get no compaction_update.
    expect(h.ofType("compaction_update")).toHaveLength(0);
  });

  it("context is unknown right after compaction and cost keeps rising", async () => {
    h = await withHistory();
    const before = await h.ext("usage");
    h.faux.setResponses([fauxAssistantMessage("SUMMARY"), fauxAssistantMessage("SUMMARY")]);
    await h.ext("compact");
    const after = await h.ext("usage");
    expect(after.context.used).toBeNull();
    h.faux.setResponses([fauxAssistantMessage("next")]);
    await h.prompt("continue");
    const later = await h.ext("usage");
    expect(later.context.used).toBeGreaterThan(0);
    expect(later.context.used).toBeLessThan(before.context.used + 100);
    expect(later.session.costUsd).toBeGreaterThan(before.session.costUsd);
  });

  it("/autocompact and the auto_compaction config option toggle pi", async () => {
    h = await createHarness();
    await h.prompt("/autocompact off");
    expect((await h.ext("state")).autoCompaction).toBe(false);
    const res = await h.agent.request("session/set_config_option", {
      sessionId: h.sessionId,
      configId: "auto_compaction",
      value: "on",
    });
    expect((await h.ext("state")).autoCompaction).toBe(true);
    expect(res.configOptions.find((o) => o.id === "auto_compaction")?.currentValue).toBe("on");
  });
});

describe("tools and permissions", () => {
  it("asks the client before writing and sends a diff when allowed", async () => {
    h = await createHarness({ permissionPolicy: "ask", permission: "allow" });
    h.faux.setResponses([
      fauxAssistantMessage(fauxToolCall("write", { path: "hello.txt", content: "hi there\n" }), {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("done"),
    ]);
    await h.prompt("write a file");
    expect(h.permissionRequests).toHaveLength(1);
    expect(h.permissionRequests[0]!.toolCall.kind).toBe("edit");
    expect(readFileSync(join(h.dir, "hello.txt"), "utf8")).toBe("hi there\n");
    const final = h.ofType("tool_call_update").find((u) => u.status === "completed");
    const diff = final?.content?.find((c) => c.type === "diff");
    expect(diff).toMatchObject({
      type: "diff",
      path: join(h.dir, "hello.txt"),
      oldText: null,
      newText: "hi there\n",
    });
    expect(h.ofType("tool_call")).toHaveLength(1);
  });

  it("blocks the tool when the client rejects", async () => {
    h = await createHarness({ permissionPolicy: "ask", permission: "reject" });
    h.faux.setResponses([
      fauxAssistantMessage(fauxToolCall("bash", { command: "touch nope.txt" }), {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("ok, skipped"),
    ]);
    await h.prompt("make a file");
    expect(h.permissionRequests).toHaveLength(1);
    expect(existsSync(join(h.dir, "nope.txt"))).toBe(false);
    expect(h.ofType("tool_call_update").some((u) => u.status === "failed")).toBe(true);
  });

  it("asks before a Code60 script runs, with the script, and says what a standing yes covers", async () => {
    h = await createHarness({ permissionPolicy: "ask", permission: "reject" });
    const fixture = join(import.meta.dirname, "fixtures", "echo-mcp.mjs");
    const server = (name: string, tool: string) => ({
      name,
      command: process.execPath,
      args: [fixture, tool],
      env: [],
    });
    const created = (await h.agent.request("session/new", {
      cwd: h.dir,
      mcpServers: [server(CODE60_SCRIPT_SERVER, "code60_execute"), server("echo", "say")],
    })) as { sessionId: string };
    // pi writes a server's name with underscores in the tool name the model calls.
    const execute = "mcp__code60_script__code60_execute";
    const code = "return await tools.docs__query({})";
    // The fixture tool needs `text`; a script call only carries `code`.
    const input = { code, text: "unused" };
    h.faux.setResponses([
      // Another server's tool runs without asking, as it did before.
      fauxAssistantMessage([fauxToolCall("mcp__echo__say", { text: "hello" })]),
      fauxAssistantMessage([fauxToolCall(execute, input)]),
      fauxAssistantMessage("ok, skipped"),
    ]);
    await h.agent.request("session/prompt", {
      sessionId: created.sessionId,
      prompt: [{ type: "text", text: "look it up" }],
    });
    await tick();
    expect(h.permissionRequests).toHaveLength(1);
    const request = h.permissionRequests[0]!;
    expect(request.toolCall).toMatchObject({
      rawInput: input,
      name: execute,
    });
    expect(request.options.find((option) => option.kind === "allow_always")?.name).toBe(
      "Always allow scripts in this session, including every tool call they make",
    );
    // The rejected script never ran; the other server's tool did.
    const mine = h.updates
      .filter((u) => u.sessionId === created.sessionId)
      .map((u) => u.update as any);
    const ended = mine.filter((u) => u.sessionUpdate === "tool_call_update");
    expect(ended.filter((u) => u.status === "completed").map((u) => u.name)).toEqual([
      "mcp__echo__say",
    ]);
    expect(ended.some((u) => u.status === "failed" && u.name?.endsWith("code60_execute"))).toBe(
      true,
    );
    await h.agent.request("session/close", { sessionId: created.sessionId });
  });

  it("does not ask for read-only tools", async () => {
    h = await createHarness({ permissionPolicy: "ask" });
    writeFileSync(join(h.dir, "a.txt"), "content");
    h.faux.setResponses([
      fauxAssistantMessage(fauxToolCall("read", { path: "a.txt" }), { stopReason: "toolUse" }),
      fauxAssistantMessage("read it"),
    ]);
    await h.prompt("read a.txt");
    expect(h.permissionRequests).toHaveLength(0);
    expect(h.ofType("tool_call")[0]).toMatchObject({ kind: "read", title: "Read a.txt" });
  });
});

describe("controls", () => {
  it("switches model and thinking level through config options", async () => {
    h = await createHarness();
    await h.agent.request("session/set_config_option", {
      sessionId: h.sessionId,
      configId: "thinking",
      value: "high",
    });
    expect((await h.ext("state")).thinkingLevel).toBe("high");
    await h.agent.request("session/set_config_option", {
      sessionId: h.sessionId,
      configId: "model",
      value: `${h.model.provider}/faux-free`,
    });
    const state = await h.ext("state");
    expect(state.model).toBe(`${h.model.provider}/faux-free`);
    // faux-free has no reasoning support, so pi drops thinking to "off".
    expect(state.thinkingLevel).toBe("off");
  });

  it("rejects invalid control input with invalid params", async () => {
    h = await createHarness();
    await expect(h.ext("set_model", { model: "nope/missing" })).rejects.toThrow(/Unknown model/);
    await expect(
      h.agent.request("session/set_config_option", {
        sessionId: h.sessionId,
        configId: "bogus",
        value: "x",
      }),
    ).rejects.toThrow(/Unknown config option/);
  });

  it("enforces the cost budget", async () => {
    h = await createHarness();
    h.faux.setResponses([fauxAssistantMessage("spend")]);
    await h.prompt("spend money");
    await h.ext("set_budget", { maxSessionCostUsd: 1e-9, enforce: true });
    const res = await h.prompt("more");
    expect(res.stopReason).toBe("refusal");
    expect(((res._meta ?? {}).code60 as any).blocked).toBe("budget");
  });

  it("warns once when context crosses the warning threshold", async () => {
    h = await createHarness({ contextWindow: 2000 });
    await h.prompt("/budget warn 1");
    h.faux.setResponses([fauxAssistantMessage("x ".repeat(200)), fauxAssistantMessage("y")]);
    await h.prompt("fill ".repeat(100));
    await h.prompt("again");
    await tick();
    const warnings = h.agentText().match(/Context is \d+% full/g) ?? [];
    expect(warnings).toHaveLength(1);
  });

  it("/stats renders the usage snapshot", async () => {
    h = await createHarness();
    h.faux.setResponses([fauxAssistantMessage("hi")]);
    await h.prompt("hello");
    await h.prompt("/stats");
    expect(h.agentText()).toMatch(/Session: [\d,]+ tokens/);
    expect(h.agentText()).toMatch(/Context: [\d,]+ \/ 200,000/);
  });
});

describe("session/load", () => {
  it("replays history to the client", async () => {
    h = await createHarness();
    h.faux.setResponses([fauxAssistantMessage("remembered answer")]);
    await h.prompt("remember this question");
    h.updates.length = 0;
    await h.agent.request("session/load", { sessionId: h.sessionId, cwd: h.dir, mcpServers: [] });
    const user = h
      .ofType("user_message_chunk")
      .map((u) => (u.content.type === "text" ? u.content.text : ""));
    expect(user.join("")).toContain("remember this question");
    expect(h.agentText()).toContain("remembered answer");
  });
});

describe("parseCommand", () => {
  it("parses known commands and ignores others", () => {
    expect(parseCommand("/compact keep the API notes")).toMatchObject({
      command: { name: "compact" },
      args: "keep the API notes",
    });
    expect(parseCommand("/compact")).toMatchObject({ args: "" });
    expect(parseCommand("/unknown thing")).toBeUndefined();
    expect(parseCommand("please /compact")).toBeUndefined();
  });
});

describe("orchestration contract", () => {
  const FIXTURE = join(import.meta.dirname, "fixtures", "echo-mcp.mjs");

  it("advertises resume (no replay) and MCP transports", async () => {
    h = await createHarness();
    expect(h.init.protocolVersion).toBe(1);
    expect(h.init.agentCapabilities?.sessionCapabilities?.resume).toEqual({});
    expect(h.init.agentCapabilities?.mcpCapabilities).toEqual({ http: true, sse: false });
  });

  it("returns exact per-turn usage in the prompt response", async () => {
    h = await createHarness();
    h.faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
    await h.prompt("first");
    const res = (await h.prompt("second")) as any;
    const turn = (res._meta.code60 as any).usage.turn.tokens;
    expect(res.usage).toMatchObject({
      totalTokens: turn.total,
      inputTokens: turn.input,
      outputTokens: turn.output,
      cachedReadTokens: turn.cacheRead,
      cachedWriteTokens: turn.cacheWrite,
    });
    for (const v of [res.usage.totalTokens, res.usage.inputTokens, res.usage.outputTokens]) {
      expect(Number.isInteger(v) && v >= 0).toBe(true);
    }
    expect(res.usage.totalTokens).toBeGreaterThan(0);
    for (const u of h.ofType("usage_update")) {
      expect(Number.isInteger(u.used) && u.used >= 0).toBe(true);
      expect(Number.isInteger(u.size) && u.size >= 0).toBe(true);
    }
  });

  it("session/resume reattaches without replaying the transcript", async () => {
    h = await createHarness();
    h.faux.setResponses([
      fauxAssistantMessage("first answer"),
      fauxAssistantMessage("second answer"),
    ]);
    await h.prompt("first question");
    h.updates.length = 0;
    const res = await h.agent.request("session/resume", {
      sessionId: h.sessionId,
      cwd: h.dir,
      mcpServers: [],
    });
    expect(res.configOptions?.map((o) => o.id)).toContain("model");
    await tick();
    expect(h.ofType("user_message_chunk")).toHaveLength(0);
    expect(h.ofType("agent_message_chunk")).toHaveLength(0);
    await h.prompt("second question");
    expect(h.agentText()).toContain("second answer");
    await expect(
      h.agent.request("session/resume", { sessionId: "nope", cwd: h.dir, mcpServers: [] }),
    ).rejects.toMatchObject({
      code: -32002,
    });
  });

  it("only sends select config options within the client's limits", async () => {
    h = await createHarness();
    const options = h.created.configOptions ?? [];
    expect(options.length).toBeLessThanOrEqual(128);
    for (const o of options) {
      expect(o.type).toBe("select");
      expect(o.id.length).toBeGreaterThan(0);
      expect(String(o.currentValue).length).toBeGreaterThan(0);
      if (o.type === "select") expect((o.options as unknown[]).length).toBeLessThanOrEqual(512);
    }
    const res = await h.agent.request("session/set_config_option", {
      sessionId: h.sessionId,
      configId: "permissions",
      value: "ask",
    });
    expect(res.configOptions.find((o) => o.id === "permissions")?.currentValue).toBe("ask");
  });

  it("returns -32000 when the provider has no credentials", async () => {
    h = await createHarness();
    await h.modelRuntime.removeRuntimeApiKey(h.model.provider);
    await expect(h.prompt("hi")).rejects.toMatchObject({ code: -32000 });
    await expect(
      h.agent.request("session/new", { cwd: h.dir, mcpServers: [] }),
    ).rejects.toMatchObject({ code: -32000 });
  });

  it("takes the OpenRouter key out of its environment and keeps it in the model runtime", async () => {
    const key = syntheticSecret("sk", "or", "v1", "agent", "fixture");
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin", OPENROUTER_API_KEY: key };
    h = await createHarness({ env });
    expect(env).toEqual({ PATH: "/usr/bin" });
    expect(JSON.stringify(await h.modelRuntime.getAuth("openrouter"))).toContain(key);
  });

  it("never lets the shell tool inherit the OpenRouter key", async () => {
    const key = syntheticSecret("sk", "or", "v1", "shell", "fixture");
    const previous = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = key;
    try {
      h = await createHarness();
      expect("OPENROUTER_API_KEY" in process.env).toBe(false);
      h.faux.setResponses([
        fauxAssistantMessage(
          fauxToolCall("bash", {
            command: "printenv OPENROUTER_API_KEY > inherited.txt; env > environment.txt",
          }),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage("done"),
      ]);
      await h.prompt("print the environment");
      // The command ran, and neither the variable nor its value reached it.
      expect(readFileSync(join(h.dir, "environment.txt"), "utf8")).toContain("PATH=");
      expect(readFileSync(join(h.dir, "inherited.txt"), "utf8")).toBe("");
      expect(readFileSync(join(h.dir, "environment.txt"), "utf8")).not.toContain(key);
    } finally {
      if (previous === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = previous;
    }
  });

  it("maps provider authentication failures to -32000", async () => {
    h = await createHarness();
    h.faux.setResponses([
      fauxAssistantMessage([], {
        stopReason: "error",
        errorMessage: "401 Unauthorized: invalid x-api-key",
      }),
    ]);
    await expect(h.prompt("hi")).rejects.toMatchObject({ code: -32000 });
  });

  it("shows a provider's refusal to spend as the provider wrote it, not as a sign-in failure", async () => {
    h = await createHarness();
    const refusals = [
      '403 {"error":{"message":"Workspace lifetime budget of $50.00 exceeded. Contact your org admin.","code":403}}',
      '402 {"type":"error","error":{"type":"billing_error","message":"This request would exceed your available credits."}}',
      "403 Key limit exceeded. Manage it in your key settings.",
    ];
    for (const errorMessage of refusals) {
      h.faux.setResponses([fauxAssistantMessage([], { stopReason: "error", errorMessage })]);
      const before = h.updates.length;
      await expect(h.prompt("hi")).resolves.toMatchObject({ stopReason: "end_turn" });
      await tick();
      expect(JSON.stringify(h.updates.slice(before))).toContain(
        JSON.stringify(`Model error: ${errorMessage}`).slice(1, -1),
      );
    }
  });

  it("still asks for sign-in when a 403 says nothing about spending", async () => {
    h = await createHarness();
    for (const errorMessage of [
      "403 Forbidden",
      "403 This key has been disabled.",
      "401 No auth credentials found; check your billing page for a key",
    ]) {
      expect(isAuthErrorMessage(errorMessage)).toBe(true);
      h.faux.setResponses([fauxAssistantMessage([], { stopReason: "error", errorMessage })]);
      await expect(h.prompt("hi")).rejects.toMatchObject({ code: -32000 });
    }
    expect(isAuthErrorMessage(undefined)).toBe(false);
    expect(isAuthErrorMessage("500 upstream failed after 403 ms budget")).toBe(false);
  });

  it("keeps every session/update under 256 KiB", async () => {
    h = await createHarness();
    const big = "x".repeat(600 * 1024);
    h.faux.setResponses([
      fauxAssistantMessage([fauxToolCall("write", { path: "big.txt", content: big })]),
      fauxAssistantMessage("done"),
    ]);
    const res = await h.prompt("write a big file");
    expect(res.stopReason).toBe("end_turn");
    expect(readFileSync(join(h.dir, "big.txt"), "utf8")).toHaveLength(big.length);
    await tick();
    for (const n of h.updates)
      expect(Buffer.byteLength(JSON.stringify(n))).toBeLessThan(256 * 1024);
    const done = h.ofType("tool_call_update").find((u) => u.status === "completed");
    expect(done).toBeDefined();
  });

  it("connects client MCP servers and marks their tool calls", async () => {
    h = await createHarness();
    const created = await h.agent.request("session/new", {
      cwd: h.dir,
      mcpServers: [{ name: "echo", command: process.execPath, args: [FIXTURE], env: [] }],
    });
    h.faux.setResponses([
      fauxAssistantMessage([fauxToolCall("mcp__echo__say", { text: "hello" })]),
      fauxAssistantMessage("ok"),
    ]);
    const res = await h.agent.request("session/prompt", {
      sessionId: created.sessionId,
      prompt: [{ type: "text", text: "use echo" }],
    });
    expect(res.stopReason).toBe("end_turn");
    await tick();
    const mine = h.updates
      .filter((u) => u.sessionId === created.sessionId)
      .map((u) => u.update as any);
    const call = mine.find((u) => u.sessionUpdate === "tool_call");
    expect(call).toMatchObject({
      name: "mcp__echo__say",
      _meta: { is_mcp_tool_call: true },
      kind: "other",
    });
    const done = mine.find(
      (u) => u.sessionUpdate === "tool_call_update" && u.status === "completed",
    );
    expect(done).toMatchObject({ name: "mcp__echo__say" });
    expect(JSON.stringify(done.content ?? done.rawOutput)).toContain("echo: hello");
    await h.agent.request("session/close", { sessionId: created.sessionId });
  });

  it("leaves out pi's script tool when Code60's script server is passed", async () => {
    const harness = await createHarness();
    h = harness;
    h = await createHarness();
    const tools = async (name: string) => {
      const created = await harness.agent.request("session/new", {
        cwd: harness.dir,
        mcpServers: [{ name, command: process.execPath, args: [FIXTURE], env: [] }],
      });
      const listed = (await harness.agent.request("_code60/get_tools", {
        sessionId: created.sessionId,
      })) as { available: string[] };
      await harness.agent.request("session/close", { sessionId: created.sessionId });
      return listed.available;
    };
    const usual = await tools("echo");
    expect(usual).toContain("codemode");
    const scripted = await tools(CODE60_SCRIPT_SERVER);
    expect(scripted).not.toContain("codemode");
  });

  it("exits cleanly on SIGTERM", async ({ skip }) => {
    // POSIX-only: Windows has no SIGTERM to deliver; killing a child there ends it at once.
    skip(process.platform === "win32");
    const child = spawn(
      process.execPath,
      ["--import", "tsx", join(import.meta.dirname, "..", "..", "src", "commuter", "index.ts")],
      {
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } } })}\n`,
    );
    const first = await new Promise<string>((resolve) =>
      child.stdout.once("data", (d) => resolve(String(d))),
    );
    expect(JSON.parse(first.split("\n")[0]!)).toMatchObject({
      id: 1,
      result: { protocolVersion: 1 },
    });
    const started = Date.now();
    child.kill("SIGTERM");
    const code = await new Promise<number | null>((resolve) =>
      child.once("exit", (c) => resolve(c)),
    );
    expect(code).toBe(0);
    expect(Date.now() - started).toBeLessThan(5000);
  }, 15_000);
});
