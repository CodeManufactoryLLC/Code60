import { createHash } from "node:crypto";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { SessionUpdate, Stream } from "@agentclientprotocol/sdk";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  ACP_PROTOCOL_VERSIONS,
  AGENT_NOTICE_LIMITS,
  CODE_MODE_LIMITS,
  codeModeScriptKey,
  signInRequiredMessage,
} from "../contracts/index.js";
import { USER_ERROR_TEXT_BYTES } from "../platform/index.js";
import {
  ACP_PROTOCOL_VERSION,
  AcpError,
  AcpRestoreUnavailableError,
  forgetFinishedToolCall,
  mapUpdate,
  openSession,
  RAW_UPDATE_LIMIT,
  rawUpdate,
  restoreMethod,
  restoreSession,
  sessionRace,
  toToolKind,
} from "./acp-client.js";
import { TailBuffer } from "./process.js";
import type { AgentUpdate, PromptImage } from "./types.js";

describe("raw ACP updates", () => {
  const message = (text: string): SessionUpdate => ({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  });

  it("preserves fields not used by typed updates", () => {
    const update: SessionUpdate = {
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      title: "Read",
      kind: "read",
      rawInput: { path: "a.txt" },
      rawOutput: { text: "result" },
      locations: [{ path: "/work/a.txt", line: 2 }],
    };
    expect(JSON.parse(rawUpdate(update).payload)).toEqual(update);
  });

  it("keeps exactly 256 KiB without truncation and marks larger payloads", () => {
    const overhead = Buffer.byteLength(JSON.stringify(message("")));
    const exact = rawUpdate(message("x".repeat(RAW_UPDATE_LIMIT - overhead)));
    expect(exact.size).toBe(RAW_UPDATE_LIMIT);
    expect(Buffer.byteLength(exact.payload)).toBe(RAW_UPDATE_LIMIT);
    expect(exact.truncated).toBeUndefined();
    const large = rawUpdate(message("x".repeat(RAW_UPDATE_LIMIT)));
    expect(large.size).toBe(RAW_UPDATE_LIMIT + overhead);
    expect(Buffer.byteLength(large.payload)).toBe(RAW_UPDATE_LIMIT);
    expect(large.truncated).toBe(true);
  });

  it("clips incomplete UTF-8 code points without corrupting complete characters", () => {
    const prefix = JSON.stringify(message("")).indexOf('"}}');
    for (const character of ["é", "界", "😀"]) {
      const update = message(`${"x".repeat(RAW_UPDATE_LIMIT - prefix - 1)}${character}end`);
      const raw = rawUpdate(update);
      expect(raw.truncated).toBe(true);
      expect(raw.payload.endsWith("x")).toBe(true);
      expect(raw.payload).not.toContain("\uFFFD");
      expect(Buffer.byteLength(raw.payload)).toBeLessThanOrEqual(RAW_UPDATE_LIMIT);
      expect(raw.size).toBe(Buffer.byteLength(JSON.stringify(update)));
    }
    const literal = rawUpdate(message(`${"x".repeat(RAW_UPDATE_LIMIT - prefix - 3)}\uFFFDmore`));
    expect(literal.payload.endsWith("\uFFFD")).toBe(true);
  });
});

type Rpc = {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
};

function fakeAgent(
  capabilities: Record<string, unknown>,
  promptError?: string,
  authElicitation = false,
  protocolVersion = 1,
  authState = "unknown",
  /** Per-method answer: never respond, or respond with this JSON-RPC error. */
  answers: Record<string, "hang" | { code: number; message: string; data?: unknown }> = {},
) {
  const requests = new TransformStream<Rpc, Rpc>();
  const responses = new TransformStream<Rpc, Rpc>();
  const reader = requests.readable.getReader();
  const writer = responses.writable.getWriter();
  const seen: string[] = [];
  const received: Rpc[] = [];
  /** The client's answers to the agent's own requests, such as a permission request. */
  const replies: Rpc[] = [];
  const stream = {
    writable: requests.writable,
    readable: responses.readable,
  } as unknown as Stream;
  const serve = (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      if (value?.method === undefined) {
        if (value) replies.push(value);
        continue;
      }
      const request = value;
      const method = request.method as string;
      seen.push(method);
      received.push(request);
      if (method === "session/new" && authElicitation) {
        await writer.write({
          jsonrpc: "2.0",
          id: "login",
          method: "elicitation/create",
          params: {
            mode: "url",
            message: "PRIVATE-DEVICE-CODE",
            url: "https://app.factory.ai/cli-auth?code=PRIVATE-DEVICE-CODE",
            requestId: request.id,
            elicitationId: "device-login",
          },
        });
        continue;
      }
      if (method === "session/load") {
        await writer.write({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: "saved-session",
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "replayed history" },
            },
          },
        });
      }
      if (request.id === undefined) continue;
      const answer = answers[method];
      if (answer === "hang") continue;
      if (answer !== undefined) {
        await writer.write({ jsonrpc: "2.0", id: request.id, error: answer } as Rpc);
        continue;
      }
      if (method === "session/prompt" && promptError !== undefined) {
        await writer.write({
          jsonrpc: "2.0",
          id: request.id,
          error: { code: -32603, message: promptError },
        } as Rpc);
        continue;
      }
      const result =
        method === "initialize"
          ? { protocolVersion, agentCapabilities: capabilities }
          : method === "session/prompt"
            ? { stopReason: "end_turn" }
            : method === "session/new"
              ? { sessionId: "new-session" }
              : method === "auth/status"
                ? { state: authState }
                : {};
      await writer.write({ jsonrpc: "2.0", id: request.id, result });
    }
  })();
  return {
    stream,
    seen,
    received,
    replies,
    async finishPrompt(stopReason: "refusal" | "end_turn" | "cancelled") {
      const id = received.findLast((request) => request.method === "session/prompt")?.id;
      if (id === undefined) throw new Error("Missing prompt");
      await writer.write({ jsonrpc: "2.0", id, result: { stopReason } });
    },
    async toolUpdate(update: SessionUpdate) {
      await writer.write({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "new-session", update },
      });
    },
    async requestPermission(id: number, params: Record<string, unknown>) {
      await writer.write({
        jsonrpc: "2.0",
        id,
        method: "session/request_permission",
        params: { sessionId: "new-session", ...params },
      });
    },
    async update(text: string) {
      await writer.write({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "saved-session",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text },
          },
        },
      });
    },
    close() {
      void writer.close().catch(() => {});
      void reader.cancel().catch(() => {});
    },
    serve,
  };
}

