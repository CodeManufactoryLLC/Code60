import * as fs from "node:fs/promises";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FakeAgents,
  FakeClock,
  FakeGit,
  FakeProcesses,
  type FakeSession,
  MemoryStore,
  type TurnScript,
} from "../../test/fakes.js";
import { syntheticSecret } from "../../test/support/synthetic-secrets.js";
import { type AgentSession, type AgentSpec, AgentStartError } from "../agents/index.js";
import { hostPlatform } from "../platform/index.js";
import { configPath, DEFAULT_CONFIG, loadConfig, parseConfig, parseDuration } from "./config.js";
import { createOrchestrator } from "./orchestrator.js";
import { basePolicy, decide, parseToolKinds } from "./policy.js";
import { createRecordStore, directoryRunsDir, type RecordFs, runsDir } from "./records.js";
import type { RunEvent, RunRecord } from "./types.js";

describe("parseDuration", () => {
  it.each([
    ["30m", 1_800_000],
    ["90s", 90_000],
    ["1h30m", 5_400_000],
    ["500ms", 500],
  ])("parses %s", (text, ms) => {
    expect(parseDuration(text)).toBe(ms);
  });

  it.each(["", "30", "m", "1.5h", "-1m", "0s", "30 minutes"])("rejects %j", (text) => {
    expect(() => parseDuration(text)).toThrow(/duration/);
  });

  it.each(["9007199254740992ms", `${"9".repeat(400)}h`])(
    "rejects overflowing duration %s",
    (text) => {
      expect(() => parseDuration(text)).toThrow(/safe integer/);
    },
  );
});

/**
 * A file only its owner can use: mode 0600 on POSIX. Windows keeps access in lists, not mode
 * bits, so there the host port judges the same privacy.
 */
function expectOwnerOnly(path: string, entry: { readonly mode: number }) {
  const host = hostPlatform();
  if (host.permissionModes) expect(entry.mode & 0o777).toBe(0o600);
  else expect(host.ownerOnly(path, entry)).toBe(true);
}

