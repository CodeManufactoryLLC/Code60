import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type AgentSession,
  type AgentSpec,
  AgentStartError,
  type Agents,
  type AgentUpdate,
  type PermissionHandler,
  type StopReason,
} from "../agents/index.js";
import { renderGlobalRules } from "../contracts/index.js";
import { createGit } from "../git/index.js";
import { checkoutLocks } from "./kernel/index.js";
import { RUN_RECORD_FORMAT } from "./version.js";
import {
  parseWorkflowAgentJson,
  WorkflowEngine,
  WorkflowProviderError,
} from "./workflow-engine.js";

const until = async (check: () => void) => vi.waitFor(check, { timeout: 10_000, interval: 20 });

interface TurnContext {
  sessionId: string;
  spec: AgentSpec;
  prompt: string;
  emit: (update: AgentUpdate) => void;
  askPermission: (
    request: Parameters<PermissionHandler>[0],
    signal?: AbortSignal,
  ) => ReturnType<PermissionHandler>;
}

type TurnHandler = (ctx: TurnContext) => Promise<StopReason | void> | StopReason | void;

function createStubAgents(handler: TurnHandler, options: { restore?: boolean } = {}) {
  const started: { sessionId: string; spec: AgentSpec; stopped: boolean; restored: boolean }[] = [];
  const open = (spec: AgentSpec, restoreId?: string): AgentSession => {
    {
      const sessionId = restoreId ?? randomUUID();
      const record = { sessionId, spec, stopped: false, restored: restoreId !== undefined };
      started.push(record);
      const listeners = new Set<(update: AgentUpdate) => void>();
      let permHandler: PermissionHandler | undefined;
      let resolveExit: () => void = () => {};
      const exited = new Promise<void>((resolve) => {
        resolveExit = resolve;
      });
      const session: AgentSession = {
        sessionId,
        pid: 12345,
        exited,
        onUpdate(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        onPermission(fn) {
          permHandler = fn;
        },
        async prompt(text) {
          const emit = (u: AgentUpdate) => {
            for (const listener of listeners) listener(u);
          };
          const askPermission: TurnContext["askPermission"] = async (req, signal) => {
            if (!permHandler) return "deny";
            return permHandler(req, signal ?? new AbortController().signal);
          };
          const res = await handler({ sessionId, spec, prompt: text, emit, askPermission });
          return res ?? "end_turn";
        },
        async cancel() {},
        async stop() {
          record.stopped = true;
          resolveExit();
        },
        stderrTail: () => "",
      };
      return session;
    }
  };
  const agents: Agents = {
    start: async (spec) => open(spec),
    ...(options.restore ? { restore: async (spec, sessionId) => open(spec, sessionId) } : {}),
  };
  return { agents, started };
}

describe("WorkflowEngine", () => {
  let dir: string;
  let repo: string;
  let stateDir: string;
  let engine: WorkflowEngine | undefined;

  const resolveProvider = (providerId: string, cwd: string): AgentSpec => {
    if (providerId === "unknown") {
      throw new WorkflowProviderError(`Unknown provider: ${providerId}`);
    }
    return { name: providerId, command: ["fake-agent", providerId], cwd };
  };

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "code60-workflow-engine-")));
    repo = join(dir, "repo");
    stateDir = join(dir, "state");
    mkdirSync(stateDir, { recursive: true });
    execFileSync("git", ["init", "-q", repo]);
    writeFileSync(join(repo, "file.txt"), "initial\n");
    execFileSync("git", ["-C", repo, "add", "file.txt"]);
    execFileSync("git", [
      "-C",
      repo,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "initial",
    ]);
  });

  afterEach(async () => {
    await engine?.close();
    engine = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  it("parses direct JSON, trailing JSON after prose fences, and unfenced multi-line JSON", () => {
    expect(parseWorkflowAgentJson('{"kind":"result","summary":"ok"}')).toEqual({
      kind: "result",
      summary: "ok",
    });
    expect(
      parseWorkflowAgentJson(
        'Checked config:\n```json\n{"unrelated":true}\n```\n{"kind":"result","summary":"final"}',
      ),
    ).toEqual({ kind: "result", summary: "final" });
    expect(
      parseWorkflowAgentJson('Done.\n{\n  "kind": "result",\n  "summary": "multiline"\n}'),
    ).toEqual({ kind: "result", summary: "multiline" });
  });

  it("executes worker, handles verifier rejection with same-worker repair, accepts diff, and enforces provider idempotency", async () => {
    const workerSessions: string[] = [];
    let attempt = 0;
    const { agents } = createStubAgents(async ({ sessionId, prompt, emit }) => {
      const isWorker = prompt.startsWith("Implement");
      if (isWorker) {
        workerSessions.push(sessionId);
        attempt++;
        emit({ type: "message", text: "Working on task." });
        emit({
          type: "toolCall",
          toolCallId: "t1",
          title: "Write file",
          kind: "edit",
          status: "completed",
        });
        writeFileSync(join(repo, "out.txt"), `attempt-${attempt}\n`);
        emit({
          type: "message",
          text: JSON.stringify({ kind: "result", summary: `done-${attempt}` }),
        });
        return "end_turn" as const;
      }
      if (attempt === 1) {
        emit({
          type: "message",
          text: JSON.stringify({
            kind: "verdict",
            decision: "reject",
            reason: "Need attempt 2",
          }),
        });
        return "end_turn" as const;
      }
      emit({
        type: "message",
        text: JSON.stringify({
          kind: "verdict",
          decision: "accept",
          reason: "Verified attempt 2",
          checks: [{ command: "npm test", passed: true, evidence: "all green" }],
        }),
      });
      return "end_turn" as const;
    });

    engine = new WorkflowEngine(stateDir, agents, resolveProvider);
    const plan = {
      repository: repo,
      provider: "kiro",
      confirmed: true as const,
      idempotencyKey: "key-1",
      tasks: [
        {
          name: "Build feature",
          instructions: "Write out.txt",
          verify: "Verify out.txt",
          checks: ["npm test"],
        },
      ],
    };
    const started = await engine.start(plan);
    expect(started.provider).toBe("kiro");
    expect((await engine.start(plan)).runId).toBe(started.runId);
    await expect(engine.start({ ...plan, provider: "codex" })).rejects.toThrow(
      "This key belongs to a different workflow.",
    );

    await until(() => expect(engine?.status(started.runId).status).toBe("completed"));
    const done = engine.status(started.runId);
    expect(done.provider).toBe("kiro");
    expect(done.result).toBe("done-2");
    expect(done.verdict?.decision).toBe("accept");
    // Same worker session handled the repair turn.
    expect(workerSessions).toHaveLength(2);
    expect(workerSessions[0]).toBe(workerSessions[1]);

    const diff = engine.diff(started.runId, 0);
    expect(Buffer.from(diff.content, "base64").toString("utf8")).toContain("attempt-2");
    const events = await engine.events(started.runId, 0);
    expect(events.some((e) => e.kind === "repair_requested")).toBe(true);
    expect(events.some((e) => e.kind === "tool")).toBe(true);
  });

  it("leads worker and verifier turns with the global rules as they are at each turn", async () => {
    const prompts: string[] = [];
    let rules = "Use metric units.";
    const { agents } = createStubAgents(async ({ prompt, emit }) => {
      prompts.push(prompt);
      const worker = prompt.includes("Implement the assigned task");
      emit({
        type: "message",
        text: JSON.stringify(
          worker
            ? { kind: "result", summary: "done" }
            : { kind: "verdict", decision: "accept", reason: "good" },
        ),
      });
      // A change saved during the worker turn reaches the verifier turn.
      if (worker) rules = "Be brief.";
      return "end_turn" as const;
    });
    engine = new WorkflowEngine(stateDir, agents, resolveProvider, undefined, {
      globalRules: () => rules,
    });
    const started = await engine.start({
      repository: repo,
      provider: "kiro",
      confirmed: true as const,
      idempotencyKey: "rules-1",
      tasks: [{ name: "Build", instructions: "Write out.txt", verify: "Verify out.txt" }],
    });
    await until(() => expect(engine?.status(started.runId).status).toBe("completed"));
    expect(prompts).toHaveLength(2);
    expect(
      prompts[0]?.startsWith(
        `${renderGlobalRules("Use metric units.")}\n\nImplement the assigned task`,
      ),
    ).toBe(true);
    expect(
      prompts[1]?.startsWith(`${renderGlobalRules("Be brief.")}\n\nIndependently verify`),
    ).toBe(true);
  });

  it("offers and selects only once-only permission options, and cancels without allow_once (SEC-2.2)", async () => {
    const once = { optionId: "once-1", name: "Allow once", kind: "allow_once" } as const;
    const always = { optionId: "always-1", name: "Allow always", kind: "allow_always" } as const;
    const deny = { optionId: "deny-1", name: "Deny", kind: "reject_once" } as const;
    const optionsByCase: Record<string, readonly (typeof once | typeof always | typeof deny)[]> = {
      "case-autoonce": [always, once, deny],
      "case-autonone": [],
      "case-autoalways": [always, deny],
      "case-manual": [always, once, deny],
      "case-manualnoreject": [always, once],
      "case-manualalways": [always, deny],
    };
    const selected = new Map<string, unknown>();
    const { agents } = createStubAgents(async ({ prompt, emit, askPermission }) => {
      if (prompt.startsWith("Implement")) {
        const key = /case-[a-z]+/.exec(prompt)?.[0] ?? "unknown";
        const answer = await askPermission({
          toolCallId: "p1",
          title: "Run tests",
          kind: "execute",
          options: [...(optionsByCase[key] ?? [])],
        });
        selected.set(key, answer);
        emit({ type: "message", text: JSON.stringify({ kind: "result", summary: "ok" }) });
      } else {
        emit({
          type: "message",
          text: JSON.stringify({ kind: "verdict", decision: "accept", reason: "good" }),
        });
      }
      return "end_turn" as const;
    });

    engine = new WorkflowEngine(stateDir, agents, resolveProvider);
    const start = (key: string, autoApprove: boolean) =>
      engine!.start({
        repository: repo,
        provider: "codex",
        confirmed: true,
        idempotencyKey: key,
        autoApprove,
        tasks: [{ name: key, instructions: key, verify: "V" }],
      });
    const completed = async (runId: string) =>
      until(() => expect(engine?.status(runId).status).toBe("completed"));
    const neverAsked = async (runId: string) =>
      expect((await engine!.events(runId, 0)).some((e) => e.kind === "needs_input")).toBe(false);
    const mentionsAlways = async (runId: string) =>
      (await engine!.events(runId, 0)).some((e) => JSON.stringify(e).includes("always-1"));

    // Auto-approve answers a plain "allow", which the ACP client maps to allow_once even when
    // allow_always is listed first; no answer can name an option (SEC-2.2.1).
    const autoOnce = await start("case-autoonce", true);
    await completed(autoOnce.runId);
    expect(selected.get("case-autoonce")).toBe("allow");

    // A request with no options at all is a plain allow.
    const autoNone = await start("case-autonone", true);
    await completed(autoNone.runId);
    expect(selected.get("case-autonone")).toBe("allow");

    // No allow_once on offer: nobody is asked (the K3 gate decides by policy). Auto-approve
    // answers the plain "allow" that the ACP client turns into cancelled when no allow_once
    // option exists (SEC-2.2.2); without auto-approve the gate denies.
    for (const [key, autoApprove, answer, chosen] of [
      ["case-autoalways", true, "allow", "cancelled"],
      ["case-manualalways", false, "deny", "deny-1"],
    ] as const) {
      const run = await start(key, autoApprove);
      await completed(run.runId);
      await neverAsked(run.runId);
      expect(selected.get(key)).toBe(answer);
      expect(
        (await engine.events(run.runId, 0)).some(
          (e) =>
            e.kind === "permission" && e.detail.selected === chosen && e.detail.by === "policy",
        ),
      ).toBe(true);
    }

    // A person is offered only allow_once and reject_once, never allow_always (SEC-2.2.1).
    const manual = await start("case-manual", false);
    await until(() => expect(engine?.status(manual.runId).status).toBe("needs_input"));
    const decision = engine.status(manual.runId).decision!;
    expect(decision.options?.map((o) => o.id)).toEqual(["once-1", "deny-1"]);
    expect(() => engine?.answer(manual.runId, decision.id, "always-1")).toThrow(
      "Select one of the offered option IDs.",
    );
    engine.answer(manual.runId, decision.id, "deny-1");
    await completed(manual.runId);
    expect(selected.get("case-manual")).toBe("deny");

    // Without reject_once, Deny is still offered and answers a plain "deny".
    const noReject = await start("case-manualnoreject", false);
    await until(() => expect(engine?.status(noReject.runId).status).toBe("needs_input"));
    const noRejectDecision = engine.status(noReject.runId).decision!;
    expect(noRejectDecision.options?.map((o) => o.id)).toEqual(["once-1", "deny"]);
    engine.answer(noReject.runId, noRejectDecision.id, "deny");
    await completed(noReject.runId);
    expect(selected.get("case-manualnoreject")).toBe("deny");

    for (const run of [autoOnce, autoNone, manual, noReject]) {
      expect(await mentionsAlways(run.runId)).toBe(false);
    }
  });

  it("fails fast without burning retries on AgentStartError with authRequired", async () => {
    let starts = 0;
    const agents: Agents = {
      async start() {
        starts++;
        throw new AgentStartError("Provider requires login", "", true);
      },
    };
    engine = new WorkflowEngine(stateDir, agents, resolveProvider);
    const run = await engine.start({
      repository: repo,
      provider: "opencode",
      confirmed: true,
      idempotencyKey: "auth-fail",
      retries: 3,
      tasks: [{ name: "T1", instructions: "I", verify: "V" }],
    });
    await until(() => expect(engine?.status(run.runId).status).toBe("failed"));
    expect(starts).toBe(1);
    expect(engine.status(run.runId).attempts).toHaveLength(1);
    expect(engine.status(run.runId).reason).toContain("Provider requires login");
  });

  it("pauses cleanly, survives restart as paused, and resumes fresh", async () => {
    let hang = true;
    const { agents } = createStubAgents(async ({ prompt, emit }) => {
      if (hang) {
        await new Promise(() => {});
      }
      if (prompt.startsWith("Implement")) {
        emit({ type: "message", text: JSON.stringify({ kind: "result", summary: "resumed" }) });
      } else {
        emit({
          type: "message",
          text: JSON.stringify({ kind: "verdict", decision: "accept", reason: "ok" }),
        });
      }
      return "end_turn" as const;
    });

    engine = new WorkflowEngine(stateDir, agents, resolveProvider);
    const run = await engine.start({
      repository: repo,
      provider: "claude",
      confirmed: true,
      idempotencyKey: "pause-1",
      retries: 0,
      tasks: [{ name: "Pause task", instructions: "I", verify: "V" }],
    });
    await until(async () =>
      expect((await engine!.events(run.runId, 0)).some((e) => e.kind === "turn_started")).toBe(
        true,
      ),
    );
    const paused = await engine.pause(run.runId);
    expect(paused.status).toBe("paused");
    await engine.close();

    hang = false;
    engine = new WorkflowEngine(stateDir, agents, resolveProvider);
    await engine.ready;
    expect(engine.status(run.runId).status).toBe("paused");
    engine.resume(run.runId);
    await until(() => expect(engine?.status(run.runId).status).toBe("completed"));
    expect(engine.status(run.runId).result).toBe("resumed");
  });

  it("withdraws stale permission prompts on restart and resumes the task to completion (#367)", async () => {
    let requirePermission = true;
    const { agents } = createStubAgents(async ({ prompt, emit, askPermission }) => {
      if (prompt.startsWith("Implement")) {
        if (requirePermission) {
          await askPermission({
            toolCallId: "p-restart",
            title: "Run deploy check",
            kind: "execute",
            options: [
              { optionId: "allow-1", name: "Allow", kind: "allow_once" },
              { optionId: "deny-1", name: "Deny", kind: "reject_once" },
            ],
          });
          return "cancelled" as const;
        }
        emit({
          type: "message",
          text: JSON.stringify({ kind: "result", summary: "recovered-after-restart" }),
        });
      } else {
        emit({
          type: "message",
          text: JSON.stringify({ kind: "verdict", decision: "accept", reason: "verified" }),
        });
      }
      return "end_turn" as const;
    });

    engine = new WorkflowEngine(stateDir, agents, resolveProvider);
    const run = await engine.start({
      repository: repo,
      provider: "claude",
      confirmed: true,
      idempotencyKey: "perm-restart",
      autoApprove: false,
      tasks: [{ name: "Restart task", instructions: "I", verify: "V" }],
    });
    await until(() => expect(engine?.status(run.runId).status).toBe("needs_input"));
    expect(engine.status(run.runId).decision?.options).toHaveLength(2);
    await engine.close();

    // After restart, the old session-scoped permission cannot be answered; engine must withdraw and resume.
    requirePermission = false;
    engine = new WorkflowEngine(stateDir, agents, resolveProvider);
    await engine.ready;
    await until(() => expect(engine?.status(run.runId).status).toBe("completed"));
    expect(engine.status(run.runId).result).toBe("recovered-after-restart");
    expect(engine.status(run.runId).decision).toBeUndefined();
  });

  it("restores running status when an ACP permission signal aborts mid-turn (#367)", async () => {
    const permAbort = new AbortController();
    const { agents } = createStubAgents(async ({ prompt, emit, askPermission }) => {
      if (prompt.startsWith("Implement")) {
        const answer = await askPermission(
          {
            toolCallId: "p-abort",
            title: "Run linter",
            kind: "execute",
            options: [{ optionId: "allow-1", name: "Allow", kind: "allow_once" }],
          },
          permAbort.signal,
        );
        expect(answer).toBe("deny");
        emit({
          type: "message",
          text: JSON.stringify({ kind: "result", summary: "continued-after-abort" }),
        });
      } else {
        emit({
          type: "message",
          text: JSON.stringify({ kind: "verdict", decision: "accept", reason: "ok" }),
        });
      }
      return "end_turn" as const;
    });

    engine = new WorkflowEngine(stateDir, agents, resolveProvider);
    const run = await engine.start({
      repository: repo,
      provider: "claude",
      confirmed: true,
      idempotencyKey: "perm-abort",
      autoApprove: false,
      tasks: [{ name: "Abort task", instructions: "I", verify: "V" }],
    });
    await until(() => expect(engine?.status(run.runId).status).toBe("needs_input"));
    permAbort.abort();
    await until(() => expect(engine?.status(run.runId).status).toBe("completed"));
    expect(engine.status(run.runId).result).toBe("continued-after-abort");
    expect((await engine.events(run.runId, 0)).some((e) => e.kind === "permission_aborted")).toBe(
      true,
    );
  });

  describe("on run records (KB-ARCH-013 section 2.3)", () => {
    const reply = (emit: TurnContext["emit"], prompt: string, summary = "ok") =>
      emit({
        type: "message",
        text: JSON.stringify(
          prompt.includes("Implement the assigned task")
            ? { kind: "result", summary }
            : { kind: "verdict", decision: "accept", reason: "good" },
        ),
      });
    const plan = (key: string, extra: object = {}) => ({
      repository: repo,
      provider: "claude",
      confirmed: true as const,
      idempotencyKey: key,
      tasks: [{ name: "Task", instructions: "I", verify: "V" }],
      ...extra,
    });
    const readRecord = (id: string) =>
      JSON.parse(readFileSync(join(stateDir, "runs", id, "run.json"), "utf8"));
    const readLedger = (id: string) =>
      readFileSync(join(stateDir, "runs", id, "events.jsonl"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));

    it("saves a workflow as a parent record and each session as a linked child run", async () => {
      const { agents } = createStubAgents(async ({ prompt, emit }) => reply(emit, prompt));
      engine = new WorkflowEngine(stateDir, agents, resolveProvider);
      const run = await engine.start(plan("records"));
      await until(() => expect(engine?.status(run.runId).status).toBe("completed"));
      await engine.close();

      const parent = readRecord(run.runId);
      expect(parent).toMatchObject({
        format: RUN_RECORD_FORMAT,
        status: "finished",
        agent: "claude",
        worktree: repo,
        base: null,
        branch: null,
        turns: 2,
      });
      expect(RUN_RECORD_FORMAT).toBe(2);
      expect(parent.parent).toBeUndefined();
      expect(parent.workflow.plan.workspace).toBe("direct");
      expect(parent.children).toHaveLength(2);
      const children = parent.children.map(readRecord);
      expect(children.map((child: { role: string }) => child.role)).toEqual(["worker", "verifier"]);
      for (const child of children) {
        expect(child).toMatchObject({ parent: run.runId, status: "finished", turns: 1 });
        expect(child.endedAt).toBeDefined();
        const types = readLedger(child.id).map((event: { type: string }) => event.type);
        expect(types).toEqual(expect.arrayContaining(["prompt", "message", "turnEnd", "status"]));
      }
      const steps = readLedger(run.runId);
      expect(steps.every((event: { type: string }) => event.type === "workflow")).toBe(true);
      expect(steps.map((event: { seq: number }) => event.seq)).toEqual(
        steps.map((_: unknown, index: number) => index + 1),
      );
      expect(existsSync(join(stateDir, "workflows.sqlite"))).toBe(false);
    });

    it("pauses at the end of the turn, restores the session on resume and reports what changed", async () => {
      const prompts: string[] = [];
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { agents, started } = createStubAgents(
        async ({ prompt, emit }) => {
          prompts.push(prompt);
          if (prompts.length === 1) await gate;
          // The first verdict rejects, so the paused worker session is needed again.
          if (prompts.length === 2)
            return void emit({
              type: "message",
              text: JSON.stringify({ kind: "verdict", decision: "reject", reason: "redo" }),
            });
          reply(emit, prompt, `turn-${prompts.length}`);
        },
        { restore: true },
      );
      engine = new WorkflowEngine(stateDir, agents, resolveProvider);
      const run = await engine.start(plan("turn-end"));
      await until(() => expect(prompts).toHaveLength(1));

      // The checkout writer lock (K6) is held while the workflow runs and released by the pause.
      let locked = false;
      const lock = checkoutLocks.acquire([repo]).then((unlock) => {
        locked = true;
        return unlock;
      });
      const pausing = engine.pause(run.runId, { at: "turnEnd" });
      expect(engine.status(run.runId).status).toBe("pausing");
      expect(() => engine?.resume(run.runId)).toThrow("Workflow is still pausing.");
      expect(locked).toBe(false);
      release();
      const paused = await pausing;
      // The turn was allowed to finish, so its result was kept.
      expect(paused.status).toBe("paused");
      expect(paused.phase).toBe("verifier");
      expect(prompts).toHaveLength(1);
      (await lock)();
      expect(locked).toBe(true);
      expect(started.every((session) => session.stopped)).toBe(true);
      expect(readRecord(run.runId).pause).toMatchObject({ turnCutShort: false });

      writeFileSync(join(repo, "edited-while-paused.txt"), "by hand\n");
      engine.resume(run.runId);
      await until(() => expect(engine?.status(run.runId).status).toBe("completed"));
      expect(prompts).toHaveLength(4);
      // A verifier that starts afresh is told nothing; the restored worker gets the facts.
      expect(prompts[1]).not.toContain("Code60 paused this run");
      expect(started.filter((session) => session.restored)).toHaveLength(1);
      const notice = prompts[2] ?? "";
      expect(notice).toContain("Code60 paused this run at");
      expect(notice).toContain("This is the same agent session as before the pause.");
      expect(notice).toContain("No turn was running when the run paused.");
      expect(notice).toContain("edited-while-paused.txt");
      expect(prompts[3]).not.toContain("Code60 paused this run");
      await engine.close();
      const parent = readRecord(run.runId);
      expect(parent.pause).toBeUndefined();
      // The restored worker kept its child run: one worker and two verifiers in all.
      expect(parent.children.map((id: string) => readRecord(id).role)).toEqual([
        "worker",
        "verifier",
        "verifier",
      ]);
    });

    it("cuts the turn short on pause now and says so to a fresh session", async () => {
      const prompts: string[] = [];
      const { agents } = createStubAgents(async ({ prompt, emit }) => {
        prompts.push(prompt);
        if (prompts.length === 1) await new Promise(() => {});
        reply(emit, prompt);
      });
      engine = new WorkflowEngine(stateDir, agents, resolveProvider);
      const run = await engine.start(plan("pause-now"));
      await until(() => expect(prompts).toHaveLength(1));
      expect((await engine.pause(run.runId)).status).toBe("paused");
      const parent = readRecord(run.runId);
      expect(parent.pause.turnCutShort).toBe(true);
      expect(readRecord(parent.children[0]).status).toBe("paused");

      engine.resume(run.runId);
      await until(() => expect(engine?.status(run.runId).status).toBe("completed"));
      expect(prompts[1]).toContain("was cancelled before it finished");
      expect(prompts[1]).toContain("could not be restored, so this is a new session");
      await engine.close();
      const after = readRecord(run.runId);
      expect(readRecord(after.children[0]).status).toBe("cancelled");
      expect(after.children).toHaveLength(3);
    });

    it("ends a pause cut short by a restart as paused, with the turn counted as cut short", async () => {
      const prompts: string[] = [];
      const { agents } = createStubAgents(async ({ prompt, emit }) => {
        prompts.push(prompt);
        if (prompts.length === 1) await new Promise(() => {});
        reply(emit, prompt);
      });
      engine = new WorkflowEngine(stateDir, agents, resolveProvider);
      const run = await engine.start(plan("pause-crash"));
      await until(() => expect(prompts).toHaveLength(1));
      await engine.close();
      // The owner died after the pause was requested and before it completed.
      const path = join(stateDir, "runs", run.runId, "run.json");
      const record = readRecord(run.runId);
      record.workflow.status = "pausing";
      record.workflow.pauseAt = "now";
      writeFileSync(path, JSON.stringify(record));

      engine = new WorkflowEngine(stateDir, agents, resolveProvider);
      await engine.ready;
      expect(engine.status(run.runId).status).toBe("paused");
      await until(() => expect(readRecord(run.runId).pause?.turnCutShort).toBe(true));
      expect(prompts).toHaveLength(1);
      engine.resume(run.runId);
      await until(() => expect(engine?.status(run.runId).status).toBe("completed"));
    });

    it("runs in its own worktree when the plan chooses one", async () => {
      const cwds: string[] = [];
      const { agents } = createStubAgents(async ({ prompt, emit, spec }) => {
        cwds.push(spec.cwd);
        if (prompt.includes("Implement the assigned task"))
          writeFileSync(join(spec.cwd, "made.txt"), "isolated\n");
        reply(emit, prompt);
      });
      engine = new WorkflowEngine(stateDir, agents, resolveProvider, undefined, {
        git: createGit(),
      });
      const run = await engine.start(plan("isolated", { workspace: "worktree" }));
      // A second isolated workflow may run beside it; a direct one is still exclusive.
      const second = await engine.start(plan("isolated-2", { workspace: "worktree" }));
      for (const id of [run.runId, second.runId])
        await until(() => expect(engine?.status(id).status).toBe("completed"));
      await engine.close();

      const parent = readRecord(run.runId);
      expect(parent.worktree).toBe(realpathSync(join(stateDir, run.runId, "worktree")));
      expect(parent.branch).toBe(`code60/workflow-${run.runId.slice(0, 8)}`);
      expect(parent.base).toMatch(/^[0-9a-f]{40}$/);
      expect(new Set(cwds)).toEqual(new Set([parent.worktree, readRecord(second.runId).worktree]));
      expect(existsSync(join(parent.worktree, "made.txt"))).toBe(true);
      expect(existsSync(join(repo, "made.txt"))).toBe(false);
    });

    it("refuses a worktree workflow without Git and a second direct workflow in one project", async () => {
      const { agents } = createStubAgents(async () => {
        await new Promise(() => {});
      });
      engine = new WorkflowEngine(stateDir, agents, resolveProvider);
      await expect(engine.start(plan("no-git", { workspace: "worktree" }))).rejects.toThrow(
        "Worktree workflows need Git",
      );
      await engine.start(plan("first"));
      await expect(engine.start(plan("second"))).rejects.toThrow(
        "A workflow is already active in this project.",
      );
    });

    describe("one-time import of workflows.sqlite", () => {
      const legacyBody = (id: string, key: string, status: string, extra: object = {}) => ({
        id,
        plan: {
          repository: repo,
          provider: "claude",
          tasks: [{ name: "Old task", instructions: "I", verify: "V" }],
          confirmed: true,
          idempotencyKey: key,
          repairs: 2,
          retries: 2,
          autoApprove: true,
        },
        planRevision: 0,
        baseline: execFileSync("git", ["-C", repo, "rev-parse", "HEAD^{tree}"], {
          encoding: "utf8",
        }).trim(),
        index: status === "completed" ? 1 : 0,
        status,
        phase: "worker",
        accepted: [],
        generation: 0,
        repairsUsed: 0,
        feedback: "",
        messages: [],
        guidance: [],
        formatErrors: 0,
        attempts: [],
        activeMs: 1234,
        ...extra,
      });
      const writeLegacy = async (
        rows: { id: string; key: string; body: string; events: [number, string][] }[],
      ) => {
        const { DatabaseSync } = await import("node:sqlite");
        const db = new DatabaseSync(join(stateDir, "workflows.sqlite"));
        db.exec(`PRAGMA journal_mode=WAL;
          CREATE TABLE runs(id TEXT PRIMARY KEY, caller_key TEXT UNIQUE NOT NULL, body TEXT NOT NULL);
          CREATE TABLE events(sequence INTEGER PRIMARY KEY, run TEXT NOT NULL, time TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL);`);
        for (const row of rows) {
          db.prepare("INSERT INTO runs VALUES(?,?,?)").run(row.id, row.key, row.body);
          for (const [sequence, kind] of row.events)
            db.prepare("INSERT INTO events VALUES(?,?,?,?,?)").run(
              sequence,
              row.id,
              `2026-11-01T00:00:${String(sequence).padStart(2, "0")}.000Z`,
              kind,
              JSON.stringify({ planRevision: 0 }),
            );
        }
        db.close();
      };

      it("imports saved workflows with their event numbers and sets the old store aside", async () => {
        const done = randomUUID();
        const paused = randomUUID();
        await writeLegacy([
          {
            id: done,
            key: "old-done",
            body: JSON.stringify(legacyBody(done, "old-done", "completed")),
            // Sequence numbers were shared by every workflow in the old store.
            events: [
              [1, "started"],
              [4, "turn_started"],
              [7, "task_accepted"],
            ],
          },
          {
            id: paused,
            key: "old-paused",
            body: JSON.stringify(legacyBody(paused, "old-paused", "paused")),
            events: [
              [2, "started"],
              [9, "paused"],
            ],
          },
        ]);
        const { agents } = createStubAgents(async ({ prompt, emit }) => reply(emit, prompt));
        const warnings: string[] = [];
        engine = new WorkflowEngine(stateDir, agents, resolveProvider, undefined, {
          warn: (message) => warnings.push(message),
        });
        await engine.ready;
        expect(warnings).toEqual([]);
        expect(engine.importFailure).toBeUndefined();
        expect(existsSync(join(stateDir, "workflows.sqlite"))).toBe(false);
        expect(existsSync(join(stateDir, "workflows.sqlite.imported"))).toBe(true);

        const imported = engine.status(done);
        expect(imported.status).toBe("completed");
        expect(imported.eventCursor).toBe(7);
        expect((await engine.events(done, 1)).map((event) => [event.sequence, event.kind])).toEqual(
          [
            [4, "turn_started"],
            [7, "task_accepted"],
          ],
        );
        expect(readRecord(done)).toMatchObject({
          format: 2,
          status: "finished",
          activeMs: 1234,
          turns: 1,
          startedAt: "2026-11-01T00:00:01.000Z",
          endedAt: "2026-11-01T00:00:07.000Z",
        });

        // An imported workflow keeps its idempotency key, and a paused one can be resumed.
        expect(engine.status(paused).status).toBe("paused");
        engine.resume(paused);
        await until(() => expect(engine?.status(paused).status).toBe("completed"));
        expect(engine.status(paused).eventCursor).toBeGreaterThan(9);
        await engine.close();

        // A later start reads the records only.
        engine = new WorkflowEngine(stateDir, agents, resolveProvider);
        await engine.ready;
        expect(engine.status(done).eventCursor).toBe(7);
        expect(readLedger(done)).toHaveLength(3);
      });

      it("keeps the old store and reports it when a workflow cannot be imported", async () => {
        const good = randomUUID();
        const bad = randomUUID();
        await writeLegacy([
          {
            id: good,
            key: "good",
            body: JSON.stringify(legacyBody(good, "good", "completed")),
            events: [[1, "started"]],
          },
          { id: bad, key: "bad", body: "{not json", events: [[2, "started"]] },
        ]);
        const { agents } = createStubAgents(async () => {});
        const warnings: string[] = [];
        for (let attempt = 0; attempt < 2; attempt++) {
          engine = new WorkflowEngine(stateDir, agents, resolveProvider, undefined, {
            warn: (message) => warnings.push(message),
          });
          await engine.ready;
          expect(engine.importFailure).toContain(bad);
          expect(engine.importFailure).toContain(join(stateDir, "workflows.sqlite"));
          expect(warnings).toHaveLength(attempt + 1);
          // The readable workflow is available, once, and the old store is untouched.
          expect(engine.status(good).status).toBe("completed");
          expect(() => engine?.status(bad)).toThrow("Unknown workflow.");
          expect(readLedger(good)).toHaveLength(1);
          expect(existsSync(join(stateDir, "workflows.sqlite"))).toBe(true);
          expect(readdirSync(stateDir)).not.toContain("workflows.sqlite.imported");
          await engine.close();
        }
      });
    });
  });

  describe("time limits", () => {
    const minuteMs = 100;
    const accept = (emit: TurnContext["emit"]) =>
      emit({
        type: "message",
        text: JSON.stringify({ kind: "verdict", decision: "accept", reason: "ok" }),
      });
    const hangForever = () => new Promise<never>(() => {});

    it("cancels a turn that exceeds its limit and retries in a fresh session", async () => {
      let workerTurns = 0;
      const { agents, started } = createStubAgents(async ({ prompt, emit }) => {
        if (!prompt.startsWith("Implement")) return accept(emit);
        workerTurns++;
        if (workerTurns === 1) await hangForever();
        emit({ type: "message", text: JSON.stringify({ kind: "result", summary: "second try" }) });
      });
      engine = new WorkflowEngine(stateDir, agents, resolveProvider, undefined, { minuteMs });
      const run = await engine.start({
        repository: repo,
        provider: "claude",
        confirmed: true,
        idempotencyKey: "turn-limit",
        retries: 1,
        turnTimeoutMinutes: 1,
        tasks: [{ name: "Slow task", instructions: "I", verify: "V" }],
      });
      await until(() => expect(engine?.status(run.runId).status).toBe("completed"));
      const done = engine.status(run.runId);
      expect(done.result).toBe("second try");
      expect(done.attempts).toEqual(["Agent turn exceeded its time limit of 1 minute."]);
      expect(started[0]?.stopped).toBe(true);
    });

    it("fails when timed-out turns use up the fresh-session retries", async () => {
      const { agents } = createStubAgents(hangForever);
      engine = new WorkflowEngine(stateDir, agents, resolveProvider, undefined, { minuteMs });
      const run = await engine.start({
        repository: repo,
        provider: "claude",
        confirmed: true,
        idempotencyKey: "turn-limit-exhausted",
        retries: 0,
        turnTimeoutMinutes: 1,
        tasks: [{ name: "Stuck task", instructions: "I", verify: "V" }],
      });
      await until(() => expect(engine?.status(run.runId).status).toBe("failed"));
      expect(engine.status(run.runId).reason).toBe(
        "Agent turn exceeded its time limit of 1 minute. Fresh-session retry limit reached.",
      );
    });

    it("fails the workflow when its active running time reaches the limit", async () => {
      const { agents, started } = createStubAgents(hangForever);
      engine = new WorkflowEngine(stateDir, agents, resolveProvider, undefined, { minuteMs });
      const run = await engine.start({
        repository: repo,
        provider: "claude",
        confirmed: true,
        idempotencyKey: "workflow-limit",
        retries: 5,
        workflowTimeoutMinutes: 2,
        tasks: [{ name: "Endless task", instructions: "I", verify: "V" }],
      });
      await until(() => expect(engine?.status(run.runId).status).toBe("failed"));
      expect(engine.status(run.runId).reason).toBe("Workflow time limit of 2 minutes reached.");
      await until(() => expect(started.every((session) => session.stopped)).toBe(true));
    });

    it("does not count time spent waiting for a permission decision", async () => {
      const { agents } = createStubAgents(async ({ prompt, emit, askPermission }) => {
        if (!prompt.startsWith("Implement")) return accept(emit);
        await askPermission({
          toolCallId: "p1",
          title: "Run tests",
          kind: "execute",
          options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }],
        });
        emit({ type: "message", text: JSON.stringify({ kind: "result", summary: "allowed" }) });
      });
      engine = new WorkflowEngine(stateDir, agents, resolveProvider, undefined, { minuteMs });
      const run = await engine.start({
        repository: repo,
        provider: "claude",
        confirmed: true,
        idempotencyKey: "limit-excludes-waiting",
        autoApprove: false,
        turnTimeoutMinutes: 2,
        workflowTimeoutMinutes: 3,
        tasks: [{ name: "Ask first", instructions: "I", verify: "V" }],
      });
      await until(() => expect(engine?.status(run.runId).status).toBe("needs_input"));
      const waitingSince = Date.now();
      // Wait past both limits on a condition rather than a sleep.
      await until(() => expect(Date.now() - waitingSince).toBeGreaterThan(5 * minuteMs));
      const pending = engine.status(run.runId);
      expect(pending.status).toBe("needs_input");
      engine.answer(run.runId, pending.decision!.id, "once");
      await until(() => expect(engine?.status(run.runId).status).toBe("completed"));
      expect(engine.status(run.runId).attempts).toEqual([]);
    });

    it("treats runs saved without limits as unlimited after a restart", async () => {
      const { agents } = createStubAgents(async ({ prompt, emit }) => {
        if (!prompt.startsWith("Implement")) return accept(emit);
        emit({ type: "message", text: JSON.stringify({ kind: "result", summary: "ok" }) });
      });
      engine = new WorkflowEngine(stateDir, agents, resolveProvider);
      const plan = {
        repository: repo,
        provider: "claude",
        confirmed: true as const,
        idempotencyKey: "legacy-plan",
        tasks: [{ name: "Old task", instructions: "I", verify: "V" }],
      };
      const run = await engine.start(plan);
      await until(() => expect(engine?.status(run.runId).status).toBe("completed"));
      await engine.close();
      // Strip the limits and the workspace choice the way an older version stored the plan.
      const path = join(stateDir, "runs", run.runId, "run.json");
      const record = JSON.parse(readFileSync(path, "utf8"));
      delete record.workflow.plan.turnTimeoutMinutes;
      delete record.workflow.plan.workflowTimeoutMinutes;
      delete record.workflow.plan.workspace;
      writeFileSync(path, JSON.stringify(record));

      engine = new WorkflowEngine(stateDir, agents, resolveProvider);
      expect((await engine.start(plan)).runId).toBe(run.runId);
    });
  });
});