describe("MCP tool attribution", () => {
  const call = (extra: Record<string, unknown> = {}): SessionUpdate => ({
    sessionUpdate: "tool_call",
    toolCallId: "m1",
    title: "Provider title",
    ...extra,
  });

  // Claude ACP emits these fields in src/tool-calls/renderer.ts:
  // https://github.com/agentclientprotocol/claude-agent-acp
  it.each([
    [{ name: "mcp__playwright__browser_snapshot" }, { server: "playwright" }],
    [{ _meta: { claudeCode: { toolName: "mcp__context7__query-docs" } } }, { server: "context7" }],
    [
      { _meta: { jetbrains: { air: { mcp: { server: "docs", tool: "query" } } } } },
      { server: "docs" },
    ],
    [{ _meta: { is_mcp_tool_call: true } }, {}],
    [{ _meta: { is_mcp_tool_call: true, server: "not-a-supported-field" } }, {}],
    [{ name: "mcp__https://private.invalid/token__query" }, {}],
  ])("normalizes documented metadata %#", (extra, expected) => {
    expect(mapUpdate(call(extra), new Map())).toMatchObject({ mcp: expected });
  });

  it.each([
    { title: "mcp__context7__query-docs", kind: "fetch" },
    { rawInput: { server: "playwright", name: "mcp__playwright__browser_snapshot" } },
    { _meta: { claudeCode: "mcp__context7__query-docs" } },
    { _meta: { is_mcp_tool_call: "true", server: "context7" } },
    { name: "mcp__context7__" },
    { name: 123 },
  ])("does not infer MCP from titles, arguments or malformed metadata %#", (extra) => {
    expect(mapUpdate(call(extra), new Map())).not.toHaveProperty("mcp");
  });

  it("merges partial updates independently and allows corrected programmatic names", () => {
    const calls = new Map();
    mapUpdate(call({ name: "mcp__context7__query-docs" }), calls);
    mapUpdate(call({ toolCallId: "native", name: "Read" }), calls);
    const update = { sessionUpdate: "tool_call_update" as const, toolCallId: "m1" };
    expect(mapUpdate({ ...update, status: "completed" }, calls)).toMatchObject({
      mcp: { server: "context7" },
      status: "completed",
    });
    expect(mapUpdate({ ...update, toolCallId: "native", status: "completed" }, calls)?.type).toBe(
      "toolCall",
    );
    expect(calls.get("native").mcp).toBeUndefined();
    expect(mapUpdate({ ...update, name: "Read" }, calls)).not.toHaveProperty("mcp");
    expect(mapUpdate({ ...update, status: "completed" }, calls)?.type).toBe("toolCall");
    expect(calls.get("m1").mcp).toBeUndefined();
  });

  it("carries structured attribution through the real ACP transport", async () => {
    const agent = fakeAgent({});
    const session = await openSession(agent.stream, { cwd: "/work", agentName: "fake" });
    const updates: AgentUpdate[] = [];
    session.onUpdate((update) => updates.push(update));
    try {
      await agent.toolUpdate(
        call({
          _meta: { claudeCode: { toolName: "mcp__context7__query-docs" } },
          rawInput: { apiKey: "not-for-normalized-events" },
        }),
      );
      await agent.toolUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: "m1",
        status: "completed",
      });
      await expect
        .poll(() => updates.filter((update) => update.type === "toolCall").length)
        .toBe(2);
      const tools = updates.filter((update) => update.type === "toolCall");
      expect(tools.map((update) => update.mcp)).toEqual([
        { server: "context7" },
        { server: "context7" },
      ]);
      expect(JSON.stringify(tools)).not.toContain("not-for-normalized-events");
    } finally {
      session.close();
      agent.close();
    }
  });

  it("extracts structured MCP server and tool names onto permission requests without trusting titles", async () => {
    const agent = fakeAgent({});
    const session = await openSession(agent.stream, { cwd: "/work", agentName: "fake" });
    const requests: Array<{
      toolCallId: string;
      mcp: { server?: string; tool?: string } | undefined;
    }> = [];
    const updates: AgentUpdate[] = [];
    session.onUpdate((update) => updates.push(update));
    session.onPermission(async (request) => {
      requests.push({ toolCallId: request.toolCallId, mcp: request.mcp });
      return "deny";
    });
    try {
      await agent.toolUpdate(
        call({
          toolCallId: "cb-1",
          name: "mcp__code60-code__code60_search_codebase",
        }),
      );
      await agent.requestPermission(101, {
        toolCall: { toolCallId: "cb-1", title: "Search codebase", kind: "search" },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      });
      await agent.requestPermission(102, {
        toolCall: {
          toolCallId: "spoof-1",
          title: "mcp__code60-code__code60_search_codebase",
          kind: "execute",
        },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      });
      const rawInput = {
        server: "review-files-123",
        tool: "read_file",
        arguments: { path: "change.diff" },
      };
      for (const [index, extra] of [
        { _meta: { is_mcp_tool_call: true }, rawInput },
        { rawInput },
        { _meta: { is_mcp_tool_call: true }, rawInput: { arguments: rawInput } },
      ].entries()) {
        const toolCallId = "review-" + index;
        await agent.toolUpdate(call({ toolCallId, ...extra }));
        await agent.requestPermission(103 + index, {
          toolCall: { toolCallId, kind: "execute", status: "pending" },
          options: [{ optionId: "deny", name: "Deny", kind: "reject_once" }],
        });
      }
      await expect.poll(() => requests.length).toBe(5);
      expect(requests.slice(2)).toEqual([
        { toolCallId: "review-0", mcp: { server: "review-files-123", tool: "read_file" } },
        { toolCallId: "review-1", mcp: undefined },
        { toolCallId: "review-2", mcp: undefined },
      ]);
      expect(requests[0]).toEqual({
        toolCallId: "cb-1",
        mcp: { server: "code60-code", tool: "code60_search_codebase" },
      });
      expect(requests[1]).toEqual({
        toolCallId: "spoof-1",
        mcp: undefined,
      });
      const toolEvent = updates.find((u) => u.type === "toolCall");
      expect(toolEvent?.type === "toolCall" && toolEvent.mcp).toEqual({ server: "code60-code" });
    } finally {
      session.close();
      agent.close();
    }
  });

  // Antigravity CLI 1.6.4 (`agy acp`), captured 2026-12-27 and scrubbed: call ids are replaced and
  // nothing else is changed. It sends no `_meta` on a tool call. `args` repeats `rawInput`.
  const agyLazy = {
    name: "call_mcp_tool",
    args: { Arguments: { a: 2, b: 3 }, ServerName: "scratch", ToolName: "add_numbers" },
    status: "in_progress",
    kind: "execute",
    title: "MCP Tool add_numbers",
    rawInput: { Arguments: { a: 2, b: 3 }, ServerName: "scratch", ToolName: "add_numbers" },
  };
  const agyLazyCode60 = {
    name: "call_mcp_tool",
    args: { Arguments: {}, ServerName: "code60", ToolName: "code60_list_agents" },
    status: "pending",
    kind: "execute",
    title: "MCP Tool code60_list_agents",
    rawInput: { Arguments: {}, ServerName: "code60", ToolName: "code60_list_agents" },
  };
  const agyEager = {
    name: "mcp_code60_code60_get_context",
    args: { toolSummary: "Get code60 context" },
    status: "in_progress",
    kind: "other",
    title: "Run mcp_code60_code60_get_context",
    rawInput: { toolSummary: "Get code60 context" },
  };
  // The server was configured as `scratch_three`: the name alone cannot say where it ends.
  const agyEagerUnderscore = {
    name: "mcp_scratch_three_fixed_word",
    args: { toolSummary: "Call scratch_three fixed_word" },
    status: "in_progress",
    kind: "other",
    title: "Run mcp_scratch_three_fixed_word",
    rawInput: { toolSummary: "Call scratch_three fixed_word" },
  };
  const agyNative = {
    name: "run_command",
    args: {
      CommandLine: "ls -la",
      WaitMsBeforeAsync: 5000,
      toolSummary: "List current directory files",
    },
    status: "in_progress",
    kind: "execute",
    title: "ls -la",
    rawInput: {
      CommandLine: "ls -la",
      WaitMsBeforeAsync: 5000,
      toolSummary: "List current directory files",
    },
  };
  const agyOptions = [
    { optionId: "allow", name: "Allow", kind: "allow_once" as const },
    { optionId: "deny", name: "Deny", kind: "reject_once" as const },
  ];

  const agy = (update: SessionUpdate, calls = new Map()) =>
    mapUpdate(update, calls, new Map(), "antigravity");

  it("names the server of an Antigravity lazy MCP call from its envelope", () => {
    const calls = new Map();
    expect(agy(call({ toolCallId: "agy-1", ...agyLazy }), calls)).toMatchObject({
      mcp: { server: "scratch" },
    });
    const completed = agy(
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "agy-1",
        ...agyLazy,
        status: "completed",
        rawOutput: "5",
        content: [{ type: "content", content: { type: "text", text: "5" } }],
      } as SessionUpdate,
      calls,
    );
    expect(completed).toMatchObject({ status: "completed", mcp: { server: "scratch" } });
    expect(calls.get("agy-1")).toMatchObject({
      mcp: { server: "scratch" },
      mcpTool: "add_numbers",
    });
  });

  it.each([agyEager, agyEagerUnderscore])(
    "marks an Antigravity eager MCP call without guessing where its server name ends %#",
    (eager) => {
      const calls = new Map();
      const started = agy(call({ toolCallId: "agy-2", ...eager }), calls);
      expect(started).toHaveProperty("mcp", {});
      const update = agy(
        {
          sessionUpdate: "tool_call_update",
          toolCallId: "agy-2",
          ...eager,
          status: "pending",
        } as SessionUpdate,
        calls,
      );
      expect(update).toHaveProperty("mcp", {});
      expect(calls.get("agy-2")).not.toHaveProperty("mcpTool");
    },
  );

  it.each([
    agyNative,
    // A built-in tool whose title and argument name an MCP tool file.
    {
      name: "read_file",
      kind: "read",
      title: "File ../mcp/scratch/add_numbers.json",
      rawInput: { Path: "/work/mcp/scratch/add_numbers.json" },
    },
    // Another tool carrying the same argument names, and a title alone.
    { name: "run_command", title: agyLazy.title, rawInput: agyLazy.rawInput },
    { title: agyLazy.title, rawInput: agyLazy.rawInput },
    { title: agyEager.title, rawInput: agyEager.rawInput },
    { name: "run_command", title: agyEager.title },
    // Not the convention: no tool part, or Claude's form left unfinished.
    { name: "mcp_" },
    { name: "mcp_scratch" },
    { name: "mcp__scratch_fixed_word" },
    { name: "call_mcp_tools", rawInput: agyLazy.rawInput },
  ])("does not attribute Antigravity look-alikes %#", (extra) => {
    expect(agy(call(extra))).not.toHaveProperty("mcp");
  });

  it.each([
    // The names sit inside the called tool's own arguments, which are never read.
    { Arguments: { ServerName: "scratch", ToolName: "add_numbers" } },
    { ServerName: "scratch", ToolName: "add_numbers" },
    { Arguments: {}, ServerName: "https://private.invalid/token", ToolName: "add_numbers" },
    { Arguments: {}, ServerName: 7, ToolName: "add_numbers" },
  ])(
    "leaves the server unknown when an Antigravity lazy call has no usable envelope %#",
    (rawInput) => {
      expect(agy(call({ name: "call_mcp_tool", rawInput }))).toHaveProperty("mcp", {});
    },
  );

  it("carries Antigravity MCP attribution onto permission requests", async () => {
    const agent = fakeAgent({});
    const session = await openSession(agent.stream, { cwd: "/work", agentName: "antigravity" });
    const requests: Array<{
      toolCallId: string;
      mcp: { server?: string; tool?: string } | undefined;
    }> = [];
    session.onPermission(async (request) => {
      requests.push({ toolCallId: request.toolCallId, mcp: request.mcp });
      return "deny";
    });
    try {
      const cases = [
        ["agy-lazy", agyLazyCode60],
        ["agy-eager", { ...agyEager, status: "pending" }],
        ["agy-native", { ...agyNative, status: "pending" }],
      ] as const;
      for (const [index, [toolCallId, payload]] of cases.entries()) {
        await agent.toolUpdate(call({ toolCallId, ...payload }));
        await agent.requestPermission(201 + index, {
          toolCall: { sessionUpdate: "tool_call", toolCallId, ...payload },
          options: agyOptions,
        });
      }
      await expect.poll(() => requests.length).toBe(3);
      expect(requests).toEqual([
        { toolCallId: "agy-lazy", mcp: { server: "code60", tool: "code60_list_agents" } },
        // An eager call is known to be MCP, but its name does not say which server or tool.
        { toolCallId: "agy-eager", mcp: undefined },
        { toolCallId: "agy-native", mcp: undefined },
      ]);
    } finally {
      session.close();
      agent.close();
    }
  });
  it.each([undefined, "claude", "codex", "fake"])(
    "reads the Antigravity forms only in an Antigravity session (%s)",
    (provider) => {
      for (const payload of [agyLazy, agyLazyCode60, agyEager, agyEagerUnderscore]) {
        const calls = new Map();
        const started = mapUpdate(
          call({ toolCallId: "other-1", ...payload }),
          calls,
          new Map(),
          provider,
        );
        expect(started).not.toHaveProperty("mcp");
        const update = mapUpdate(
          { sessionUpdate: "tool_call_update", toolCallId: "other-1", ...payload } as SessionUpdate,
          calls,
          new Map(),
          provider,
        );
        expect(update).not.toHaveProperty("mcp");
        expect(calls.get("other-1")).not.toHaveProperty("mcpTool");
      }
    },
  );

  it("keeps the other providers' forms in an Antigravity session", () => {
    expect(agy(call({ name: "mcp__playwright__browser_snapshot" }))).toMatchObject({
      mcp: { server: "playwright" },
    });
    expect(
      agy(
        call({
          _meta: { is_mcp_tool_call: true },
          rawInput: { server: "docs", tool: "query", arguments: {} },
        }),
      ),
    ).toMatchObject({ mcp: { server: "docs" } });
    expect(
      agy(call({ _meta: { jetbrains: { air: { mcp: { server: "docs", tool: "query" } } } } })),
    ).toMatchObject({ mcp: { server: "docs" } });
  });

  it("gives another provider's session no attribution for the Antigravity forms on a permission request", async () => {
    const agent = fakeAgent({});
    const session = await openSession(agent.stream, { cwd: "/work", agentName: "fake" });
    const requests: Array<{ toolCallId: string; mcp: unknown }> = [];
    const updates: AgentUpdate[] = [];
    session.onUpdate((update) => updates.push(update));
    session.onPermission(async (request) => {
      requests.push({ toolCallId: request.toolCallId, mcp: request.mcp });
      return "deny";
    });
    try {
      const cases = [
        ["other-lazy", agyLazyCode60],
        ["other-eager", { ...agyEager, status: "pending" }],
      ] as const;
      for (const [index, [toolCallId, payload]] of cases.entries()) {
        await agent.toolUpdate(call({ toolCallId, ...payload }));
        await agent.requestPermission(301 + index, {
          toolCall: { sessionUpdate: "tool_call", toolCallId, ...payload },
          options: agyOptions,
        });
      }
      await expect.poll(() => requests.length).toBe(2);
      expect(requests).toEqual([
        { toolCallId: "other-lazy", mcp: undefined },
        { toolCallId: "other-eager", mcp: undefined },
      ]);
      for (const update of updates)
        if (update.type === "toolCall") expect(update).not.toHaveProperty("mcp");
    } finally {
      session.close();
      agent.close();
    }
  });

  it("keeps a lazy call's server when a later update names the tool without its envelope", () => {
    const calls = new Map();
    agy(call({ toolCallId: "agy-3", ...agyLazy }), calls);
    const { rawInput: _input, args: _args, ...bare } = agyLazy;
    const update = agy(
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "agy-3",
        ...bare,
        status: "completed",
      } as SessionUpdate,
      calls,
    );
    expect(update).toMatchObject({ status: "completed", mcp: { server: "scratch" } });
    expect(calls.get("agy-3")).toMatchObject({
      mcp: { server: "scratch" },
      mcpTool: "add_numbers",
    });
    // With no earlier envelope the call is still an MCP call, of an unknown server.
    expect(agy(call({ toolCallId: "agy-4", ...bare }))).toHaveProperty("mcp", {});
  });

  it("keeps a lazy call's server and tool on a permission request without its envelope", async () => {
    const agent = fakeAgent({});
    const session = await openSession(agent.stream, { cwd: "/work", agentName: "antigravity" });
    const requests: Array<{ toolCallId: string; mcp: unknown }> = [];
    session.onPermission(async (request) => {
      requests.push({ toolCallId: request.toolCallId, mcp: request.mcp });
      return "deny";
    });
    try {
      await agent.toolUpdate(call({ toolCallId: "agy-5", ...agyLazyCode60 }));
      const { rawInput: _input, args: _args, ...bare } = agyLazyCode60;
      await agent.requestPermission(401, {
        toolCall: { sessionUpdate: "tool_call", toolCallId: "agy-5", ...bare },
        options: agyOptions,
      });
      await expect.poll(() => requests.length).toBe(1);
      expect(requests).toEqual([
        { toolCallId: "agy-5", mcp: { server: "code60", tool: "code60_list_agents" } },
      ]);
    } finally {
      session.close();
      agent.close();
    }
  });
});