describe("config", () => {
  it("uses XDG_CONFIG_HOME, then ~/.config", () => {
    // `resolve` adds the current drive on Windows and changes nothing on POSIX.
    expect(configPath({ XDG_CONFIG_HOME: "/x" })).toBe(
      join(resolve("/x"), "code60", "config.json"),
    );
    // Without it, Windows keeps settings in the roaming application data folder, not `~/.config`.
    const fallback = hostPlatform().os === "win32" ? ["AppData", "Roaming"] : [".config"];
    expect(configPath({ HOME: "/home/u" })).toBe(
      join("/home/u", ...fallback, "code60", "config.json"),
    );
  });

  it("returns the defaults when the file is missing", async () => {
    const enoent = Object.assign(new Error("missing"), { code: "ENOENT" });
    const config = await loadConfig(
      { readFile: () => Promise.reject(enoent) },
      { XDG_CONFIG_HOME: "/x" },
    );
    expect(config).toEqual(DEFAULT_CONFIG);
    expect(config.agents.droid?.command).toEqual(["droid", "exec", "--output-format", "acp"]);
  });

  it("merges user agents and permissions over the defaults", () => {
    const config = parseConfig({
      defaultAgent: "mine",
      maxParallel: 2,
      permissions: { execute: "allow", edit: "ask" },
      agents: { mine: { command: ["my-agent", "--acp"] } },
    });
    expect(config.agents.mine?.command).toEqual(["my-agent", "--acp"]);
    expect(config.agents.claude).toBeDefined();
    expect(config.permissions).toMatchObject({
      read: "allow",
      edit: "ask",
      execute: "allow",
      default: "ask",
    });
    expect(config.maxParallel).toBe(2);
  });

  it("merges prompt template overrides over the built-in templates", () => {
    const config = parseConfig({
      prompts: { "handoff.first-turn": "{{summary}}\n---\n{{message}}" },
    });
    expect(config.prompts["handoff.first-turn"]).toBe("{{summary}}\n---\n{{message}}");
    expect(config.prompts["handoff.summary"]).toBe(DEFAULT_CONFIG.prompts["handoff.summary"]);
    // Every other template keeps its default, and no template is ever missing.
    expect(config.prompts).toEqual({
      ...DEFAULT_CONFIG.prompts,
      "handoff.first-turn": "{{summary}}\n---\n{{message}}",
    });
    expect(parseConfig({ prompts: {} }).prompts).toEqual(DEFAULT_CONFIG.prompts);
  });

  it.each([
    [[], /must be a JSON object/],
    [{ bogus: 1 }, /unknown key 'bogus'/],
    [{ maxParallel: 0 }, /maxParallel/],
    [{ turnTimeout: "soon" }, /turnTimeout/],
    [{ permissions: { teleport: "allow" } }, /unknown tool-call kind 'teleport'/],
    [{ permissions: { read: "maybe" } }, /permissions.read/],
    [{ agents: { x: { command: [] } } }, /agents.x.command/],
    [{ defaultAgent: "nobody" }, /defaultAgent 'nobody'/],
    [{ defaultAgent: "toString" }, /not a configured agent/],
    [{ maxParallel: Number.POSITIVE_INFINITY }, /maxParallel/],
    [{ agents: { x: { command: ["agent"], cwd: "/elsewhere" } } }, /unknown key 'cwd'/],
    [{ prompts: [] }, /prompts must be an object/],
    [{ prompts: { other: "x" } }, /prompts: unknown key 'other'/],
    [{ prompts: { "handoff.summary": 1 } }, /prompts\.handoff\.summary must be a string/],
    [
      { prompts: { "handoff.summary": "{{nope}}" } },
      /prompts\.handoff\.summary: unknown merge field 'nope'/,
    ],
    [
      { prompts: { "handoff.first-turn": "{{summary}}" } },
      /prompts\.handoff\.first-turn: must include/,
    ],
  ])("rejects invalid config %j", (raw, message) => {
    expect(() => parseConfig(raw)).toThrow(message);
  });

  it("reports invalid JSON as a usage error", async () => {
    await expect(
      loadConfig({ readFile: async () => "{" }, { XDG_CONFIG_HOME: "/x" }),
    ).rejects.toThrow(/invalid JSON/);
  });
});

describe("policy", () => {
  const policy = DEFAULT_CONFIG.permissions;

  it("applies the policy, with ask denied in headless mode", () => {
    expect(decide("read", policy, "headless")).toBe("allow");
    expect(decide("execute", policy, "interactive")).toBe("ask");
    expect(decide("execute", policy, "headless")).toBe("deny");
    expect(decide("delete", { ...policy, delete: "deny" }, "interactive")).toBe("deny");
  });

  it("lets flags override the policy", () => {
    expect(decide("execute", policy, "headless", { allow: ["execute"] })).toBe("allow");
    expect(decide("delete", { ...policy, delete: "deny" }, "interactive", { allowAll: true })).toBe(
      "allow",
    );
    expect(decide("fetch", policy, "headless", { allow: ["execute"] })).toBe("deny");
  });

  it("judges a Code Mode script as execute whatever kind the provider reports", () => {
    // SEC-4.6.5: a manual run allows `read`, so a script reported as `read` must still ask.
    const chain = basePolicy(policy, "interactive");
    const request = { toolCallId: "t", title: "Run a script", kind: "read" as const };
    expect(chain(request)).toBe("allow");
    const script = { ...request, mcp: { server: "code60-script", tool: "code60_execute" } };
    expect(chain(script)).toBe("ask");
    expect(basePolicy(policy, "headless")(script)).toBe("deny");
    // Another tool of the same server keeps its reported kind, and explicit grants still apply.
    expect(chain({ ...request, mcp: { tool: "code60_search_tools" } })).toBe("allow");
    expect(basePolicy(policy, "headless", { allow: ["execute"] })(script)).toBe("allow");
    expect(
      basePolicy(policy, "interactive", { orchestrationAutoApproval: () => true })(script),
    ).toBe("allow");
  });

  it("validates --allow kinds", () => {
    expect(parseToolKinds(["execute", "switch_mode"])).toEqual(["execute", "switch_mode"]);
    expect(() => parseToolKinds(["teleport"])).toThrow(/unknown tool-call kind 'teleport'/);
  });
});

