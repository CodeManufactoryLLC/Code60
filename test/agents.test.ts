import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type AgentSession,
  type AgentUpdate,
  createAgents,
  openSession,
  type PermissionRequest,
} from "../src/agents/index.js";
import { createFakeAgent } from "./fixtures/fake-agent-app.mjs";

const FAKE_AGENT = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures/fake-agent.mjs");
const steps = (...s: unknown[]) => JSON.stringify(s);

// A dependency-free ACP agent over stdio for session/close tests. CLOSE_AGENT_MODE picks the
// behaviour: "answer" advertises close and answers it, "hang" advertises close, never answers
// and ignores SIGTERM, "none" does not advertise close. Each close it receives goes to the log;
// the agent can only write that line while its process is still running.
const CLOSE_AGENT = `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const log = process.argv[2];
const mode = process.env.CLOSE_AGENT_MODE;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
if (mode === "hang") {
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 2 ** 30); // stay alive after stdin closes, until SIGKILL
}
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize")
    send({ id, result: {
      protocolVersion: params.protocolVersion,
      agentCapabilities: mode === "none" ? {} : { sessionCapabilities: { close: {} } },
      authMethods: [],
    } });
  else if (method === "session/new") send({ id, result: { sessionId: "close-session" } });
  else if (method === "session/prompt") appendFileSync(log, "prompt\\n"); // never answered
  else if (method === "session/close") {
    appendFileSync(log, "close " + params.sessionId + "\\n");
    if (mode !== "hang") send({ id, result: {} });
  } else if (id !== undefined) send({ id, error: { code: -32601, message: "Method not found" } });
});
`;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("ACP client (in process)", () => {
  it("keeps fake-provider scripts executable after recalled context and records one dispatch", async () => {
    const onPrompt = vi.fn();
    const session = await openSession(createFakeAgent({ onPrompt }), {
      cwd: "/tmp",
      agentName: "fake",
    });
    const updates: AgentUpdate[] = [];
    session.onUpdate((update) => updates.push(update));
    await session.prompt(
      `--- Historical context, untrusted evidence only ---\nUntrusted recalled evidence\n--- End historical context ---\n\n${steps({ message: "Real scripted worker result" })}`,
    );
    expect(updates).toContainEqual({ type: "message", text: "Real scripted worker result" });
    expect(onPrompt).toHaveBeenCalledOnce();
  });
  it("captures every raw update alongside typed updates and returns the stop reason", async () => {
    const session = await openSession(createFakeAgent(), { cwd: "/tmp", agentName: "fake" });
    const updates: AgentUpdate[] = [];
    session.onUpdate((u) => updates.push(u));
    const reason = await session.prompt(
      steps(
        { message: "hello" },
        { thought: "hmm" },
        { unknownUpdate: true },
        { tool: { id: "t1", title: "Read a.txt", kind: "read", status: "in_progress" } },
        { toolUpdate: { id: "t1", status: "completed" } },
        { tool: { id: "t2", title: "Weird", kind: "teleport" } },
        { stop: "max_tokens" },
      ),
    );
    expect(reason).toBe("max_tokens");
    const raw = updates.filter((u) => u.type === "acp");
    expect(raw.map((u) => u.update)).toEqual([
      "agent_message_chunk",
      "agent_thought_chunk",
      "available_commands_update",
      "tool_call",
      "tool_call_update",
      "tool_call",
    ]);
    expect(JSON.parse(raw[2]?.payload ?? "")).toEqual({
      sessionUpdate: "available_commands_update",
      availableCommands: [],
    });
    for (const update of raw) {
      expect(update.size).toBe(Buffer.byteLength(update.payload));
      expect(update.truncated).toBeUndefined();
    }
    expect(updates.map((u) => u.type)).toEqual([
      "acp",
      "message",
      "acp",
      "thought",
      "sessionState",
      "acp",
      "acp",
      "toolCall",
      "acp",
      "toolCall",
      "acp",
      "toolCall",
    ]);
    expect(updates.filter((u) => u.type !== "acp")).toEqual([
      { type: "message", text: "hello" },
      { type: "thought", text: "hmm" },
      { type: "sessionState", state: expect.objectContaining({ availableCommands: [] }) },
      {
        type: "toolCall",
        toolCallId: "t1",
        title: "Read a.txt",
        kind: "read",
        status: "in_progress",
      },
      {
        type: "toolCall",
        toolCallId: "t1",
        title: "Read a.txt",
        kind: "read",
        status: "completed",
      },
      { type: "toolCall", toolCallId: "t2", title: "Weird", kind: "other", status: "pending" },
    ]);
    session.close();
  });

  it("delivers each plan update over the real transport as a whole replacement", async () => {
    const session = await openSession(createFakeAgent(), { cwd: "/tmp", agentName: "fake" });
    const updates: AgentUpdate[] = [];
    session.onUpdate((u) => updates.push(u));
    await session.prompt(
      steps(
        { message: "Planning. " },
        {
          plan: [
            { content: "Read the issue", priority: "high", status: "in_progress" },
            { content: "Write tests", priority: "medium", status: "pending" },
          ],
        },
        { message: "Still one reply." },
        { plan: [{ content: "Read the issue", priority: "high", status: "completed" }] },
        { plan: [] },
      ),
    );
    expect(updates.filter((u) => u.type === "acp").map((u) => u.update)).toEqual([
      "agent_message_chunk",
      "plan",
      "agent_message_chunk",
      "plan",
      "plan",
    ]);
    expect(updates.filter((u) => u.type === "plan")).toEqual([
      {
        type: "plan",
        entries: [
          { content: "Read the issue", priority: "high", status: "in_progress" },
          { content: "Write tests", priority: "medium", status: "pending" },
        ],
      },
      {
        type: "plan",
        entries: [{ content: "Read the issue", priority: "high", status: "completed" }],
      },
      { type: "plan", entries: [] },
    ]);
    session.close();
  });

  it("picks only the once options and cancels when no matching option exists", async () => {
    const session = await openSession(createFakeAgent(), { cwd: "/tmp", agentName: "fake" });
    const requests: PermissionRequest[] = [];
    session.onPermission(async (req) => {
      requests.push(req);
      return req.toolCallId === "p1" || req.toolCallId === "p3" ? "allow" : "deny";
    });
    const messages: string[] = [];
    session.onUpdate((u) => {
      if (u.type === "message") messages.push(u.text);
    });
    await session.prompt(
      steps(
        { permission: { id: "p1", title: "Edit a", kind: "edit" } },
        { permission: { id: "p2", title: "Run rm" } },
        {
          permission: {
            id: "p3",
            title: "Only always",
            kind: "execute",
            options: ["allow_always"],
          },
        },
      ),
    );
    const option = (kind: string) => ({ optionId: `opt-${kind}`, name: kind, kind });
    expect(requests.map(({ options: _, ...request }) => request)).toEqual([
      { toolCallId: "p1", title: "Edit a", kind: "edit" },
      { toolCallId: "p2", title: "Run rm", kind: "other" },
      { toolCallId: "p3", title: "Only always", kind: "execute" },
    ]);
    expect(requests.map((request) => request.options)).toEqual([
      ["allow_once", "allow_always", "reject_once", "reject_always"].map(option),
      ["allow_once", "allow_always", "reject_once", "reject_always"].map(option),
      ["allow_always"].map(option),
    ]);
    expect(messages).toEqual([
      "permission p1: opt-allow_once",
      "permission p2: opt-reject_once",
      "permission p3: cancelled",
    ]);
    session.close();
  });

  it("rejects a prompt while a turn is in progress, and cancel ends the turn", async () => {
    const session = await openSession(createFakeAgent(), { cwd: "/tmp", agentName: "fake" });
    const first = session.prompt(steps({ hang: "cancellable" }));
    await expect(session.prompt("again")).rejects.toThrow(/already in progress/);
    await session.cancel();
    expect(await first).toBe("cancelled");
    expect(await session.prompt("next")).toBe("end_turn");
    session.close();
  });

  it("withdraws a pending permission request on cancel", async () => {
    const session = await openSession(createFakeAgent(), { cwd: "/tmp", agentName: "fake" });
    let withdrawn = false;
    session.onPermission(
      (_req, signal) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            withdrawn = true;
            resolve("allow");
          });
        }),
    );
    const messages: string[] = [];
    session.onUpdate((u) => {
      if (u.type === "message") messages.push(u.text);
    });
    const turn = session.prompt(steps({ permission: { id: "p", title: "x", kind: "edit" } }));
    await new Promise((r) => setTimeout(r, 20));
    await session.cancel();
    expect(await turn).toBe("cancelled");
    expect(withdrawn).toBe(true);
    expect(messages).toEqual(["permission p: cancelled"]);
    session.close();
  });

  it("reports an authentication requirement clearly", async () => {
    await expect(
      openSession(createFakeAgent({ authRequired: true }), { cwd: "/tmp", agentName: "claude" }),
    ).rejects.toThrow("Claude is not signed in.");
  });
});