describe("session notices", () => {
  const notice = (extra: Record<string, unknown>): SessionUpdate =>
    ({ sessionUpdate: "notice", severity: "warning", title: "Budget", ...extra }) as SessionUpdate;

  it("maps a notice to its own update, never to message text", () => {
    expect(mapUpdate(notice({ description: "Context is 90% full" }), new Map())).toEqual({
      type: "notice",
      severity: "warning",
      title: "Budget",
      description: "Context is 90% full",
    });
  });

  it("reads an unknown severity as info and drops a notice without a title", () => {
    expect(mapUpdate(notice({ severity: "critical" }), new Map())).toMatchObject({
      severity: "info",
    });
    expect(mapUpdate(notice({ title: "  " }), new Map())).toBeUndefined();
    expect(mapUpdate(notice({ description: null }), new Map())).not.toHaveProperty("description");
  });

  it("clips untrusted notice text and keeps markup as plain text", () => {
    const mapped = mapUpdate(
      notice({
        title: `<img src=x onerror=alert(1)>${"t".repeat(AGENT_NOTICE_LIMITS.title)}`,
        description: "d".repeat(AGENT_NOTICE_LIMITS.description + 10),
      }),
      new Map(),
    );
    expect(mapped).toMatchObject({ type: "notice" });
    if (mapped?.type !== "notice") return;
    expect(mapped.title.startsWith("<img src=x onerror=alert(1)>")).toBe(true);
    expect(mapped.title).toHaveLength(AGENT_NOTICE_LIMITS.title);
    expect(mapped.description).toHaveLength(AGENT_NOTICE_LIMITS.description);
  });
});

