import { createHash } from "node:crypto";
import type { SessionUpdate, Stream } from "@agentclientprotocol/sdk";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  ACP_PROTOCOL_VERSIONS,
  AGENT_NOTICE_LIMITS,
  CODE_MODE_LIMITS,
  codeModeScriptKey,
  type MissionControlEventMetadata,
} from "../contracts/index.js";
import { USER_ERROR_TEXT_BYTES } from "../platform/index.js";
import {
  ACP_PROTOCOL_VERSION,
  AcpError,
  AcpRestoreUnavailableError,
  mapUpdate,
  openSession,
  RAW_UPDATE_LIMIT,
  rawUpdate,
  restoreMethod,
  restoreSession,
  toToolKind,
} from "./acp-client.js";
import { TailBuffer } from "./process.js";
import type { AgentUpdate } from "./types.js";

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
  answers: Record<string, "hang" | { code: number; message: string }> = {},
) {
  const requests = new TransformStream<Rpc, Rpc>();
  const responses = new TransformStream<Rpc, Rpc>();
  const reader = requests.readable.getReader();
  const writer = responses.writable.getWriter();
  const seen: string[] = [];
  const received: Rpc[] = [];
  const stream = {
    writable: requests.writable,
    readable: responses.readable,
  } as unknown as Stream;
  const serve = (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      if (value?.method === undefined) continue;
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

async function imageTurn(
  data = Buffer.from("submitted image bytes in the rejected request").toString("base64"),
  additional: string[] = [],
) {
  const agent = fakeAgent({ promptCapabilities: { image: true } }, undefined, false, 1, "unknown", {
    "session/prompt": "hang",
  });
  const telemetry: { kind: string; meta: MissionControlEventMetadata | undefined }[] = [];
  const updates: AgentUpdate[] = [];
  const session = await openSession(agent.stream, {
    cwd: "/work",
    agentName: "fake",
    telemetry: (kind, meta) => telemetry.push({ kind, meta }),
  });
  onTestFinished(() => {
    session.close();
    agent.close();
  });
  session.onUpdate((update) => updates.push(update));
  const accepted = vi.fn();
  const send = session.prompt(
    "Inspect",
    [data, ...additional].map((data) => ({ mimeType: "image/png", data })),
    accepted,
  );
  send.catch(() => {});
  await vi.waitFor(() => expect(agent.seen).toContain("session/prompt"));
  return { agent, session, accepted, send, updates, telemetry, data };
}

it("keeps a denied pending tool provisional through failure and refusal", async () => {
  const { agent, session, send, accepted, updates } = await imageTurn();
  const denied = vi.fn(async () => "deny" as const);
  session.onPermission(denied);
  const toolCall = { toolCallId: "edit", title: "Edit", status: "pending" as const };
  await agent.toolUpdate({ sessionUpdate: "tool_call", ...toolCall });
  await agent.requestPermission(401, {
    toolCall,
    options: [{ optionId: "reject", name: "Deny", kind: "reject_once" }],
  });
  await vi.waitFor(() => expect(denied).toHaveBeenCalledOnce());
  await agent.toolUpdate({
    sessionUpdate: "tool_call_update",
    toolCallId: "edit",
    status: "failed",
  });
  await agent.finishPrompt("refusal");
  expect(await send).toBe("refusal");
  expect(
    updates.filter((update) => update.type === "toolCall").map((update) => update.status),
  ).toEqual(["pending", "failed"]);
  expect(accepted).not.toHaveBeenCalled();
});

it("acknowledges tool execution exactly once even when cancellation follows", async () => {
  const { agent, send, accepted } = await imageTurn();
  await agent.toolUpdate({
    sessionUpdate: "tool_call",
    toolCallId: "edit",
    title: "Edit",
    status: "in_progress",
  });
  await vi.waitFor(() => expect(accepted).toHaveBeenCalledOnce());
  await agent.toolUpdate({
    sessionUpdate: "tool_call_update",
    toolCallId: "edit",
    status: "completed",
  });
  await agent.finishPrompt("cancelled");
  expect(await send).toBe("cancelled");
  expect(accepted).toHaveBeenCalledOnce();
});

it("redacts image echoes before raw capture, notice clipping, tool and thought telemetry on refusal", async () => {
  const { agent, session, send, updates, telemetry, data } = await imageTurn();
  const permission = vi.fn(async () => "deny" as const);
  session.onPermission(permission);
  await agent.toolUpdate({
    sessionUpdate: "notice",
    severity: "warning",
    title: "Retry",
    description: `Request failed: data:image/png;base64,${data} (bad input)`,
  });
  const rawInput = { nested: [{ [data]: data }] };
  await agent.toolUpdate({
    sessionUpdate: "tool_call",
    toolCallId: "pending",
    title: `Inspect ${data}`,
    rawInput,
  });
  await agent.requestPermission(402, {
    toolCall: { toolCallId: "pending", title: `Inspect ${data}` },
    options: [{ optionId: "deny", name: `Deny ${data}`, kind: "reject_once" }],
  });
  await vi.waitFor(() =>
    expect(permission).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Inspect [image omitted]",
        inputDigest: createHash("sha256").update(JSON.stringify(rawInput)).digest("hex"),
        options: [expect.objectContaining({ name: "Deny [image omitted]" })],
      }),
      expect.any(AbortSignal),
    ),
  );
  await agent.toolUpdate({
    sessionUpdate: "agent_thought_chunk",
    content: { type: "text", text: `Rejected ${data}` },
  });
  await agent.finishPrompt("refusal");
  expect(await send).toBe("refusal");
  expect(JSON.stringify(updates)).not.toContain(data);
  expect(JSON.stringify(telemetry)).not.toContain(data);
  expect(updates).toContainEqual(
    expect.objectContaining({
      type: "notice",
      description: "Request failed: [image omitted] (bad input)",
    }),
  );
  expect(updates).toContainEqual({ type: "thought", text: "Rejected [image omitted]" });
  expect(updates.filter((update) => update.type === "acp")).toHaveLength(3);
});