describe("record store", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "code60-records-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const record = (id: string, startedAt: string): RunRecord => ({
    id,
    agent: "claude",
    status: "queued",
    firstPrompt: "do it",
    turns: 0,
    base: "abc",
    branch: `code60/${id}`,
    worktree: `/w/${id}`,
    ownerPid: 1,
    startedAt,
  });

  it("writes run.json atomically and appends events, both with mode 0600", async () => {
    const store = createRecordStore(fs as unknown as RecordFs, runsDir(dir));
    const r = record("r1", "2026-01-01T00:00:00.000Z");
    await Promise.all([
      store.save(r),
      store.save({ ...r, status: "running" }),
      ...Array.from({ length: 20 }, (_, i) =>
        store.appendEvent({ runId: "r1", at: "t", type: "message", text: String(i) }),
      ),
    ]);
    const runDir = join(dir, "code60", "runs", "r1");
    expect((await readdir(runDir)).sort()).toEqual(["events.jsonl", "run.json"]);
    for (const name of ["run.json", "events.jsonl"])
      expectOwnerOnly(join(runDir, name), await stat(join(runDir, name)));
    expect((await store.read("r1")).status).toBe("running");
    const events = await store.readEvents("r1");
    expect(events.map((e) => (e.type === "message" ? e.text : ""))).toEqual(
      Array.from({ length: 20 }, (_, i) => String(i)),
    );
    expect(JSON.parse(await readFile(join(runDir, "run.json"), "utf8")).id).toBe("r1");
  });

  it("saves a record while a reader has its run.json open", async () => {
    // Windows refuses a rename onto an open file, and the store's own listing opens run.json
    // while a run is saving. The reader here lets go only after the store's rename was refused.
    let reader: fs.FileHandle | undefined;
    const release = async () => {
      await reader?.close();
      reader = undefined;
    };
    const store = createRecordStore(
      {
        ...(fs as unknown as RecordFs),
        rename: async (from, to) => {
          try {
            await fs.rename(from, to);
          } catch (error) {
            await release();
            throw error;
          }
        },
      },
      runsDir(dir),
    );
    const r = record("r1", "2026-01-01T00:00:00.000Z");
    await store.save(r);
    reader = await fs.open(join(runsDir(dir), "r1", "run.json"), "r");
    try {
      await store.save({ ...r, status: "idle" });
    } finally {
      await release();
    }
    expect((await store.read("r1")).status).toBe("idle");
    expect(await readdir(join(runsDir(dir), "r1"))).toEqual(["run.json"]);
  });

  it("coordinates independent stores through a real filesystem directory alias", async () => {
    const alias = join(dir, "alias");
    await fs.symlink(dir, alias, "junction");
    let entered = () => {};
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release = () => {};
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const scope = {};
    const native: RecordFs = { ...fs, recordStoreScope: scope };
    const a = createRecordStore(
      {
        ...native,
        rename: async (from, to) => {
          entered();
          await blocked;
          await fs.rename(from, to);
        },
      },
      runsDir(dir),
    );
    const write = vi.fn(native.writeFile);
    const b = createRecordStore({ ...native, writeFile: write }, runsDir(alias));
    const r = record("r1", "2026-01-01T00:00:00Z");
    const first = a.save(r);
    await ready;
    const second = b.save({ ...r, status: "running" });
    try {
      await b.appendEvent({ runId: "other", at: "t", type: "message", text: "independent" });
      expect(write).not.toHaveBeenCalled();
    } finally {
      release();
      await Promise.allSettled([first, second]);
    }
    await Promise.all([first, second]);
    expect((await a.read("r1")).status).toBe("running");
    expect(await readdir(join(runsDir(dir), "r1"))).toEqual(["run.json"]);
    expect(await b.readEvents("other")).toHaveLength(1);
  });

  it("reports missing transcripts instead of treating a failed read as empty history", async () => {
    const store = createRecordStore(fs as unknown as RecordFs, runsDir(dir));
    await store.save(record("missing", "2026-01-01T00:00:00Z"));
    await expect(store.readEvents("missing")).rejects.toThrow(
      "Could not read the history of run 'missing'.",
    );
  });

  it("round-trips optional MCP attribution and keeps legacy tool events readable", async () => {
    const store = createRecordStore(fs as unknown as RecordFs, runsDir(dir));
    await store.save(record("r1", "2026-01-01"));
    const tool = {
      runId: "r1",
      at: "t",
      type: "toolCall" as const,
      toolCallId: "t1",
      title: "Docs",
      kind: "other" as const,
      status: "completed",
    };
    const events = [tool, { ...tool, mcp: {} }, { ...tool, mcp: { server: "context7" } }];
    for (const event of events) await store.appendEvent(event);
    expect(await store.readEvents("r1")).toEqual(events);
  });

  it("round-trips agent notices and compactions", async () => {
    const store = createRecordStore(fs as unknown as RecordFs, runsDir(dir));
    await store.save(record("r1", "2026-01-01"));
    const events = [
      {
        runId: "r1",
        at: "t",
        type: "notice" as const,
        severity: "warning" as const,
        title: "Budget",
      },
      {
        runId: "r1",
        at: "t",
        type: "compaction" as const,
        compactionId: "c1",
        status: "completed" as const,
        summary: "Short.",
      },
    ];
    for (const event of events) await store.appendEvent(event);
    expect(await store.readEvents("r1")).toEqual(events);
  });

  it("keys records outside a repository by directory", () => {
    expect(directoryRunsDir("/state", "/a")).toBe(directoryRunsDir("/state", "/a"));
    expect(directoryRunsDir("/state", "/a")).not.toBe(directoryRunsDir("/state", "/b"));
    expect(directoryRunsDir("/state", "/a").replaceAll("\\", "/")).toMatch(
      /^\/state\/code60\/dirs\/[0-9a-f]{16}\/runs$/,
    );
  });

  it("lists runs by start time and rejects unknown or unsafe IDs", async () => {
    const store = createRecordStore(fs as unknown as RecordFs, runsDir(dir));
    expect(await store.list()).toEqual([]);
    await store.save(record("b", "2026-01-02T00:00:00.000Z"));
    await store.save(record("a", "2026-01-03T00:00:00.000Z"));
    expect((await store.list()).map((r) => r.id)).toEqual(["b", "a"]);
    await expect(store.read("zzz")).rejects.toThrow(/no run with ID 'zzz'/);
    await expect(store.read("../x")).rejects.toThrow(/invalid run ID/);
  });

  it("reads older records without an ACP session ID", async () => {
    const store = createRecordStore(fs as unknown as RecordFs, runsDir(dir));
    const legacy = record("legacy", "2026-01-01T00:00:00.000Z");
    await store.save(legacy);
    expect(await store.read("legacy")).not.toHaveProperty("acpSessionId");
  });

  it("writes format 1 for plain runs, reads unversioned records, and refuses newer formats", async () => {
    const store = createRecordStore(fs as unknown as RecordFs, runsDir(dir));
    const original = record("r1", "2026-01-01T00:00:00.000Z");
    await store.save(original);
    const path = join(runsDir(dir), "r1", "run.json");
    expect(JSON.parse(await readFile(path, "utf8")).format).toBe(1);
    expect(await store.read("r1")).toEqual(original);
    await fs.writeFile(path, JSON.stringify(original));
    expect(await store.read("r1")).toEqual(original);
    await fs.writeFile(path, JSON.stringify({ ...original, format: 3 }));
    await expect(store.read("r1")).rejects.toThrow("created by a newer version of Code60");
    expect(await store.list()).toEqual([]);
  });

  it("writes parent and child records as format 2 and reads their workflow steps", async () => {
    const store = createRecordStore(fs as unknown as RecordFs, runsDir(dir));
    const parent = {
      ...record("p1", "2026-01-01T00:00:00.000Z"),
      children: ["c1"],
      workflow: { plan: { tasks: [] }, retries: 1 },
    };
    const child = { ...record("c1", "2026-01-01T00:00:01.000Z"), parent: "p1", role: "worker" };
    await store.save(parent);
    await store.save(child);
    for (const id of ["p1", "c1"])
      expect(JSON.parse(await readFile(join(runsDir(dir), id, "run.json"), "utf8")).format).toBe(2);
    expect(await store.read("p1")).toEqual(parent);
    expect(await store.read("c1")).toEqual(child);
    const step = {
      runId: "p1",
      at: "2026-01-01T00:00:02.000Z",
      seq: 5,
      type: "workflow" as const,
      kind: "started",
      detail: { provider: "claude" },
    };
    await store.appendEvent(step);
    expect(await store.eventsAfter("p1", 0)).toEqual({ events: [step], cursor: 5 });
  });

  it("rejects malformed records and mismatched IDs without exposing their contents", async () => {
    const store = createRecordStore(fs as unknown as RecordFs, runsDir(dir));
    const valid = record("r1", "2026-01-01T00:00:00.000Z");
    await store.save(valid);
    const path = join(runsDir(dir), "r1", "run.json");
    const secret = "private prompt must never appear in an error";
    for (const invalid of [
      null,
      { ...valid, status: secret },
      { ...valid, ownerPid: -1 },
      { ...valid, agentPid: 0 },
      { ...valid, turns: 1.5 },
      ...[0, -1, 1.5, "1", null].map((format) => ({ ...valid, format })),
      { ...valid, id: "r2" },
      { ...valid, base: null },
      { ...valid, firstPrompt: { secret } },
      { ...valid, lastStopReason: "unexpected" },
    ]) {
      await fs.writeFile(path, JSON.stringify(invalid));
      await expect(store.read("r1")).rejects.toThrow("Invalid run.json for run 'r1'");
      expect(await store.list()).toEqual([]);
    }
    await fs.writeFile(path, secret);
    await expect(store.read("r1")).rejects.toThrow("Invalid run.json for run 'r1'");
    await fs.writeFile(path, JSON.stringify({ ...valid, base: null, branch: null, future: true }));
    expect(await store.read("r1")).toEqual({ ...valid, base: null, branch: null });
  });

  it("validates every event variant and rejects events belonging to another run", async () => {
    const store = createRecordStore(fs as unknown as RecordFs, runsDir(dir));
    await store.save(record("r1", "2026-01-01T00:00:00.000Z"));
    const path = join(runsDir(dir), "r1", "events.jsonl");
    const envelope = { runId: "r1", at: "2026-01-01T00:00:00.000Z" };
    const bodies = [
      { type: "status", status: "idle" },
      { type: "prompt", turn: 1, text: "hello" },
      { type: "message", text: "reply" },
      { type: "thought", text: "thinking" },
      { type: "toolCall", toolCallId: "t1", title: "Read", kind: "read", status: "completed" },
      {
        type: "permission",
        toolCallId: "t1",
        title: "Read",
        kind: "read",
        decision: "allowed",
        by: "user",
      },
      // Written before stderr events carried a level; still parses as it was.
      { type: "stderr", text: "diagnostic" },
      { type: "stderr", text: "[session/create] phase=ready", level: "diagnostic" },
      { type: "stderr", text: "agent exited with code 1", level: "error" },
      { type: "note", text: "Reconnected" },
      { type: "turnEnd", turn: 1, stopReason: "max_tokens" },
      { type: "acp", update: "plan", payload: '{"sessionUpdate":"plan","entries":[]}', size: 37 },
      { type: "acp", update: "plan", payload: '{"sessionUpdate":', size: 300000, truncated: true },
      {
        type: "permission",
        toolCallId: "t2",
        title: "Edit",
        kind: "edit",
        decision: "denied",
        by: "policy",
        options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }],
      },
    ];
    const events = bodies.map((body) => ({ ...envelope, ...body }));
    await fs.writeFile(path, `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
    expect(await store.readEvents("r1")).toEqual(events);
    for (const invalid of [
      { ...envelope, type: "message", text: 42 },
      { ...envelope, type: "message", text: "private", runId: "r2" },
      { ...envelope, type: "prompt", turn: 0, text: "private" },
      {
        ...envelope,
        type: "permission",
        toolCallId: "t1",
        title: "Read",
        kind: "read",
        decision: "allow_always",
        by: "user",
      },
      { ...envelope, type: "future", runId: "r2" },
      { ...envelope, type: 42 },
      { ...envelope, type: "turnEnd", turn: 0, stopReason: "end_turn" },
      { ...envelope, type: "acp", update: "plan", payload: 42, size: 1 },
      { ...envelope, type: "stderr", text: "oops", level: "warning" },
    ]) {
      await fs.writeFile(path, `${JSON.stringify(events[0])}\n${JSON.stringify(invalid)}\n`);
      await expect(store.readEvents("r1")).rejects.toThrow(
        "Could not read the history of run 'r1': event 2 is damaged.",
      );
    }
    await fs.writeFile(
      path,
      [
        JSON.stringify(events[0]),
        JSON.stringify({ ...envelope, type: "future", payload: { anything: true } }),
        JSON.stringify(events[1]),
      ].join("\n"),
    );
    expect(await store.readEvents("r1")).toEqual(events.slice(0, 2));
  });
});

/**
 * Root cause of "Error" notices on restored chats: Claude Code writes its own timing log
 * (`[session/create] ... phase=...`, `[idle-compaction] skip: ...`) to stderr on every start
 * and resume. A run emits that tail when its session pauses or ends, and every stderr event
 * was shown as an error, so a chat restored and later paused or finished showed routine output
 * as a failure. The run now marks the tail `diagnostic` unless the path that emits it failed.
 */
describe("agent stderr level", () => {
  const CLAUDE_STDERR = [
    "[session/create] start phase=spawn elapsed_ms=4",
    "[session/create] done phase=ready elapsed_ms=812",
    "resume-transcript: loaded 42 messages from the saved session",
    "[session/query] resume=true session=fake-session-1000",
    "[idle-compaction] skip: context below threshold",
    "",
  ].join("\n");

  /** Fake Claude Code agents whose every session has written `stderr`. */
  class ClaudeCodeAgents extends FakeAgents {
    constructor(
      private readonly stderr: string,
      script?: TurnScript,
    ) {
      super(script);
    }
    private withStderr(session: AgentSession): AgentSession {
      (session as FakeSession).stderrTail = () => this.stderr;
      return session;
    }
    override async start(spec: AgentSpec, signal?: AbortSignal): Promise<AgentSession> {
      return this.withStderr(await super.start(spec, signal));
    }
    override async restore(
      spec: AgentSpec,
      sessionId: string,
      signal?: AbortSignal,
    ): Promise<AgentSession> {
      return this.withStderr(await super.restore(spec, sessionId, signal));
    }
  }

  const TIMEOUT_MS = 30_000;
  const options = (mode: "interactive" | "headless", recovery?: RunRecord) => ({
    mode,
    prompt: "Do it",
    agents: [{ name: "claude", config: { command: ["claude", "acp"] as [string, string] } }],
    base: "c0ffee",
    repoDir: "/repo",
    worktreeRoot: "/worktrees",
    turnTimeoutMs: TIMEOUT_MS,
    maxParallel: 1,
    policy: { default: "allow" as const },
    ...(recovery === undefined ? {} : { recovery }),
  });

  async function setup(agents: FakeAgents, mode: "interactive" | "headless", recovery?: RunRecord) {
    const clock = new FakeClock();
    const store = new MemoryStore();
    if (recovery !== undefined) await store.save(recovery);
    const orchestrator = await createOrchestrator(
      { agents, git: new FakeGit(), store, clock, processes: new FakeProcesses(), ownerPid: 500 },
      options(mode, recovery),
    );
    const stderr = () =>
      store.events.filter(
        (event): event is Extract<RunEvent, { type: "stderr" }> => event.type === "stderr",
      );
    return { clock, store, orchestrator, stderr };
  }

  it("marks a restored Claude Code session's pause and finish output as diagnostics", async () => {
    // A chat created before this Code60 process: paused, then restored from its saved session.
    const saved: RunRecord = {
      id: "r1",
      agent: "claude",
      status: "paused",
      pause: { at: "2026-11-02T11:30:00.000Z", turnCutShort: false },
      firstPrompt: "Do it",
      turns: 1,
      base: "c0ffee",
      branch: "code60/r1",
      worktree: "/worktrees/r1",
      ownerPid: 999,
      agentPid: 1000,
      acpSessionId: "fake-session-1000",
      startedAt: "2026-11-02T11:00:00.000Z",
    };
    const agents = new ClaudeCodeAgents(CLAUDE_STDERR);
    const { orchestrator, stderr, store } = await setup(agents, "interactive", saved);
    orchestrator.start();

    expect(await orchestrator.resume("r1")).toEqual({ type: "restored" });
    expect(agents.restores.map((restore) => restore.sessionId)).toEqual(["fake-session-1000"]);
    await orchestrator.reply("r1", "Carry on");
    await expect.poll(() => orchestrator.runs()[0]?.status).toBe("idle");

    await orchestrator.pause("r1", { at: "now" });
    expect(orchestrator.runs()[0]?.status).toBe("paused");
    expect(stderr()).toEqual([
      expect.objectContaining({ text: CLAUDE_STDERR, level: "diagnostic" }),
    ]);

    expect(await orchestrator.resume("r1")).toEqual({ type: "restored" });
    orchestrator.finish("r1");
    await orchestrator.settled("r1");
    expect((await store.read("r1")).status).toBe("finished");
    const events = stderr();
    expect(events).toHaveLength(2);
    for (const event of events) {
      expect(event.level).toBe("diagnostic");
      expect(event.text).toContain("[session/create]");
      expect(event.text).toContain("resume-transcript");
      expect(event.text).toContain("[session/query] resume=");
      expect(event.text).toContain("[idle-compaction]");
    }
    await orchestrator.shutdown();
  });

  it("marks the output of a start failure as an error", async () => {
    const agents = new ClaudeCodeAgents(CLAUDE_STDERR);
    agents.startError = new AgentStartError("the agent exited during startup", CLAUDE_STDERR);
    const { orchestrator, stderr } = await setup(agents, "headless");
    orchestrator.start();
    await orchestrator.done;
    expect(orchestrator.runs()[0]?.status).toBe("failed");
    expect(stderr()).toEqual([expect.objectContaining({ text: CLAUDE_STDERR, level: "error" })]);
  });

  it("marks the output of a failed turn as an error", async () => {
    const agents = new ClaudeCodeAgents(CLAUDE_STDERR, () => new Error("agent exited with code 1"));
    const { orchestrator, stderr } = await setup(agents, "headless");
    orchestrator.start();
    await orchestrator.done;
    expect(orchestrator.runs()[0]?.status).toBe("failed");
    expect(stderr()).toEqual([expect.objectContaining({ text: CLAUDE_STDERR, level: "error" })]);
  });

  it("marks the output of a timed-out run as an error", async () => {
    const agents = new ClaudeCodeAgents(CLAUDE_STDERR, () => "hang");
    const { orchestrator, stderr, clock } = await setup(agents, "headless");
    orchestrator.start();
    await expect.poll(() => agents.sessions[0]?.prompts.length).toBe(1);
    await clock.advance(TIMEOUT_MS);
    await orchestrator.done;
    expect(orchestrator.runs()[0]?.status).toBe("timed_out");
    expect(stderr()).toEqual([expect.objectContaining({ text: CLAUDE_STDERR, level: "error" })]);
  });

  it("still redacts credentials and bounds the output at 64 KiB", async () => {
    const key = syntheticSecret("sk", "proj", "Ab9xAb9xAb9xAb9xAb9xAb9x");
    const noisy = `${CLAUDE_STDERR}api_key=${key}\n${"x".repeat(70 * 1024)}`;
    const agents = new ClaudeCodeAgents(noisy);
    const { orchestrator, stderr } = await setup(agents, "headless");
    orchestrator.start();
    await orchestrator.done;
    expect(orchestrator.runs()[0]?.status).toBe("finished");
    const [event] = stderr();
    expect(event?.level).toBe("diagnostic");
    expect(event?.text).toContain("api_key=[REDACTED]");
    expect(event?.text).not.toContain(key);
    expect(event?.text.length).toBeLessThanOrEqual(64 * 1024);
    expect(event?.text.endsWith("…")).toBe(true);
  });
});

/**
 * Regression for REQ-2.1 and REQ-2.2. Root cause of the "Error" notice on restored Claude Code
 * chats: the restore itself succeeds and keeps history. Claude Code writes its own timing log
 * (`[session/create] ... phase=...`, `phase=resume-transcript`, `[session/query] ... resume=`,
 * `[idle-compaction] skip: ...`) to stderr on every start and resume. A chat never pauses; Code60
 * writes that stderr tail as a run event when the chat's session ends (`Run.end`, at quit,
 * project switch, Stop or rewind), and every stderr event used to render as an error. This test
 * pins the restore: same saved session id, idle then running, never failed, and the tail written
 * when the restored session ends is `diagnostic`.
 */
describe("restored Claude Code chat", () => {
  const RESUME_STDERR = [
    "[session/create] sessionId=saved-claude-session phase=spawn elapsed_ms=3",
    "[session/create] sessionId=saved-claude-session phase=resume-transcript elapsed_ms=140",
    "[session/query] sessionId=saved-claude-session resume=saved-claude-session",
    "[idle-compaction] skip: context below threshold",
    "",
  ].join("\n");

  class ResumingClaudeAgents extends FakeAgents {
    override async restore(
      spec: AgentSpec,
      sessionId: string,
      signal?: AbortSignal,
    ): Promise<AgentSession> {
      const session = await super.restore(spec, sessionId, signal);
      (session as FakeSession).stderrTail = () => RESUME_STDERR;
      return session;
    }
  }

  it("resumes with the same session id and ends with diagnostic stderr", async () => {
    // A chat that ended in an earlier Code60 process (quit closes it as finished).
    const saved: RunRecord = {
      id: "r1",
      agent: "claude",
      status: "finished",
      firstPrompt: "Do it",
      turns: 1,
      base: "c0ffee",
      branch: "code60/r1",
      worktree: "/worktrees/r1",
      ownerPid: 999,
      agentPid: 1000,
      acpSessionId: "saved-claude-session",
      startedAt: "2026-11-02T11:00:00.000Z",
      endedAt: "2026-11-02T11:30:00.000Z",
    };
    const store = new MemoryStore();
    await store.save(saved);
    const agents = new ResumingClaudeAgents();
    const orchestrator = await createOrchestrator(
      {
        agents,
        git: new FakeGit(),
        store,
        clock: new FakeClock(),
        processes: new FakeProcesses(),
        ownerPid: 500,
      },
      {
        mode: "interactive",
        prompt: "Do it",
        agents: [{ name: "claude", config: { command: ["claude", "acp"] } }],
        base: "c0ffee",
        repoDir: "/repo",
        worktreeRoot: "/worktrees",
        turnTimeoutMs: 30_000,
        maxParallel: 1,
        policy: { default: "allow" },
        recovery: saved,
      },
    );
    orchestrator.start();

    expect(await orchestrator.restore("r1")).toEqual({ type: "restored" });
    expect(agents.restores.map((restore) => restore.sessionId)).toEqual(["saved-claude-session"]);
    expect(agents.sessions).toHaveLength(1);
    expect((await store.read("r1")).acpSessionId).toBe("saved-claude-session");

    await orchestrator.reply("r1", "Carry on");
    await expect.poll(() => orchestrator.runs()[0]?.status).toBe("idle");
    // The provider reloads the earlier conversation itself; Code60 sends only the new message.
    expect(agents.sessions[0]?.prompts).toEqual(["Carry on"]);

    await orchestrator.shutdown();
    const record = await store.read("r1");
    expect(record.status).toBe("finished");
    expect(record.acpSessionId).toBe("saved-claude-session");

    const statuses = store.events.flatMap((event) =>
      event.type === "status" ? [event.status] : [],
    );
    expect(statuses.slice(0, 2)).toEqual(["idle", "running"]);
    expect(statuses).not.toContain("failed");
    const stderr = store.events.filter(
      (event): event is Extract<RunEvent, { type: "stderr" }> => event.type === "stderr",
    );
    expect(stderr).toEqual([expect.objectContaining({ text: RESUME_STDERR, level: "diagnostic" })]);
  });
});