describe("context compaction", () => {
  const update = (extra: Record<string, unknown>): SessionUpdate =>
    ({ sessionUpdate: "compaction_update", compactionId: "c1", ...extra }) as SessionUpdate;
  const chunk = (text: string, compactionId = "c1"): SessionUpdate => ({
    sessionUpdate: "compaction_summary_chunk",
    compactionId,
    content: { type: "text", text },
  });

  it("follows a compaction from in progress to completed with its summary", () => {
    const compactions = new Map();
    expect(mapUpdate(update({ status: "in_progress" }), new Map(), compactions)).toEqual({
      type: "compaction",
      compactionId: "c1",
      status: "in_progress",
    });
    // Chunks extend the summary quietly; the next status carries it.
    expect(mapUpdate(chunk("first "), new Map(), compactions)).toBeUndefined();
    expect(mapUpdate(chunk("second"), new Map(), compactions)).toBeUndefined();
    expect(mapUpdate(update({ status: "completed" }), new Map(), compactions)).toEqual({
      type: "compaction",
      compactionId: "c1",
      status: "completed",
      summary: "first second",
    });
  });

  it("applies summary and error as patches", () => {
    const compactions = new Map();
    mapUpdate(
      update({ status: "in_progress", summary: [{ type: "text", text: "draft" }] }),
      new Map(),
      compactions,
    );
    expect(
      mapUpdate(update({ status: "failed", error: "model refused" }), new Map(), compactions),
    ).toEqual({
      type: "compaction",
      compactionId: "c1",
      status: "failed",
      summary: "draft",
      error: "model refused",
    });
    expect(
      mapUpdate(update({ status: "failed", summary: null, error: null }), new Map(), compactions),
    ).toEqual({ type: "compaction", compactionId: "c1", status: "failed" });
  });

  it("starts an in-progress compaction from a first-seen summary chunk", () => {
    expect(mapUpdate(chunk("hello", "c2"), new Map(), new Map())).toEqual({
      type: "compaction",
      compactionId: "c2",
      status: "in_progress",
      summary: "hello",
    });
  });

  it("reads an unknown status as in progress", () => {
    expect(mapUpdate(update({ status: "paused" }), new Map(), new Map())).toMatchObject({
      status: "in_progress",
    });
  });

  it("delivers notices and compactions through the real ACP transport", async () => {
    const agent = fakeAgent({});
    const session = await openSession(agent.stream, { cwd: "/work", agentName: "fake" });
    const updates: AgentUpdate[] = [];
    session.onUpdate((update) => updates.push(update));
    try {
      await agent.toolUpdate({
        sessionUpdate: "notice",
        severity: "error",
        title: "Out of credit",
      });
      await agent.toolUpdate({
        sessionUpdate: "compaction_update",
        compactionId: "c1",
        status: "completed",
      });
      await expect
        .poll(() => updates.filter((entry) => entry.type !== "acp").map((entry) => entry.type))
        .toEqual(["notice", "compaction"]);
      expect(updates.some((entry) => entry.type === "message")).toBe(false);
    } finally {
      session.close();
      agent.close();
    }
  });
});

/** A full garbage collection, or undefined where this runtime cannot enable one. */
const collectGarbage = (() => {
  try {
    setFlagsFromString("--expose-gc");
    const gc: unknown = runInNewContext("gc");
    return typeof gc === "function" ? (gc as () => void) : undefined;
  } catch {
    return undefined;
  }
})();

describe("sessionRace", () => {
  it.skipIf(!collectGarbage)(
    "keeps no settled call's result reachable while the session lasts (#685)",
    async () => {
      const gc = collectGarbage as () => void;
      const race = sessionRace([new Promise<never>(() => {}), new Promise<never>(() => {})]);
      const results: WeakRef<object>[] = [];
      // Each call runs in its own frame, so only the race could keep its result.
      const answer = async () => {
        const result = { payload: "x".repeat(1024) };
        results.push(new WeakRef(result));
        return (await race(Promise.resolve(result))) === result;
      };
      let answered = 0;
      for (let index = 0; index < 20; index++) if (await answer()) answered++;
      expect(answered).toBe(20);
      await expect(race(Promise.reject(new Error("refused")))).rejects.toThrow("refused");
      await vi.waitFor(() => {
        gc();
        expect(results.filter((result) => result.deref() !== undefined)).toHaveLength(0);
      });
    },
  );

  it("fails waiting and later calls with the first end", async () => {
    let end: (error: Error) => void = () => {};
    const ends = [
      new Promise<never>((_, reject) => {
        end = reject;
      }),
      new Promise<never>(() => {}),
    ];
    const race = sessionRace(ends);
    const waiting = race(new Promise(() => {}));
    end(new Error("closed"));
    await expect(waiting).rejects.toThrow("closed");
    await expect(race(new Promise(() => {}))).rejects.toThrow("closed");
  });
});

describe("TailBuffer", () => {
  it("keeps only the last bytes", () => {
    const tail = new TailBuffer(5);
    tail.push(Buffer.from("abc"));
    tail.push(Buffer.from("defg"));
    expect(tail.toString()).toBe("cdefg");
    tail.push(Buffer.from("123456"));
    expect(tail.toString()).toBe("23456");
  });
});

describe("toToolKind", () => {
  it("accepts known kinds, including switch_mode, and maps anything else to other", () => {
    expect(toToolKind("execute")).toBe("execute");
    expect(toToolKind("switch_mode")).toBe("switch_mode");
    expect(toToolKind("teleport")).toBe("other");
    expect(toToolKind(undefined)).toBe("other");
  });
});

describe("ACP provider errors", () => {
  it("names a too-long working folder without echoing the provider's private path", async () => {
    const privatePath = "/Users/someone/private/customer-project";
    const agent = fakeAgent({}, `ENAMETOOLONG: name too long, mkdir '${privatePath}'`);
    const session = await openSession(agent.stream, { cwd: "/work", agentName: "fake" });
    try {
      const failure = await session.prompt("anything").then(
        () => undefined,
        (error: Error) => error,
      );
      expect(failure?.message).toBe(
        "agent 'fake' could not use this working folder because its path is too long; move the project or Code60's data folder to a shorter path",
      );
      expect(failure?.message).not.toContain(privatePath);
      expect(failure?.message).not.toContain("ENAMETOOLONG");
    } finally {
      session.close();
      agent.close();
    }
  });
});

describe("ACP provider error text for the person", () => {
  it("keeps the fixed message and carries the provider's words redacted and bounded apart", async () => {
    const token = ["sk-ant-api03", "Ab9x".repeat(8)].join("-");
    const words = `Overloaded: the model is at capacity, retry later. api_key=${token} ${"x".repeat(4000)}`;
    const agent = fakeAgent({}, words);
    const session = await openSession(agent.stream, { cwd: "/work", agentName: "fake" });
    try {
      const failure = await session.prompt("anything").then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(AcpError);
      const error = failure as AcpError;
      // What runs, orchestrators and agents read stays fixed.
      expect(error.message).toBe(
        "ACP request failed; check the agent's connection and configuration",
      );
      expect(error.detail).toContain("Overloaded: the model is at capacity, retry later.");
      expect(error.detail).not.toContain(token);
      expect(Buffer.byteLength(error.detail ?? "")).toBeLessThanOrEqual(USER_ERROR_TEXT_BYTES);
    } finally {
      session.close();
      agent.close();
    }
  });
});

describe("ACP usage limits", () => {
  type Refusal = { code: number; message: string; data?: unknown };
  const refused = async (agentName: string, refusal: Refusal, images?: PromptImage[]) => {
    const agent = fakeAgent(
      { promptCapabilities: { image: true } },
      undefined,
      false,
      1,
      "unknown",
      { "session/prompt": refusal },
    );
    const session = await openSession(agent.stream, { cwd: "/work", agentName });
    try {
      const failure = await session.prompt("anything", images).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(AcpError);
      return failure as AcpError;
    } finally {
      session.close();
      agent.close();
    }
  };
  const noReset = "Try again when the limit resets, or use another provider.";
  const codex = (message: string): Refusal => ({
    code: -32603,
    message: "Internal error",
    data: { message, codexErrorInfo: "usageLimitExceeded" },
  });

  it("recognizes Claude's structured rate limit after a successful session start", async () => {
    const error = await refused("claude", {
      code: -32603,
      message: "You've hit your weekly limit",
      data: { errorKind: "rate_limit" },
    });
    expect(error.usageLimited).toBe(true);
    expect(error.message).toBe(`Claude has hit a usage limit. ${noReset}`);
  });

  it("tells Kiro's used-up allowance from a sign-in failure with the same code", async () => {
    const error = await refused("kiro", {
      code: -32000,
      message: "You've reached your monthly usage limit. Upgrade your plan.",
      data: { errorType: "UsageLimitReachedError", actions: ["upgradePlan"] },
    });
    expect(error.message).toBe(`Kiro has hit a usage limit. ${noReset}`);
    expect(error.authRequired).toBe(false);
    expect(error.detail).toContain("monthly usage limit");
  });

  it.each(["Dec 26th, 2026 2:58 PM", "2:58 PM"])("gives Codex's reset time %s", async (time) => {
    const error = await refused(
      "codex",
      codex(`You've hit your usage limit. Upgrade or try again at ${time}.`),
    );
    expect(error.message).toBe(
      `Codex has hit a usage limit. Try again after ${time}, or use another provider.`,
    );
    expect(error.authRequired).toBe(false);
  });

  it("keeps any other provider text out of the message and redacts the detail", async () => {
    const token = ["sk-ant-api03", "Ab9x".repeat(8)].join("-");
    const error = await refused(
      "codex",
      codex(`You've hit your usage limit, try again at PRIVATE place. api_key=${token}`),
    );
    expect(error.message).toBe(`Codex has hit a usage limit. ${noReset}`);
    expect(error.detail).toContain("PRIVATE place");
    expect(error.detail).not.toContain(token);
  });

  it("names Droid's limit", async () => {
    const error = await refused("droid", {
      code: -32603,
      message: "Your ChatGPT plan has reached its usage limit",
      data: { reason: "model_request_rejected" },
    });
    expect(error.message).toBe(`Droid has hit a usage limit. ${noReset}`);
  });

  it("withholds the provider's words on an image turn", async () => {
    const image = { mimeType: "image/png", data: "aGVsbG8gd29ybGQ=" } as PromptImage;
    const error = await refused("codex", codex("You've hit your usage limit."), [image]);
    expect(error.message).toBe(`Codex has hit a usage limit. ${noReset}`);
    expect(error.detail).toBeUndefined();
  });

  it("still reports a real -32000 refusal as sign-in", async () => {
    const error = await refused("kiro", { code: -32000, message: "Authentication required" });
    expect(error.message).toBe(signInRequiredMessage("kiro"));
    expect(error.authRequired).toBe(true);
  });

  it("does not read a limit into text without the provider's own mark", async () => {
    const error = await refused("droid", {
      code: -32603,
      message: "could not run: explain why my usage limit was reached",
    });
    expect(error.message).toBe(
      "ACP request failed; check the agent's connection and configuration",
    );
  });
});