it("removes bare base64 split across message events, keeping the surrounding reply", async () => {
  const { agent, send, updates, data } = await imageTurn();
  const fragments = [data.slice(0, 16), data.slice(16, 23), data.slice(23)] as const;
  for (const text of [`Before ${fragments[0]}`, fragments[1], `${fragments[2]} after`])
    await agent.toolUpdate({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text },
    });
  await agent.finishPrompt("end_turn");
  expect(await send).toBe("end_turn");
  for (const fragment of fragments) expect(JSON.stringify(updates)).not.toContain(fragment);
  expect(
    updates
      .filter((update) => update.type === "message")
      .map((update) => update.text)
      .join(""),
  ).toBe("Before [image omitted] after");
});

function rawText(updates: AgentUpdate[], channel: SessionUpdate["sessionUpdate"]) {
  return updates
    .filter((update) => update.type === "acp")
    .filter((update) => update.update === channel)
    .map((update) => JSON.parse(update.payload).content.text)
    .join("");
}

function replyText(updates: AgentUpdate[], channel: "message" | "thought") {
  return updates.map((update) => (update.type === channel ? update.text : "")).join("");
}

const sample = Buffer.from(
  "Synthetic sample payload for split notification testing, with no personal content.",
).toString("base64");

it.each([[1], [2], [3], [1, 9, 2, 17, 3, 1, 4]].map((sizes) => ({ sizes })))(
  "scrubs interleaved ACP messages and thoughts split at widths $sizes before capture",
  async ({ sizes }) => {
    const { agent, send, updates, telemetry } = await imageTurn(sample);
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
    await agent.finishPrompt("refusal");
    expect(await send).toBe("refusal");
    const reply = "Before [image omitted] and [image omitted] after";
    const reasoning = "Check [image omitted] then [image omitted].";
    expect(replyText(updates, "message")).toBe(reply);
    expect(rawText(updates, "agent_message_chunk")).toBe(reply);
    expect(replyText(updates, "thought")).toBe(reasoning);
    expect(rawText(updates, "agent_thought_chunk")).toBe(reasoning);
    expect(
      telemetry
        .filter(({ kind }) => kind === "thought")
        .map(({ meta }) => meta?.summary)
        .join(""),
    ).toBe(reasoning);
  },
);

it("handles every first split and overlapping image prefixes in raw ACP channels", async () => {
  const first = "ABABABAC";
  const second = "ABABABAD";
  const { agent, send, updates } = await imageTurn(first, [second, sample]);
  const url = `data:image/png;base64,${sample}`;
  for (let split = 1; split < url.length; split++) {
    for (const text of [
      url.slice(0, split),
      url.slice(split, split + 1),
      `${url.slice(split + 1)} `,
    ])
      await agent.toolUpdate({
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text },
      });
  }
  for (const text of `AB${first} ${second} end`) {
    const content = { type: "text" as const, text };
    await agent.toolUpdate({ sessionUpdate: "session_message_chunk", messageId: "m", content });
    await agent.toolUpdate({
      sessionUpdate: "compaction_summary_chunk",
      compactionId: "c",
      content,
    });
  }
  await agent.finishPrompt("end_turn");
  expect(await send).toBe("end_turn");
  expect(rawText(updates, "user_message_chunk")).toBe("[image omitted] ".repeat(url.length - 1));
  for (const channel of ["session_message_chunk", "compaction_summary_chunk"] as const)
    expect(rawText(updates, channel)).toBe("AB[image omitted] [image omitted] end");
});

