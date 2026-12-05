import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
import {
  parseWorkflowAgentJson,
  WorkflowEngine,
  WorkflowProviderError,
  workflowLoopReason,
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

function createStubAgents(handler: TurnHandler) {
  const started: { sessionId: string; spec: AgentSpec; stopped: boolean }[] = [];
  const agents: Agents = {
    async start(spec: AgentSpec) {
      const sessionId = randomUUID();
      const record = { sessionId, spec, stopped: false };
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
    },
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
    const started = engine.start(plan);
    expect(started.provider).toBe("kiro");
    expect(engine.start(plan).runId).toBe(started.runId);
    expect(() => engine?.start({ ...plan, provider: "codex" })).toThrow(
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
    const events = engine.events(started.runId, 0);
    expect(events.some((e) => e.kind === "repair_requested")).toBe(true);
    expect(events.some((e) => e.kind === "tool")).toBe(true);
  });

  it("publishes live repair counters while a task repairs, then drops them when the run ends", async () => {
    let attempt = 0;
    let releaseRepair: () => void = () => {};
    const repairHeld = new Promise<void>((resolve) => {
      releaseRepair = resolve;
    });
    const { agents } = createStubAgents(async ({ prompt, emit }) => {
      if (prompt.startsWith("Implement")) {
        attempt++;
        if (attempt === 2) await repairHeld;
        emit({ type: "message", text: JSON.stringify({ kind: "result", summary: "done" }) });
        return "end_turn" as const;
      }
      emit({
        type: "message",
        text: JSON.stringify(
          attempt === 1
            ? {
                kind: "verdict",
                decision: "reject",
                reason: `Tests fail in ${join(repo, "src", "a.ts")}\nsee /Users/someone/.cache/log`,
              }
            : { kind: "verdict", decision: "accept", reason: "Fixed" },
        ),
      });
      return "end_turn" as const;
    });
    engine = new WorkflowEngine(stateDir, agents, resolveProvider);
    const started = engine.start({
      repository: repo,
      provider: "kiro",
      confirmed: true,
      idempotencyKey: "loop-1",
      tasks: [{ name: "Fix tests", instructions: "Fix", verify: "Verify" }],
    });
    expect(started.loop).toEqual({
      repairsUsed: 0,
      repairsAllowed: 2,
      retriesUsed: 0,
      retriesAllowed: 2,
    });

    await until(() => expect(engine?.status(started.runId).loop?.repairsUsed).toBe(1));
    const repairing = engine.status(started.runId);
    expect(repairing.tasks[0]?.state).toBe("repairing");
    expect(repairing.loop).toEqual({
      repairsUsed: 1,
      repairsAllowed: 2,
      retriesUsed: 0,
      retriesAllowed: 2,
      lastReason: "Tests fail in [repository]/src/a.ts see [path]",
    });
    expect(JSON.stringify(repairing.loop)).not.toContain(dir);

    releaseRepair();
    await until(() => expect(engine?.status(started.runId).status).toBe("completed"));
    expect(engine.status(started.runId).loop).toBeUndefined();
  });

  it("counts a fresh-session retry once a task's repairs are used up", async () => {
    let verdicts = 0;
    let releaseRetry: () => void = () => {};
    const retryHeld = new Promise<void>((resolve) => {
      releaseRetry = resolve;
    });
    const { agents } = createStubAgents(async ({ prompt, emit }) => {
      if (prompt.startsWith("Implement")) {
        if (verdicts === 1) await retryHeld;
        emit({ type: "message", text: JSON.stringify({ kind: "result", summary: "done" }) });
        return "end_turn" as const;
      }
      verdicts++;
      emit({
        type: "message",
        text: JSON.stringify(
          verdicts === 1
            ? { kind: "verdict", decision: "reject", reason: "Still broken" }
            : { kind: "verdict", decision: "accept", reason: "Fixed" },
        ),
      });
      return "end_turn" as const;
    });
    engine = new WorkflowEngine(stateDir, agents, resolveProvider);
    const started = engine.start({
      repository: repo,
      provider: "kiro",
      confirmed: true,
      idempotencyKey: "loop-2",
      repairs: 0,
      retries: 1,
      tasks: [{ name: "Fix tests", instructions: "Fix", verify: "Verify" }],
    });

    await until(() => expect(engine?.status(started.runId).loop?.retriesUsed).toBe(1));
    expect(engine.status(started.runId).loop).toEqual({
      repairsUsed: 0,
      repairsAllowed: 0,
      retriesUsed: 1,
      retriesAllowed: 1,
      lastReason: "Still broken",
    });
    releaseRetry();
    await until(() => expect(engine?.status(started.runId).status).toBe("completed"));
    expect(engine.status(started.runId).loop).toBeUndefined();
  });

  it("keeps a loop reason to one bounded line without paths or credentials", () => {
    expect(workflowLoopReason("Read C:\\Users\\me\\x.txt and ~/notes", "/repo")).toBe(
      "Read [path] and [path]",
    );
    expect(workflowLoopReason("token=abc123 failed", "/repo")).toBe("token=[REDACTED] failed");
    expect(workflowLoopReason("   \n ", "/repo")).toBeUndefined();
    const long = workflowLoopReason("x".repeat(1_000), "/repo");
    expect(long).toHaveLength(280);
    expect(long?.endsWith("…")).toBe(true);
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
    const started = engine.start({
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
    const neverAsked = (runId: string) =>
      expect(engine!.events(runId, 0).some((e) => e.kind === "needs_input")).toBe(false);
    const mentionsAlways = (runId: string) =>
      engine!.events(runId, 0).some((e) => JSON.stringify(e).includes("always-1"));

    // Auto-approve selects allow_once, even when allow_always is listed first.
    const autoOnce = start("case-autoonce", true);
    await completed(autoOnce.runId);
    expect(selected.get("case-autoonce")).toEqual({ optionId: "once-1" });

    // A request with no options at all is a plain allow.
    const autoNone = start("case-autonone", true);
    await completed(autoNone.runId);
    expect(selected.get("case-autonone")).toBe("allow");

    // No allow_once on offer: nobody is asked, and the answer is the plain "allow" that
    // the ACP client turns into cancelled when no allow_once option exists (SEC-2.2.2).
    for (const [key, autoApprove] of [
      ["case-autoalways", true],
      ["case-manualalways", false],
    ] as const) {
      const run = start(key, autoApprove);
      await completed(run.runId);
      neverAsked(run.runId);
      expect(selected.get(key)).toBe("allow");
      expect(
        engine
          .events(run.runId, 0)
          .some((e) => e.kind === "permission" && JSON.stringify(e).includes("cancelled")),
      ).toBe(true);
    }

    // A person is offered only allow_once and reject_once, never allow_always (SEC-2.2.1).
    const manual = start("case-manual", false);
    await until(() => expect(engine?.status(manual.runId).status).toBe("needs_input"));
    const decision = engine.status(manual.runId).decision!;
    expect(decision.options?.map((o) => o.id)).toEqual(["once-1", "deny-1"]);
    expect(() => engine?.answer(manual.runId, decision.id, "always-1")).toThrow(
      "Select one of the offered option IDs.",
    );
    engine.answer(manual.runId, decision.id, "deny-1");
    await completed(manual.runId);
    expect(selected.get("case-manual")).toEqual({ optionId: "deny-1" });

    // Without reject_once, Deny is still offered and answers a plain "deny".
    const noReject = start("case-manualnoreject", false);
    await until(() => expect(engine?.status(noReject.runId).status).toBe("needs_input"));
    const noRejectDecision = engine.status(noReject.runId).decision!;
    expect(noRejectDecision.options?.map((o) => o.id)).toEqual(["once-1", "deny"]);
    engine.answer(noReject.runId, noRejectDecision.id, "deny");
    await completed(noReject.runId);
    expect(selected.get("case-manualnoreject")).toBe("deny");

    for (const run of [autoOnce, autoNone, manual, noReject]) {
      expect(mentionsAlways(run.runId)).toBe(false);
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
    const run = engine.start({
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
    const run = engine.start({
      repository: repo,
      provider: "claude",
      confirmed: true,
      idempotencyKey: "pause-1",
      retries: 0,
      tasks: [{ name: "Pause task", instructions: "I", verify: "V" }],
    });
    await until(() =>
      expect(engine?.events(run.runId, 0).some((e) => e.kind === "turn_started")).toBe(true),
    );
    const paused = await engine.pause(run.runId);
    expect(paused.status).toBe("paused");
    await engine.close();

    hang = false;
    engine = new WorkflowEngine(stateDir, agents, resolveProvider);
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
    const run = engine.start({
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
    const run = engine.start({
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
    expect(engine.events(run.runId, 0).some((e) => e.kind === "permission_aborted")).toBe(true);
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
      const run = engine.start({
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
      const run = engine.start({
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
      const run = engine.start({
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
      const run = engine.start({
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
      const run = engine.start(plan);
      await until(() => expect(engine?.status(run.runId).status).toBe("completed"));
      await engine.close();
      // Strip the limits the way an older Code60 version stored the plan.
      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(join(stateDir, "workflows.sqlite"));
      const row = db.prepare("SELECT body FROM runs WHERE id = ?").get(run.runId);
      const body = JSON.parse(String(row?.body));
      delete body.plan.turnTimeoutMinutes;
      delete body.plan.workflowTimeoutMinutes;
      db.prepare("UPDATE runs SET body = ? WHERE id = ?").run(JSON.stringify(body), run.runId);
      db.close();

      engine = new WorkflowEngine(stateDir, agents, resolveProvider);
      expect(engine.start(plan).runId).toBe(run.runId);
    });
  });
});