describe("ACP session restoration", () => {
  it("does not echo provider errors containing private prompts into operational failures", async () => {
    const privatePrompt = "a private task with sensitive repository content";
    const agent = fakeAgent({}, privatePrompt);
    const session = await openSession(agent.stream, { cwd: "/work", agentName: "fake" });
    try {
      await expect(session.prompt(privatePrompt)).rejects.toThrow(
        "ACP request failed; check the agent's connection and configuration",
      );
    } finally {
      session.close();
      agent.close();
    }
  });

  it("advertises the SDK protocol version and the supplied Code60 client version", async () => {
    const agent = fakeAgent({});
    const session = await openSession(agent.stream, {
      cwd: "/work",
      agentName: "fake",
      clientVersion: "0.2.3-test",
    });
    expect(agent.received.find((request) => request.method === "initialize")?.params).toMatchObject(
      {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientInfo: { name: "code60", version: "0.2.3-test" },
        clientCapabilities: { session: { notices: {}, compaction: {} } },
      },
    );
    session.close();
    agent.close();
  });

  it("requests the highest ACP protocol version Code60 supports", () => {
    expect(ACP_PROTOCOL_VERSION).toBe(Math.max(...ACP_PROTOCOL_VERSIONS));
  });

  it("rejects an agent that answers with an unsupported ACP protocol version", async () => {
    const agent = fakeAgent({}, undefined, false, 2);
    try {
      await expect(openSession(agent.stream, { cwd: "/work", agentName: "fake" })).rejects.toThrow(
        "agent 'fake' answered ACP protocol version 2; Code60 supports 1. Update Code60 or use a provider release that supports ACP v1.",
      );
      expect(agent.seen).toEqual(["initialize"]);
    } finally {
      agent.close();
    }
  });

  it("passes client-provided MCP servers to new sessions and restoration", async () => {
    const mcpServers = [
      {
        name: "code60",
        command: "/node",
        args: ["/code60/mcp-server.js"],
        env: [{ name: "CODE60_TEST", value: "example" }],
      },
    ] as const;
    const fresh = fakeAgent({});
    const session = await openSession(fresh.stream, {
      cwd: "/work",
      agentName: "fake",
      mcpServers,
    });
    expect(session.sessionId).toBe("new-session");
    expect(fresh.received.find((request) => request.method === "session/new")?.params).toEqual({
      cwd: "/work",
      mcpServers,
    });
    session.close();
    fresh.close();
    for (const [capabilities, method] of [
      [{ sessionCapabilities: { resume: {} } }, "session/resume"],
      [{ loadSession: true }, "session/load"],
    ] as const) {
      const fake = fakeAgent(capabilities);
      const restored = await restoreSession(fake.stream, {
        cwd: "/work",
        agentName: "fake",
        sessionId: "saved-session",
        mcpServers,
      });
      expect(fake.received.find((request) => request.method === method)?.params).toMatchObject({
        mcpServers,
      });
      restored.close();
      fake.close();
    }
  });

  it.each(["new", "load", "resume"] as const)(
    "sends exact MCP wire definitions through session/%s",
    async (method) => {
      const mcpServers = [
        {
          type: "stdio",
          name: "local",
          command: "node",
          args: ["/server.js"],
          env: [{ name: "TOKEN", value: "example" }],
        },
        {
          type: "http",
          name: "remote",
          url: "https://example.com/mcp",
          headers: [{ name: "Authorization", value: "Bearer example" }],
        },
        { type: "sse", name: "legacy", url: "http://localhost/sse", headers: [] },
      ] as const;
      const agent = fakeAgent({
        mcpCapabilities: { http: true, sse: true },
        loadSession: method === "load",
        ...(method === "resume" ? { sessionCapabilities: { resume: {} } } : {}),
      });
      const options = { cwd: "/work", agentName: "fake", mcpServers };
      const session =
        method === "new"
          ? await openSession(agent.stream, options)
          : await restoreSession(agent.stream, { ...options, sessionId: "saved-session" });
      try {
        expect(
          agent.received.find((request) => request.method === `session/${method}`)?.params,
        ).toEqual({
          cwd: "/work",
          ...(method === "new" ? {} : { sessionId: "saved-session" }),
          mcpServers: [
            {
              name: "local",
              command: "node",
              args: ["/server.js"],
              env: [{ name: "TOKEN", value: "example" }],
            },
            {
              type: "http",
              name: "remote",
              url: "https://example.com/mcp",
              headers: [{ name: "Authorization", value: "Bearer example" }],
            },
            { type: "sse", name: "legacy", url: "http://localhost/sse", headers: [] },
          ],
        });
      } finally {
        session.close();
        agent.close();
      }
    },
  );

  it.each(["http", "sse"] as const)(
    "rejects unadvertised %s before new/load/resume",
    async (type) => {
      for (const capabilities of [
        {},
        { mcpCapabilities: { [type]: false } },
        { mcpCapabilities: { [type === "http" ? "sse" : "http"]: true } },
      ]) {
        for (const method of ["new", "load", "resume"]) {
          const agent = fakeAgent({
            ...capabilities,
            loadSession: method === "load",
            ...(method === "resume" ? { sessionCapabilities: { resume: {} } } : {}),
          });
          const options = {
            cwd: "/work",
            agentName: "fake",
            mcpServers: [
              {
                type,
                name: "tools",
                url: "https://example.com/private",
                headers: [{ name: "Authorization", value: "secret" }],
              },
            ],
          };
          await expect(
            method === "new"
              ? openSession(agent.stream, options)
              : restoreSession(agent.stream, { ...options, sessionId: "saved-session" }),
          ).rejects.toThrow(`does not advertise support for ${type.toUpperCase()} MCP servers`);
          expect(agent.seen).toEqual(["initialize"]);
          agent.close();
          await agent.serve;
        }
      }
    },
  );

  it("prefers resume, then load, and detects unsupported agents", () => {
    expect(restoreMethod({ loadSession: true, sessionCapabilities: { resume: {} } })).toBe(
      "resume",
    );
    expect(restoreMethod({ loadSession: true })).toBe("load");
    expect(restoreMethod({})).toBeUndefined();
  });

  it("restores via session/resume without creating a new session", async () => {
    const agent = fakeAgent({ sessionCapabilities: { resume: {} } });
    const session = await restoreSession(agent.stream, {
      cwd: "/worktree/run-1",
      agentName: "claude",
      sessionId: "saved-session",
    });
    const updates: string[] = [];
    session.onUpdate((update) => {
      if (update.type === "message") updates.push(update.text);
    });
    await agent.update("new activity");
    expect(session.sessionId).toBe("saved-session");
    expect(agent.seen).toContain("session/resume");
    expect(agent.seen).not.toContain("session/new");
    expect(updates).toEqual(["new activity"]);
    await session.prompt("only when explicitly asked");
    session.close();
    agent.close();
  });

  it("suppresses transcript replay from session/load but forwards new updates", async () => {
    const agent = fakeAgent({ loadSession: true });
    const session = await restoreSession(agent.stream, {
      cwd: "/worktree/run-1",
      agentName: "claude",
      sessionId: "saved-session",
    });
    const updates: AgentUpdate[] = [];
    session.onUpdate((update) => updates.push(update));
    await agent.update("new activity");
    expect(agent.seen).toContain("session/load");
    expect(agent.seen).not.toContain("session/new");
    expect(updates).toHaveLength(2);
    expect(updates[0]).toMatchObject({ type: "acp", update: "agent_message_chunk", size: 87 });
    expect(updates[0]?.type === "acp" && JSON.parse(updates[0].payload)).toEqual({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "new activity" },
    });
    expect(updates[1]).toEqual({ type: "message", text: "new activity" });
    session.close();
    agent.close();
  });

  it("rejects restoration when the agent advertises neither method", async () => {
    const agent = fakeAgent({});
    await expect(
      restoreSession(agent.stream, {
        cwd: "/worktree/run-1",
        agentName: "claude",
        sessionId: "saved-session",
      }),
    ).rejects.toBeInstanceOf(AcpRestoreUnavailableError);
    expect(agent.seen).not.toContain("session/new");
    agent.close();
  });
});