it("streams prose, restores false starts and flushes ambiguous tails before the next turn", async () => {
  const { agent, session, send, updates, telemetry } = await imageTurn(sample);
  const message = async (text: string) =>
    agent.toolUpdate({
      sessionUpdate: "agent_message_chunk",
      messageId: "reply",
      content: { type: "text", text },
    });
  await message("Ready. U3");
  await vi.waitFor(() => expect(replyText(updates, "message")).toBe("Ready. "));
  for (const text of ["lu", "dG", " is prose. da", "ta:image/png;ba", "sic. U3l"])
    await message(text);
  await agent.toolUpdate({
    sessionUpdate: "agent_thought_chunk",
    content: { type: "text", text: "Consider dat" },
  });
  await session.cancel();
  await vi.waitFor(() => expect(agent.seen).toContain("session/cancel"));
  await agent.finishPrompt("cancelled");
  expect(await send).toBe("cancelled");
  const prose = "Ready. U3ludG is prose. data:image/png;basic. U3l";
  expect(replyText(updates, "message")).toBe(prose);
  expect(rawText(updates, "agent_message_chunk")).toBe(prose);
  expect(
    new Set(updates.filter((update) => update.type === "message").map((u) => u.messageId)),
  ).toEqual(new Set(["reply"]));
  expect(replyText(updates, "thought")).toBe("Consider dat");
  expect(rawText(updates, "agent_thought_chunk")).toBe("Consider dat");
  expect(telemetry.at(-1)?.kind).toBe("turn_ended");

  updates.length = 0;
  const next = session.prompt("Again", [{ mimeType: "image/png", data: sample }]);
  await vi.waitFor(() =>
    expect(agent.seen.filter((name) => name === "session/prompt")).toHaveLength(2),
  );
  await message(sample.slice(3, 9));
  await message(`! ${sample}`);
  await agent.finishPrompt("end_turn");
  expect(await next).toBe("end_turn");
  expect(replyText(updates, "message")).toBe(`${sample.slice(3, 9)}! [image omitted]`);
});

it("does not count the inherited status of a previous turn as fresh execution", async () => {
  const { agent, session, send, updates, data } = await imageTurn();
  await agent.toolUpdate({
    sessionUpdate: "tool_call_update",
    toolCallId: "old",
    status: "completed",
  });
  await agent.finishPrompt("end_turn");
  await send;
  const accepted = vi.fn();
  const next = session.prompt("Again", [{ mimeType: "image/png", data }], accepted);
  await vi.waitFor(() =>
    expect(agent.seen.filter((name) => name === "session/prompt")).toHaveLength(2),
  );
  await agent.toolUpdate({
    sessionUpdate: "tool_call_update",
    toolCallId: "old",
    title: "New title",
  });
  await agent.finishPrompt("refusal");
  expect(await next).toBe("refusal");
  expect(accepted).not.toHaveBeenCalled();
  expect(updates).toContainEqual(
    expect.objectContaining({
      type: "toolCall",
      status: "completed",
      statusInherited: true,
      title: "New title",
    }),
  );
});

it("scrubs echoes before the raw and notice size limits and across diagnostic fields", async () => {
  const data = Buffer.from("test image input".repeat(16000)).toString("base64");
  const { agent, send, updates } = await imageTurn(data);
  const fragment = data.slice(210, 284);
  await agent.toolUpdate({
    sessionUpdate: "notice",
    severity: "error",
    title: "Upload failed",
    description: `Rejected ${data}. Try again.`,
  });
  await agent.toolUpdate({
    sessionUpdate: "compaction_update",
    compactionId: "c",
    status: "failed",
    error: `Bad request: ${fragment}`,
  });
  await agent.finishPrompt("refusal");
  expect(await send).toBe("refusal");
  expect(JSON.stringify(updates)).not.toContain(fragment);
  expect(updates).toContainEqual(
    expect.objectContaining({
      type: "notice",
      description: "Rejected [image omitted]. Try again.",
    }),
  );
  expect(updates).toContainEqual(
    expect.objectContaining({
      type: "compaction",
      error: "Bad request: [image omitted]",
    }),
  );
});