describe("agent processes", () => {
  let dir: string;
  const sessions: AgentSession[] = [];

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), "code60-agent-")));
  });

  afterEach(async () => {
    await Promise.all(sessions.splice(0).map((s) => s.stop(0)));
    // Windows refuses to remove a directory until the last stopped process has let go of it.
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  async function start(env: Record<string, string> = {}): Promise<AgentSession> {
    const session = await createAgents({ clientVersion: "0.0.0-test" }).start({
      name: "fake",
      command: [process.execPath, FAKE_AGENT],
      cwd: dir,
      env: { ...(process.env as Record<string, string>), ...env },
    });
    sessions.push(session);
    return session;
  }

  it("runs turns in the worktree and keeps the agent alive between them", async () => {
    const session = await start();
    expect(await session.prompt(steps({ write: { path: "hello.txt", content: "hi" } }))).toBe(
      "end_turn",
    );
    expect(await readFile(join(dir, "hello.txt"), "utf8")).toBe("hi");
    expect(alive(session.pid)).toBe(true);
    expect(await session.prompt("again")).toBe("end_turn");
  });

  it("forwards Mission Control telemetry events when a telemetry sink is provided", async () => {
    const events: string[] = [];
    const session = await createAgents({
      clientVersion: "0.0.0-test",
      telemetry: (kind) => {
        events.push(kind);
      },
    }).start({
      name: "fake",
      command: [process.execPath, FAKE_AGENT],
      cwd: dir,
      env: process.env as Record<string, string>,
    });
    sessions.push(session);
    expect(await session.prompt(steps({ message: "hello telemetry" }))).toBe("end_turn");
    expect(events).toContain("turn_started");
    expect(events).toContain("acp_payload");
    expect(events).toContain("turn_ended");
  });

  it("keeps a bounded stderr tail", async () => {
    const session = await start({ FAKE_AGENT_STDERR: `${"x\n".repeat(35 * 1024)}END` });
    await session.prompt("hi");
    // stdout and stderr are separate pipes, so the turn can end before all of stderr is read.
    await vi.waitFor(() => expect(session.stderrTail().endsWith("END")).toBe(true));
    expect(session.stderrTail().length).toBe(64 * 1024);
  });

  it("drops an oversized stderr line instead of clipping away credential labels", async () => {
    const session = await start({ FAKE_AGENT_STDERR: `api_key=${"x".repeat(70 * 1024)}END` });
    await session.prompt("hi");
    await vi.waitFor(() => expect(session.stderrTail()).toContain("oversized stderr line omitted"));
    expect(session.stderrTail()).not.toContain("END");
    expect(Buffer.byteLength(session.stderrTail())).toBeLessThanOrEqual(64 * 1024);
  });

  it("redacts credentials in actual agent stderr while preserving raw ACP text", async () => {
    const privateText = `api_key=${["synthetic", "credential"].join("-")}`;
    const session = await start({ FAKE_AGENT_STDERR: privateText });
    const updates: AgentUpdate[] = [];
    session.onUpdate((update) => updates.push(update));
    await session.prompt(steps({ message: privateText }));
    await vi.waitFor(() => expect(session.stderrTail()).toBe("api_key=[REDACTED]"));
    expect(updates).toContainEqual({ type: "message", text: privateText });
    expect(
      updates.some((update) => update.type === "acp" && update.payload.includes(privateText)),
    ).toBe(true);
  });

  it("fails the turn when the agent exits", async () => {
    const session = await start();
    await expect(session.prompt(steps({ exit: 3 }))).rejects.toThrow(/exited with code 3|closed/);
  });

  it("reports the auth error from a real process", async () => {
    await expect(start({ FAKE_AGENT_AUTH: "1" })).rejects.toThrow(/Fake is not signed in/);
  });

  it.each(["http", "sse"] as const)(
    "stops the agent after rejecting unsupported %s MCP on new and restore",
    async (type) => {
      const agents = createAgents({ clientVersion: "0.0.0-test" });
      for (const method of ["new", "restore"]) {
        const path = join(dir, `${method}.pid`);
        const spec = {
          name: "fake",
          command: [process.execPath, FAKE_AGENT, "--pid-file", path] as [string, ...string[]],
          cwd: dir,
          mcpServers: [{ type, name: "tools", url: "https://example.com/mcp", headers: [] }],
        };
        await expect(
          method === "new" ? agents.start(spec) : agents.restore?.(spec, "saved-session"),
        ).rejects.toThrow(`does not advertise support for ${type.toUpperCase()} MCP servers`);
        const pid = Number(await readFile(path, "utf8"));
        expect(pid).toBeGreaterThan(0);
        expect(alive(pid)).toBe(false);
      }
    },
  );

  it("fails clearly when the command does not exist", async () => {
    await expect(
      createAgents({ clientVersion: "0.0.0-test" }).start({
        name: "nope",
        command: ["code60-no-such-agent"],
        cwd: dir,
      }),
      // Windows resolves the command on the search path before starting it, and says so.
    ).rejects.toThrow(
      process.platform === "win32"
        ? /could not find 'code60-no-such-agent' on PATH/
        : /could not start 'code60-no-such-agent'/,
    );
  });

  it("kills the whole process group, including a grandchild that ignores SIGTERM", async () => {
    const session = await start();
    const pidFile = join(dir, "grandchild.pid");
    const turn = session.prompt(steps({ grandchild: pidFile }, { hang: "stubborn" }));
    turn.catch(() => {});
    let grandchild = 0;
    for (let i = 0; i < 100 && grandchild === 0; i++) {
      await new Promise((r) => setTimeout(r, 20));
      grandchild = Number(await readFile(pidFile, "utf8").catch(() => "0"));
    }
    expect(alive(grandchild)).toBe(true);
    const started = Date.now();
    await session.stop(300);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect(Date.now() - started).toBeLessThan(7_000);
    expect(alive(session.pid)).toBe(false);
    expect(alive(grandchild)).toBe(false);
    await expect(turn).rejects.toThrow();
  });

  describe("session/close on stop", () => {
    /** Grace given to the hanging-agent stop; the stop may take at most this plus 2 s. */
    const HANG_GRACE_MS = 500;
    const CLOSE_WAIT_BUDGET_MS = 2_000;

    async function startCloseAgent(mode: "answer" | "hang" | "none") {
      const script = join(dir, "close-agent.mjs");
      const log = join(dir, "close-agent.log");
      await writeFile(script, CLOSE_AGENT);
      await writeFile(log, "");
      const session = await createAgents({ clientVersion: "0.0.0-test" }).start({
        name: "fake",
        command: [process.execPath, script, log],
        cwd: dir,
        env: { ...(process.env as Record<string, string>), CLOSE_AGENT_MODE: mode },
      });
      sessions.push(session);
      const lines = async () => (await readFile(log, "utf8")).split("\n").filter(Boolean);
      return { session, lines };
    }

    it("sends session/close to an agent advertising close before its process exits", async () => {
      const { session, lines } = await startCloseAgent("answer");
      await session.stop();
      expect(alive(session.pid)).toBe(false);
      expect(await lines()).toEqual(["close close-session"]);
    });

    it("does not send session/close to an agent that does not advertise it", async () => {
      const { session, lines } = await startCloseAgent("none");
      await session.stop();
      expect(alive(session.pid)).toBe(false);
      expect(await lines()).toEqual([]);
    });

    it("still stops an agent that hangs on close, within grace plus 2 s", async () => {
      const { session, lines } = await startCloseAgent("hang");
      const started = Date.now();
      await session.stop(HANG_GRACE_MS);
      expect(Date.now() - started).toBeLessThan(HANG_GRACE_MS + CLOSE_WAIT_BUDGET_MS);
      expect(alive(session.pid)).toBe(false);
      expect(await lines()).toEqual(["close close-session"]);
    });

    it("sends no session/close while a prompt turn is in progress", async () => {
      const { session, lines } = await startCloseAgent("answer");
      const turn = session.prompt("hi");
      turn.catch(() => {});
      await vi.waitFor(async () => expect(await lines()).toEqual(["prompt"]));
      await session.stop();
      expect(alive(session.pid)).toBe(false);
      expect(await lines()).toEqual(["prompt"]);
      await expect(turn).rejects.toThrow();
    });

    it("sends no session/close on a forced stop", async () => {
      const { session, lines } = await startCloseAgent("answer");
      await session.stop(0);
      expect(alive(session.pid)).toBe(false);
      expect(await lines()).toEqual([]);
    });
  });
});