describe("ACP session close", () => {
  const open = (agent: ReturnType<typeof fakeAgent>) =>
    openSession(agent.stream, { cwd: "/tmp", agentName: "claude" });
  const closeAdvertised = { sessionCapabilities: { close: {} } };

  it("sends session/close with the session id when the agent advertises close", async () => {
    const agent = fakeAgent(closeAdvertised);
    const session = await open(agent);
    expect(session.closeSupported).toBe(true);
    await session.shutdown(2000);
    const close = agent.received.find((r) => r.method === "session/close");
    expect(close?.params).toEqual({ sessionId: "new-session" });
    session.close();
    agent.close();
  });

  it("never sends session/close when the agent does not advertise it", async () => {
    for (const capabilities of [{}, { sessionCapabilities: { close: null } }]) {
      const agent = fakeAgent(capabilities);
      const session = await open(agent);
      expect(session.closeSupported).toBe(false);
      await session.shutdown(2000);
      await session.prompt("flush");
      expect(agent.seen).not.toContain("session/close");
      session.close();
      agent.close();
    }
  });

  it("stops waiting when the agent never answers close", async () => {
    const agent = fakeAgent(closeAdvertised, undefined, false, 1, "unknown", {
      "session/close": "hang",
    });
    const session = await open(agent);
    vi.useFakeTimers();
    try {
      let settled = false;
      const done = session.shutdown(50).then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(49);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await done;
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    expect(agent.seen).toContain("session/close");
    session.close();
    agent.close();
  });

  it("resolves without throwing when the agent answers close with an error", async () => {
    const agent = fakeAgent(closeAdvertised, undefined, false, 1, "unknown", {
      "session/close": { code: -32603, message: "PRIVATE close failure" },
    });
    const session = await open(agent);
    await expect(session.shutdown(2000)).resolves.toBeUndefined();
    expect(agent.seen).toContain("session/close");
    session.close();
    agent.close();
  });

  it("resolves without sending when the transport has already closed", async () => {
    const agent = fakeAgent(closeAdvertised);
    const session = await open(agent);
    session.close();
    await session.closed;
    await expect(session.shutdown(2000)).resolves.toBeUndefined();
    expect(agent.seen).not.toContain("session/close");
    agent.close();
  });

  it("skips close during a busy turn and on a forced stop", async () => {
    const agent = fakeAgent(closeAdvertised, undefined, false, 1, "unknown", {
      "session/prompt": "hang",
    });
    const session = await open(agent);
    await session.shutdown(0);
    await session.shutdown(-1);
    const turn = session.prompt("long turn");
    turn.catch(() => {});
    await vi.waitFor(() => expect(agent.seen).toContain("session/prompt"));
    await session.shutdown(2000);
    expect(agent.seen).not.toContain("session/close");
    session.close();
    agent.close();
  });

  it("maps a -32002 restore refusal to restore unavailable without provider text", async () => {
    for (const [capabilities, method] of [
      [{ sessionCapabilities: { resume: {} } }, "session/resume"],
      [{ loadSession: true }, "session/load"],
    ] as const) {
      const agent = fakeAgent(capabilities, undefined, false, 1, "unknown", {
        [method]: { code: -32002, message: "PRIVATE /Users/someone/session missing" },
      });
      const restored = restoreSession(agent.stream, {
        cwd: "/worktree/run-1",
        agentName: "claude",
        sessionId: "saved-session",
      });
      await expect(restored).rejects.toBeInstanceOf(AcpRestoreUnavailableError);
      await expect(restored).rejects.toMatchObject({
        message: "agent 'claude' no longer has this session",
      });
      agent.close();
    }
  });

  it("keeps the generic mapping for other restore errors", async () => {
    const agent = fakeAgent(
      { sessionCapabilities: { resume: {} } },
      undefined,
      false,
      1,
      "unknown",
      {
        "session/resume": { code: -32603, message: "PRIVATE internal" },
      },
    );
    const restored = restoreSession(agent.stream, {
      cwd: "/worktree/run-1",
      agentName: "claude",
      sessionId: "saved-session",
    });
    await expect(restored).rejects.not.toBeInstanceOf(AcpRestoreUnavailableError);
    await expect(restored).rejects.toMatchObject({
      message: expect.not.stringContaining("PRIVATE"),
    });
    agent.close();
  });
});

it("reports Droid startup sign-in as authentication required without exposing its challenge", async () => {
  const agent = fakeAgent({}, undefined, true);
  try {
    await expect(
      openSession(agent.stream, { cwd: "/tmp", agentName: "droid" }),
    ).rejects.toMatchObject({
      authRequired: true,
      message: expect.not.stringContaining("PRIVATE-DEVICE-CODE"),
    });
    expect(agent.seen).not.toContain("session/prompt");
  } finally {
    agent.close();
  }
});

describe("advertised sign-in state", () => {
  const signedOut = (capabilities: Record<string, unknown> = {}) =>
    fakeAgent({ ...capabilities, auth: { status: {} } }, undefined, false, 1, "unauthenticated");

  // Claude's adapter opens a session while signed out and refuses only the first prompt.
  it("requires authentication before opening a session when the agent reports signed out", async () => {
    const agent = signedOut();
    try {
      await expect(
        openSession(agent.stream, { cwd: "/tmp", agentName: "claude" }),
      ).rejects.toMatchObject({
        authRequired: true,
        message: expect.stringContaining("is not signed in"),
      });
      expect(agent.seen).toEqual(["initialize", "auth/status"]);
    } finally {
      agent.close();
    }
  });

  it("requires authentication before restoring a session when the agent reports signed out", async () => {
    const agent = signedOut({ loadSession: true });
    try {
      await expect(
        restoreSession(agent.stream, {
          cwd: "/worktree/run-1",
          agentName: "claude",
          sessionId: "saved-session",
        }),
      ).rejects.toMatchObject({ authRequired: true });
      expect(agent.seen).toEqual(["initialize", "auth/status"]);
    } finally {
      agent.close();
    }
  });

  it.each(["authenticated", "not_required", "unknown", "future-state"])(
    "opens a usable session when the agent reports %s",
    async (state) => {
      const agent = fakeAgent({ auth: { status: {} } }, undefined, false, 1, state);
      const session = await openSession(agent.stream, { cwd: "/tmp", agentName: "claude" });
      try {
        expect(agent.seen).toEqual(["initialize", "auth/status", "session/new"]);
        expect(await session.prompt("hello")).toBe("end_turn");
      } finally {
        session.close();
        agent.close();
      }
    },
  );

  it.each([{}, { auth: {} }, { auth: { status: null } }, { auth: { logout: {} } }])(
    "does not ask agents that do not advertise it %#",
    async (capabilities) => {
      const agent = fakeAgent(capabilities, undefined, false, 1, "unauthenticated");
      const session = await openSession(agent.stream, { cwd: "/tmp", agentName: "codex" });
      try {
        expect(agent.seen).toEqual(["initialize", "session/new"]);
        expect(await session.prompt("hello")).toBe("end_turn");
      } finally {
        session.close();
        agent.close();
      }
    },
  );
});

it("inherits known toolCall kind and honors cleared MCP attribution on requestPermission", async () => {
  const agent = fakeAgent({});
  const session = await openSession(agent.stream, { cwd: "/work", agentName: "fake" });
  const seen: Array<{
    toolCallId: string;
    kind: string;
    mcp: { server?: string; tool?: string } | undefined;
  }> = [];
  session.onPermission(async (request) => {
    seen.push({ toolCallId: request.toolCallId, kind: request.kind, mcp: request.mcp });
    return "deny";
  });
  try {
    await agent.toolUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "exec-1",
      title: "Run shell",
      kind: "execute",
    });
    await agent.toolUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "mcp-1",
      title: "Docs query",
      kind: "fetch",
      ...({ name: "mcp__docs__query" } as Record<string, unknown>),
    });
    // Omitted kind must fall back to known.kind ("execute"), not "other".
    await agent.requestPermission(201, {
      toolCall: { toolCallId: "exec-1" },
      options: [{ optionId: "deny", name: "Deny", kind: "reject_once" }],
    });
    // Explicit non-MCP programmatic name must clear prior known MCP attribution.
    await agent.requestPermission(202, {
      toolCall: { toolCallId: "mcp-1", name: "Read" },
      options: [{ optionId: "deny", name: "Deny", kind: "reject_once" }],
    });
    await expect.poll(() => seen.length).toBe(2);
    expect(seen[0]).toEqual({ toolCallId: "exec-1", kind: "execute", mcp: undefined });
    expect(seen[1]).toEqual({ toolCallId: "mcp-1", kind: "fetch", mcp: undefined });
  } finally {
    session.close();
    agent.close();
  }
});

it("carries a Code Mode script on its permission request and on nothing else", async () => {
  const agent = fakeAgent({});
  const session = await openSession(agent.stream, { cwd: "/work", agentName: "fake" });
  const seen: Array<{ toolCallId: string; script: string | undefined }> = [];
  const updates: AgentUpdate[] = [];
  session.onUpdate((update) => updates.push(update));
  session.onPermission(async (request) => {
    seen.push({ toolCallId: request.toolCallId, script: request.script });
    return "deny";
  });
  const options = [{ optionId: "deny", name: "Deny", kind: "reject_once" as const }];
  const execute = { name: "mcp__code60-script__code60_execute" } as Record<string, unknown>;
  try {
    await agent.toolUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "script-1",
      title: "code60_execute",
      kind: "other",
      rawInput: { code: "return await tools.docs__query({})" },
      content: [{ type: "diff", path: "file", newText: "return await tools.docs__query({})" }],
      rawOutput: "return await tools.docs__query({})",
      ...execute,
    });
    // A later update without arguments keeps the script the call announced.
    await agent.toolUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "script-1",
      status: "in_progress",
    });
    await agent.requestPermission(301, { toolCall: { toolCallId: "script-1" }, options });
    // A request that names its own script is believed over the earlier announcement.
    await agent.requestPermission(302, {
      toolCall: { toolCallId: "script-1", rawInput: { code: "return 2" } },
      options,
    });
    // Longer than a script may be: only the part the sandbox would accept is carried.
    await agent.requestPermission(303, {
      toolCall: {
        toolCallId: "script-2",
        rawInput: { code: "x".repeat(CODE_MODE_LIMITS.scriptBytes + 5) },
        ...execute,
      },
      options,
    });
    // No other tool's arguments are carried, whatever they are called.
    await agent.toolUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "other-1",
      title: "Docs query",
      kind: "fetch",
      rawInput: { code: "not a script" },
      ...({ name: "mcp__docs__query" } as Record<string, unknown>),
    });
    await agent.requestPermission(304, {
      toolCall: { toolCallId: "other-1", rawInput: { code: "not a script" } },
      options,
    });
    await agent.requestPermission(305, {
      toolCall: { toolCallId: "script-3", rawInput: { code: 7 }, ...execute },
      options,
    });
    await expect.poll(() => seen.length).toBe(5);
    expect(seen).toEqual([
      { toolCallId: "script-1", script: "return await tools.docs__query({})" },
      { toolCallId: "script-1", script: "return 2" },
      { toolCallId: "script-2", script: "x".repeat(CODE_MODE_LIMITS.scriptBytes) },
      { toolCallId: "other-1", script: undefined },
      { toolCallId: "script-3", script: undefined },
    ]);
    // The typed updates that become run events never hold the script.
    const calls = updates.filter((update) => update.type === "toolCall");
    expect(calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(calls)).not.toContain("tools.docs__query");
    // A script call is marked with a key of its script, on each update; no other call is.
    expect(JSON.stringify(updates)).not.toContain("return await tools.docs__query");
    const key = codeModeScriptKey("return await tools.docs__query({})");
    expect(calls.map((update) => [update.toolCallId, update.codeMode])).toEqual([
      ["script-1", { key }],
      ["script-1", { key }],
      ["other-1", undefined],
    ]);
  } finally {
    session.close();
    agent.close();
  }
});

it("forgets a Code Mode call and its script once the call finishes (#685)", async () => {
  const agent = fakeAgent({});
  const session = await openSession(agent.stream, { cwd: "/work", agentName: "fake" });
  const seen: Array<{ toolCallId: string; title: string; script: string | undefined }> = [];
  session.onPermission(async (request) => {
    seen.push({ toolCallId: request.toolCallId, title: request.title, script: request.script });
    return "deny";
  });
  const options = [{ optionId: "deny", name: "Deny", kind: "reject_once" as const }];
  const execute = { name: "mcp__code60-script__code60_execute" } as Record<string, unknown>;
  try {
    for (const [toolCallId, status] of [
      ["done-1", "completed"],
      ["done-2", "failed"],
      ["running-1", "in_progress"],
    ] as const) {
      await agent.toolUpdate({
        sessionUpdate: "tool_call",
        toolCallId,
        title: "code60_execute",
        kind: "other",
        rawInput: { code: `return "${toolCallId}"` },
        ...execute,
      });
      await agent.toolUpdate({ sessionUpdate: "tool_call_update", toolCallId, status });
    }
    for (const [index, toolCallId] of ["done-1", "done-2", "running-1"].entries())
      await agent.requestPermission(401 + index, { toolCall: { toolCallId }, options });
    await expect.poll(() => seen.length).toBe(3);
    expect(seen).toEqual([
      { toolCallId: "done-1", title: "done-1", script: undefined },
      { toolCallId: "done-2", title: "done-2", script: undefined },
      { toolCallId: "running-1", title: "code60_execute", script: 'return "running-1"' },
    ]);
  } finally {
    session.close();
    agent.close();
  }
});

it("forgets only the finished call's shown image keys", () => {
  const calls = new Map<string, unknown>([
    ["a", {}],
    ["b", {}],
  ]);
  const images = new Set(["a\u0000one", "a\u0000two", "ab\u0000three", "b\u0000four"]);
  forgetFinishedToolCall({ sessionUpdate: "tool_call_update", toolCallId: "a" }, calls, images);
  forgetFinishedToolCall(
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "a" } },
    calls,
    images,
  );
  expect([...calls.keys()]).toEqual(["a", "b"]);
  forgetFinishedToolCall(
    { sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed" },
    calls,
    images,
  );
  expect([...calls.keys()]).toEqual(["b"]);
  expect([...images]).toEqual(["ab\u0000three", "b\u0000four"]);
});

it("delivers native image-only and mixed prompts exactly once and suppresses echoed image payloads", async () => {
  const agent = fakeAgent({ promptCapabilities: { image: true } });
  const session = await openSession(agent.stream, { cwd: "/work", agentName: "fake" });
  const image = { mimeType: "image/png" as const, data: "aW1hZ2U=" };
  try {
    expect(session.imageSupported).toBe(true);
    await session.prompt("", [image]);
    await session.prompt("caption", [image]);
    const block = { type: "image" as const, ...image };
    expect(
      agent.received
        .filter((item) => item.method === "session/prompt")
        .map((item) => item.params?.prompt),
    ).toEqual([[block], [{ type: "text", text: "caption" }, block]]);
    expect(
      rawUpdate({ sessionUpdate: "user_message_chunk", content: block }).payload,
    ).not.toContain(image.data);
  } finally {
    session.close();
    agent.close();
  }
});

it("does not acknowledge a refused image on the agent's explanation, thoughts or plan", async () => {
  const agent = fakeAgent({ promptCapabilities: { image: true } }, undefined, false, 1, "unknown", {
    "session/prompt": "hang",
  });
  const session = await openSession(agent.stream, { cwd: "/work", agentName: "fake" });
  const image = { mimeType: "image/png" as const, data: "aW1hZ2U=" };
  try {
    const accepted = vi.fn();
    const send = session.prompt("Read this", [image], accepted);
    await vi.waitFor(() => expect(agent.seen).toContain("session/prompt"));
    await agent.toolUpdate({
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "Checking input" },
    });
    await agent.toolUpdate({ sessionUpdate: "plan", entries: [] });
    await agent.toolUpdate({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "I cannot process this image." },
    });
    await agent.finishPrompt("refusal");
    expect(await send).toBe("refusal");
    expect(accepted).not.toHaveBeenCalled();
    const retry = session.prompt("Retry", [image], accepted);
    await vi.waitFor(() =>
      expect(agent.seen.filter((method) => method === "session/prompt")).toHaveLength(2),
    );
    await agent.finishPrompt("end_turn");
    expect(await retry).toBe("end_turn");
    expect(accepted).toHaveBeenCalledOnce();
  } finally {
    session.close();
    agent.close();
  }
});

it("refuses image input before a text-only session sees any prompt", async () => {
  const agent = fakeAgent({});
  const session = await openSession(agent.stream, { cwd: "/work", agentName: "fake" });
  try {
    await expect(
      session.prompt("caption", [{ mimeType: "image/jpeg", data: "aW1hZ2U=" }]),
    ).rejects.toThrow("cannot receive images");
    expect(agent.seen).not.toContain("session/prompt");
    expect(await session.prompt("ordinary text")).toBe("end_turn");
  } finally {
    session.close();
    agent.close();
  }
});

describe("image redaction", () => {
  const sample = Buffer.from(
    "Synthetic sample payload for split notification testing, with no personal content.",
  ).toString("base64");

  async function imageSession(data = sample) {
    const agent = fakeAgent(
      { promptCapabilities: { image: true } },
      undefined,
      false,
      1,
      "unknown",
      { "session/prompt": "hang" },
    );
    const updates: AgentUpdate[] = [];
    const session = await openSession(agent.stream, { cwd: "/work", agentName: "fake" });
    onTestFinished(() => {
      session.close();
      agent.close();
    });
    session.onUpdate((update) => updates.push(update));
    const send = session.prompt("Inspect", [{ mimeType: "image/png", data }]);
    send.catch(() => {});
    await vi.waitFor(() => expect(agent.seen).toContain("session/prompt"));
    return { agent, session, send, updates, data };
  }

  const prompts = (agent: ReturnType<typeof fakeAgent>) =>
    agent.seen.filter((method) => method === "session/prompt").length;

  function replyText(updates: AgentUpdate[], channel: "message" | "thought") {
    return updates.map((update) => (update.type === channel ? update.text : "")).join("");
  }

  function rawText(updates: AgentUpdate[], channel: SessionUpdate["sessionUpdate"]) {
    return updates
      .filter((update) => update.type === "acp" && update.update === channel)
      .map((update) => (update.type === "acp" ? JSON.parse(update.payload).content.text : ""))
      .join("");
  }

  it.each([[1], [2], [3], [1, 9, 2, 17, 3, 1, 4]].map((sizes) => ({ sizes })))(
    "redacts image data split across streamed chunks of widths $sizes",
    async ({ sizes }) => {
      const { agent, send, updates } = await imageSession();
      const message = `Before ${sample} and data:image/png;base64,${sample} after`;
      const thought = `Check DATA:image/PNG;base64,${sample} then ${sample}.`;
      for (let offset = 0, step = 0; offset < Math.max(message.length, thought.length); step++) {
        const end = offset + (sizes[step % sizes.length] as number);
        for (const [sessionUpdate, value] of [
          ["agent_message_chunk", message],
          ["agent_thought_chunk", thought],
        ] as const) {
          if (offset < value.length)
            await agent.toolUpdate({
              sessionUpdate,
              content: { type: "text", text: value.slice(offset, end) },
            });
        }
        offset = end;
      }
      await agent.finishPrompt("end_turn");
      expect(await send).toBe("end_turn");
      const reply = "Before [image omitted] and [image omitted] after";
      const reasoning = "Check [image omitted] then [image omitted].";
      expect(replyText(updates, "message")).toBe(reply);
      expect(rawText(updates, "agent_message_chunk")).toBe(reply);
      expect(replyText(updates, "thought")).toBe(reasoning);
      expect(rawText(updates, "agent_thought_chunk")).toBe(reasoning);
      expect(JSON.stringify(updates)).not.toContain(sample.slice(0, 12));
    },
  );

  it("streams prose, restores false starts and flushes short tails when the turn ends", async () => {
    const { agent, send, updates } = await imageSession();
    const message = (text: string) =>
      agent.toolUpdate({
        sessionUpdate: "agent_message_chunk",
        messageId: "reply",
        content: { type: "text", text },
      });
    await message("Ready. U3");
    await vi.waitFor(() => expect(replyText(updates, "message")).toBe("Ready. "));
    for (const text of ["lu", "dG", " is prose. da", "ta:image/png;ba", "sic. U3l"])
      await message(text);
    await agent.finishPrompt("end_turn");
    expect(await send).toBe("end_turn");
    const prose = "Ready. U3ludG is prose. data:image/png;basic. U3l";
    expect(replyText(updates, "message")).toBe(prose);
    expect(rawText(updates, "agent_message_chunk")).toBe(prose);
    const ids = updates.flatMap((update) => (update.type === "message" ? [update.messageId] : []));
    expect(new Set(ids)).toEqual(new Set(["reply"]));
  });

  it("omits a long partial echo the turn ended in the middle of", async () => {
    const { agent, send, updates } = await imageSession();
    await agent.toolUpdate({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: `Cut off ${sample.slice(0, 40)}` },
    });
    await agent.finishPrompt("refusal");
    expect(await send).toBe("refusal");
    expect(replyText(updates, "message")).toBe("Cut off [image omitted]");
  });

  it("redacts image data in permission request text and Code Mode scripts", async () => {
    const { agent, session, send, data } = await imageSession();
    const seen: unknown[] = [];
    session.onPermission(async (request) => {
      seen.push(request);
      return "deny";
    });
    const code = `return await tools.save({ image: "data:image/png;base64,${data}" })`;
    const rawInput = { code };
    await agent.requestPermission(501, {
      toolCall: {
        toolCallId: "script-image",
        title: `Run ${data}`,
        rawInput,
        name: "mcp__code60-script__code60_execute",
      },
      options: [{ optionId: "deny", name: `Deny ${data}`, kind: "reject_once" }],
    });
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]).toEqual(
      expect.objectContaining({
        title: "Run [image omitted]",
        script: 'return await tools.save({ image: "[image omitted]" })',
        options: [expect.objectContaining({ optionId: "deny", name: "Deny [image omitted]" })],
        // Session rules still match the exact input the agent sent.
        inputDigest: createHash("sha256").update(JSON.stringify(rawInput)).digest("hex"),
      }),
    );
    expect(JSON.stringify(seen)).not.toContain(data);
    await agent.finishPrompt("refusal");
    await send;
  });

  it("answers with the agent's own ids when the ids it sent hold image data", async () => {
    const { agent, session, send, data } = await imageSession();
    const seen: { toolCallId: string; script?: string | undefined }[] = [];
    session.onPermission(async (request) => {
      seen.push({ toolCallId: request.toolCallId, script: request.script });
      return "allow";
    });
    const toolCallId = `call-${data}`;
    const optionId = `allow-${data}`;
    await agent.toolUpdate({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "code60_execute",
      kind: "other",
      rawInput: { code: "return 1" },
      ...({ name: "mcp__code60-script__code60_execute" } as Record<string, unknown>),
    });
    // The request names only the id; the script comes from the call it follows.
    await agent.requestPermission(503, {
      toolCall: { toolCallId },
      options: [{ optionId, name: "Allow", kind: "allow_once" }],
    });
    await vi.waitFor(() => expect(agent.replies.map((reply) => reply.id)).toContain(503));
    expect(seen).toEqual([{ toolCallId: "call-[image omitted]", script: "return 1" }]);
    expect(agent.replies.find((reply) => reply.id === 503)?.result).toEqual({
      outcome: { outcome: "selected", optionId },
    });
    await agent.finishPrompt("end_turn");
    await send;
  });

  it("keeps a tool call's script key from the exact input while redacting what it shows", async () => {
    const { agent, session, send, updates, data } = await imageSession();
    const seen: (string | undefined)[] = [];
    session.onPermission(async (request) => {
      seen.push(request.script);
      return "deny";
    });
    const code = `return "${data}"`;
    await agent.toolUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "script-1",
      title: `code60_execute ${data}`,
      kind: "other",
      rawInput: { code },
      ...({ name: "mcp__code60-script__code60_execute" } as Record<string, unknown>),
    });
    await agent.requestPermission(502, {
      toolCall: { toolCallId: "script-1" },
      options: [{ optionId: "deny", name: "Deny", kind: "reject_once" }],
    });
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen).toEqual(['return "[image omitted]"']);
    const calls = updates.filter((update) => update.type === "toolCall");
    expect(calls.map((call) => [call.title, call.codeMode])).toEqual([
      ["code60_execute [image omitted]", { key: codeModeScriptKey(code) }],
    ]);
    expect(JSON.stringify(updates)).not.toContain(data);
    await agent.finishPrompt("refusal");
    await send;
  });

  it("still redacts output that arrives after a cancelled turn and in later text turns", async () => {
    const { agent, session, send, updates, data } = await imageSession();
    await session.cancel();
    await vi.waitFor(() => expect(agent.seen).toContain("session/cancel"));
    await agent.finishPrompt("cancelled");
    expect(await send).toBe("cancelled");
    // Late output from the cancelled turn, split across chunks.
    for (const text of [`Late ${data.slice(0, 20)}`, data.slice(20), " done"])
      await agent.toolUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      });
    await agent.toolUpdate({
      sessionUpdate: "notice",
      severity: "warning",
      title: "Upload",
      description: `Rejected data:image/png;base64,${data}`,
    });
    await vi.waitFor(() =>
      expect(updates).toContainEqual(expect.objectContaining({ type: "notice" })),
    );
    // A later text-only turn: the provider still holds the image in its context.
    const next = session.prompt("Anything else?");
    await vi.waitFor(() => expect(prompts(agent)).toBe(2));
    await agent.toolUpdate({
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: `Recall ${data}` },
    });
    await agent.finishPrompt("end_turn");
    expect(await next).toBe("end_turn");
    expect(replyText(updates, "message")).toBe("Late [image omitted] done");
    expect(replyText(updates, "thought")).toBe("Recall [image omitted]");
    expect(updates).toContainEqual(
      expect.objectContaining({ type: "notice", description: "Rejected [image omitted]" }),
    );
    expect(JSON.stringify(updates)).not.toContain(data.slice(0, 20));
    expect(JSON.stringify(updates)).not.toContain(data.slice(20, 40));
  });

  it("leaves a session that never sent an image untouched", async () => {
    const agent = fakeAgent({ promptCapabilities: { image: true } });
    const session = await openSession(agent.stream, { cwd: "/work", agentName: "fake" });
    onTestFinished(() => {
      session.close();
      agent.close();
    });
    const updates: AgentUpdate[] = [];
    session.onUpdate((update) => updates.push(update));
    const url = `data:image/png;base64,${sample}`;
    await agent.toolUpdate({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: url },
    });
    await vi.waitFor(() => expect(replyText(updates, "message")).toBe(url));
  });
});
