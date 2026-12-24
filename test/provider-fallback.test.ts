import { describe, expect, it, vi } from "vitest";
import { AgentStartError } from "../src/agents/index.js";
import { ChatSession } from "../src/application/conversation-coordinator.js";
import { providerFallback } from "../src/application/provider-fallback.js";
import { usageLimitMessage } from "../src/contracts/index.js";
import { DEFAULT_PERMISSIONS } from "../src/core/config.js";
import { type Config, reviewChangeInOrder } from "../src/core/index.js";
import {
  AllProvidersFailedError,
  FALLBACK_START_TIMEOUT_MS,
  type FallbackAttempt,
  nextProvider,
  startFailure,
  startFailureReason,
  startWithFallback,
} from "../src/core/kernel/index.js";
import { SessionStartTimeoutError } from "../src/core/kernel/sessions.js";
import { createOrchestrator, type OrchestratorOptions } from "../src/core/orchestrator.js";
import type { ProviderFallback } from "../src/core/run.js";
import type { RunEvent, RunRecord } from "../src/core/types.js";
import { FakeClock, FakeGit, FakeProcesses, flush, MemoryStore } from "./fakes.js";
import { ProviderAgents, signInError, spawnError } from "./support/provider-agents.js";

const MIN = 60_000;
const TURN_TIMEOUT_MS = 30 * MIN;
const NAMES: Record<string, string> = { claude: "Claude", codex: "Codex", droid: "Droid" };
const COMMANDS: Record<string, [string, ...string[]]> = {
  claude: ["claude-acp"],
  codex: ["codex-acp"],
  droid: ["droid-acp"],
};

/** A fallback over a fixed saved order, with each provider's own command and defaults. */
function fallbackOver(
  order: string[],
  adopted = vi.fn(),
): ProviderFallback & { adopted: typeof adopted } {
  return {
    order: () => order,
    target: (provider) =>
      order.includes(provider)
        ? {
            command: COMMANDS[provider] as [string, ...string[]],
            initialSettings: [{ configId: "model", value: `${provider}-model`, name: provider }],
          }
        : undefined,
    displayName: (provider) => NAMES[provider] ?? provider,
    adopted,
  };
}

async function chat(
  agents: ProviderAgents,
  options: Partial<OrchestratorOptions> & { fallback?: ProviderFallback; worker?: boolean } = {},
) {
  const clock = new FakeClock();
  const store = new MemoryStore();
  let n = 0;
  const { fallback, worker, ...rest } = options;
  // A worker is headless, with its first prompt, in a worktree of its own.
  const shape = worker
    ? {
        mode: "headless" as const,
        prompt: "do the thing",
        base: "c0ffee",
        repoDir: "/repo",
        worktreeRoot: "/repo.worktrees",
      }
    : {
        mode: "interactive" as const,
        directory: "/chat",
        base: "",
        repoDir: "/chat",
        worktreeRoot: "/chat",
      };
  const orch = await createOrchestrator(
    {
      agents,
      git: new FakeGit(),
      store,
      clock,
      processes: new FakeProcesses(),
      ownerPid: 42,
      newRunId: () => `r${++n}`,
    },
    {
      ...shape,
      agents: [{ name: "claude", config: { command: COMMANDS.claude as [string] } }],
      turnTimeoutMs: TURN_TIMEOUT_MS,
      maxParallel: 1,
      policy: DEFAULT_PERMISSIONS,
      ...(fallback ? { providerFallback: fallback } : {}),
      ...rest,
    },
  );
  const events: RunEvent[] = [];
  orch.onEvent((event) => events.push(event));
  const run = () => orch.runs()[0];
  return { clock, store, orch, events, run };
}

const notes = (events: RunEvent[]) =>
  events.flatMap((event) => (event.type === "note" ? [event.text] : []));
const replies = (events: RunEvent[]) =>
  events.flatMap((event) => (event.type === "message" ? [event.text] : []));

describe("start failures that count as can't connect", () => {
  it("classifies sign-in, quota, spawn and timeout, and nothing else", () => {
    expect(startFailure(signInError())).toBe("sign-in");
    expect(startFailure(spawnError())).toBe("spawn");
    expect(startFailure(new AgentStartError("429 Too Many Requests: rate limit", ""))).toBe(
      "quota",
    );
    expect(
      startFailure(new AgentStartError("refused", "", false, false, "Monthly quota exceeded")),
    ).toBe("quota");
    expect(startFailure(new AgentStartError(usageLimitMessage("kiro"), ""))).toBe("quota");
    expect(startFailure(new SessionStartTimeoutError(60_000))).toBe("timeout");
    // A cancelled start, a restore the provider cannot do, or any other error is not.
    expect(startFailure(new AgentStartError("agent start cancelled", ""))).toBeUndefined();
    expect(startFailure(new AgentStartError("x", "", false, true))).toBeUndefined();
    expect(startFailure(new Error("model overloaded"))).toBeUndefined();
    expect(startFailure(spawnError(), true)).toBeUndefined();
  });

  it("reads a reason as untrusted text: one bounded line", () => {
    expect(startFailureReason(new Error("line one\nline two\u0007."))).toBe("line one line two");
    expect(startFailureReason(new Error("x".repeat(500)))).toHaveLength(200);
    expect(startFailureReason(new Error(""))).toBe("the agent did not start");
  });

  it("goes round the saved order once, after the provider that failed", () => {
    const order = ["claude", "codex", "droid"];
    expect(nextProvider(order, "codex", new Set(["codex"]))).toBe("droid");
    expect(nextProvider(order, "droid", new Set(["codex", "droid"]))).toBe("claude");
    expect(nextProvider(order, "claude", new Set(order))).toBeUndefined();
    // A provider no longer in the order starts from the top.
    expect(nextProvider(order, "kiro", new Set(["kiro"]))).toBe("claude");
  });

  it("tries each provider at most once per start and stops after one pass", async () => {
    const attempt = vi.fn(async (_attempt: FallbackAttempt): Promise<never> => {
      throw signInError();
    });
    const failed = startWithFallback({
      first: "claude",
      order: () => ["claude", "codex", "claude", "codex"],
      attempt,
    });
    await expect(failed).rejects.toBeInstanceOf(AllProvidersFailedError);
    expect(attempt.mock.calls.map(([call]) => call?.provider)).toEqual(["claude", "codex"]);
  });

  it("does not fall back from an error that is not a failure to connect", async () => {
    const attempt = vi.fn(async () => {
      throw new Error("tool failed");
    });
    await expect(
      startWithFallback({ first: "claude", order: () => ["claude", "codex"], attempt }),
    ).rejects.toThrow("tool failed");
    expect(attempt).toHaveBeenCalledTimes(1);
  });
});

describe("a chat or worker whose provider cannot connect at the start of a turn", () => {
  it("falls back to the next provider in the saved order with its own defaults, and stays there", async () => {
    const agents = new ProviderAgents().plan("claude", signInError());
    const fallback = fallbackOver(["claude", "codex", "droid"]);
    const { orch, events, run } = await chat(agents, { fallback });
    orch.start();
    await vi.waitFor(() => expect(run()?.status).toBe("idle"));
    // A sign-in failure gets no retry on the same provider.
    expect(agents.attempts).toEqual(["claude", "codex"]);
    expect(agents.specs.at(-1)?.command).toEqual(COMMANDS.codex);
    expect(run()?.agent).toBe("codex");
    expect(fallback.adopted).toHaveBeenCalledWith("claude", "codex", "r1");
    // The target provider's own saved model is applied, as with a manual switch.
    expect(agents.applied).toEqual(["codex:codex-model"]);
    expect(notes(events)).toContain(
      "Switched provider from Claude to Codex because Claude could not connect: Authentication required.",
    );
    // The next turn stays on the fallback provider; nothing switches back on its own.
    await orch.reply("r1", "hello");
    await vi.waitFor(() => expect(run()?.status).toBe("idle"));
    expect(agents.attempts).toEqual(["claude", "codex"]);
    expect(run()?.agent).toBe("codex");
  });

  it("shows the notice as a note only, never in reply text", async () => {
    const agents = new ProviderAgents().plan("claude", signInError());
    agents.script = (_text, session) => {
      session.update({ type: "message", text: "Done." });
      return "end_turn";
    };
    const { orch, events, run } = await chat(agents, {
      fallback: fallbackOver(["claude", "codex"]),
    });
    orch.start();
    await vi.waitFor(() => expect(run()?.status).toBe("idle"));
    await orch.reply("r1", "hello");
    await vi.waitFor(() => expect(replies(events)).toEqual(["Done."]));
    const notice = events.find(
      (event) => event.type === "note" && event.text.includes("could not connect"),
    );
    expect(notice).toMatchObject({ type: "note", tone: "warning" });
    expect(notice).not.toHaveProperty("kind");
    expect(replies(events).join("\n")).not.toContain("could not connect");
    // The agent never reads the provider's reason either.
    expect(agents.sessions[0]?.prompts.join("\n")).not.toContain("could not connect");
  });

  it("retries a spawn failure once on the same provider, then falls back", async () => {
    const agents = new ProviderAgents().plan("claude", spawnError(), spawnError());
    const { orch, run } = await chat(agents, { fallback: fallbackOver(["claude", "codex"]) });
    orch.start();
    await vi.waitFor(() => expect(run()?.status).toBe("idle"));
    expect(agents.attempts).toEqual(["claude", "claude", "codex"]);
    expect(run()?.agent).toBe("codex");
  });

  it("keeps the provider when its one retry starts", async () => {
    const agents = new ProviderAgents().plan("claude", spawnError());
    const fallback = fallbackOver(["claude", "codex"]);
    const { orch, events, run } = await chat(agents, { fallback });
    orch.start();
    await vi.waitFor(() => expect(run()?.status).toBe("idle"));
    expect(agents.attempts).toEqual(["claude", "claude"]);
    expect(run()?.agent).toBe("claude");
    expect(fallback.adopted).not.toHaveBeenCalled();
    expect(notes(events).join("\n")).not.toContain("could not connect");
  });

  it("gives the retry and each fallback start the 60 second deadline, not the turn timeout", async () => {
    const agents = new ProviderAgents().plan("claude", "hang", "hang").plan("codex", "hang");
    const { clock, orch, run } = await chat(agents, {
      fallback: fallbackOver(["claude", "codex", "droid"]),
    });
    orch.start();
    await vi.waitFor(() => expect(agents.attempts).toEqual(["claude"]));
    // The first start keeps its own deadline, the turn timeout.
    await clock.advance(TURN_TIMEOUT_MS - 1);
    expect(agents.attempts).toEqual(["claude"]);
    await clock.advance(1);
    await vi.waitFor(() => expect(agents.attempts).toEqual(["claude", "claude"]));
    await clock.advance(FALLBACK_START_TIMEOUT_MS - 1);
    expect(agents.attempts).toEqual(["claude", "claude"]);
    await clock.advance(1);
    await vi.waitFor(() => expect(agents.attempts).toEqual(["claude", "claude", "codex"]));
    await clock.advance(FALLBACK_START_TIMEOUT_MS);
    // Codex's start timed out too, and its retry starts.
    await vi.waitFor(() => expect(run()?.status).toBe("idle"));
    expect(agents.attempts).toEqual(["claude", "claude", "codex", "codex"]);
    expect(run()?.agent).toBe("codex");
    expect(FALLBACK_START_TIMEOUT_MS).toBe(60_000);
  });

  it("skips providers the order leaves out and ends with one error when all fail, with no loop", async () => {
    const agents = new ProviderAgents()
      .plan("claude", signInError())
      .plan("droid", spawnError("droid exited"), spawnError("droid exited"));
    // Codex is disconnected or unverified, so the saved order the fallback reads leaves it out.
    const { orch, events, run } = await chat(agents, {
      fallback: fallbackOver(["claude", "droid"]),
    });
    orch.start();
    await vi.waitFor(() => expect(run()?.status).toBe("failed"));
    expect(agents.attempts).toEqual(["claude", "droid", "droid"]);
    expect(run()?.reason).toBe(
      "Could not connect any provider: Claude (Authentication required), Droid (droid exited).",
    );
    expect(run()?.agent).toBe("claude");
    expect(notes(events).join("\n")).not.toContain("could not connect");
    await flush(20);
    expect(agents.attempts).toHaveLength(3);
  });

  it("does not fall back when a turn fails after the session started, and never moves a running worker", async () => {
    const agents = new ProviderAgents();
    agents.script = () => new Error("model overloaded");
    const fallback = fallbackOver(["claude", "codex"]);
    const { orch, run } = await chat(agents, {
      fallback,
      worker: true,
    });
    orch.start();
    await vi.waitFor(() => expect(run()?.status).toBe("failed"));
    expect(agents.attempts).toEqual(["claude"]);
    expect(run()?.agent).toBe("claude");
    expect(fallback.adopted).not.toHaveBeenCalled();
  });

  it("falls back when a new worker cannot start", async () => {
    const agents = new ProviderAgents().plan("claude", signInError());
    const fallback = fallbackOver(["claude", "codex"]);
    const { orch, run } = await chat(agents, {
      fallback,
      worker: true,
    });
    orch.start();
    await vi.waitFor(() => expect(run()?.status).toBe("finished"));
    expect(agents.attempts).toEqual(["claude", "codex"]);
    expect(run()?.agent).toBe("codex");
    expect(agents.sessions[0]?.prompts.at(-1)).toContain("do the thing");
  });

  it("fails as before without a fallback (the CLI and scheduled jobs)", async () => {
    const agents = new ProviderAgents().plan("claude", signInError());
    const { orch, run } = await chat(agents);
    orch.start();
    await vi.waitFor(() => expect(run()?.status).toBe("failed"));
    expect(agents.attempts).toEqual(["claude"]);
    expect(run()?.reason).toBe("Authentication required");
  });
});

describe("the saved provider order as a fallback", () => {
  const config = {
    agents: {
      claude: { command: ["claude"] },
      codex: { command: ["codex"] },
      kiro: { command: ["kiro"] },
    },
  } as unknown as Config;

  it("offers only verified, configured providers, in the saved order", () => {
    // Droid is verified but has no command; Codex is not verified (absent from the list).
    const fallback = providerFallback(
      {
        enabled: () => ["kiro", "droid", "claude"],
        config: () => config,
        selections: (provider) => [{ configId: "model", value: `${provider}-m`, name: provider }],
      },
      "orchestrator",
    );
    expect(fallback.order()).toEqual(["kiro", "claude"]);
    expect(fallback.target("codex")).toBeUndefined();
    expect(fallback.target("droid")).toBeUndefined();
    expect(fallback.target("claude")).toEqual({
      command: ["claude"],
      initialSettings: [{ configId: "model", value: "claude-m", name: "claude" }],
    });
    expect(fallback.displayName("claude")).toBe("Claude");
  });
});

describe("workers a chat dispatches without naming a provider", () => {
  it("use the chat's provider after it fell back, and the primary otherwise", () => {
    const session = new ChatSession(0, () => {});
    const runs = vi.spyOn(session, "run", "get");
    runs.mockReturnValue({ agent: "codex" } as never);
    expect(session.workerProvider("claude")).toBe("claude");
    session.fallbackProvider = "codex";
    expect(session.workerProvider("claude")).toBe("codex");
    // After the person switches the chat elsewhere, the primary applies again.
    runs.mockReturnValue({ agent: "droid" } as never);
    expect(session.workerProvider("claude")).toBe("claude");
  });
});

describe("the change reviewer", () => {
  const approve = JSON.stringify({ decision: "approve", summary: "Meets R1.", findings: [] });
  const input = {
    title: "Inbox alerts",
    intent: "Show unread alerts.",
    requirements: ["R1 Count: When an alert is unread, the inbox shall count it."],
    notes: "",
    diff: "diff --git a/inbox.ts b/inbox.ts\n+export const unread = 1;\n",
  };
  const spec = (provider: string) => ({
    name: provider,
    command: ["fake"] as [string],
    cwd: "/review",
  });

  it("falls back to the next provider when the first cannot start", async () => {
    const agents = new ProviderAgents((_, session) => {
      session.update({ type: "message", text: approve });
      return "end_turn";
    }).plan("claude", signInError());
    const review = await reviewChangeInOrder(
      agents,
      ["claude", "codex"],
      spec,
      input,
      new AbortController().signal,
    );
    expect(review).toMatchObject({ decision: "approve" });
    expect(agents.attempts).toEqual(["claude", "codex"]);
  });

  it("does not run a review again elsewhere when it fails after starting", async () => {
    const agents = new ProviderAgents(() => new Error("model overloaded"));
    await expect(
      reviewChangeInOrder(agents, ["claude", "codex"], spec, input, new AbortController().signal),
    ).rejects.toThrow();
    expect(agents.attempts).toEqual(["claude"]);
  });
});

describe("start failures that are not quota refusals", () => {
  it.each([
    "spawn claude-acp ENOENT",
    "the agent exited with code 1",
    "/bin/sh: claude-acp: command not found",
    "the agent exited with signal SIGTERM",
  ])("treats %j as a spawn failure, retried once", (text) => {
    expect(startFailure(new AgentStartError(text, ""))).toBe("spawn");
  });
});

describe("a start whose order holds only the failing provider", () => {
  it("rethrows the provider's own error, not the all-failed error", async () => {
    const original = signInError();
    const attempt = vi.fn(async (_attempt: FallbackAttempt): Promise<never> => {
      throw original;
    });
    const failed = startWithFallback({ first: "claude", order: () => ["claude"], attempt });
    await expect(failed).rejects.toBe(original);
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("rethrows the retry's error after a spawn failure is tried twice", async () => {
    const second = spawnError("exited with code 1");
    const attempt = vi
      .fn(async (_attempt: FallbackAttempt): Promise<never> => {
        throw second;
      })
      .mockRejectedValueOnce(spawnError());
    const failed = startWithFallback({ first: "claude", order: () => ["claude"], attempt });
    await expect(failed).rejects.toBe(second);
    await expect(failed).rejects.not.toBeInstanceOf(AllProvidersFailedError);
    expect(attempt).toHaveBeenCalledTimes(2);
  });
});

describe("a handoff to a fresh session after a restore failed", () => {
  const record = (): RunRecord => ({
    id: "run-1",
    agent: "claude",
    status: "interrupted",
    firstPrompt: "Add a feature",
    turns: 1,
    base: null,
    branch: null,
    worktree: "/chat",
    ownerPid: 50,
    startedAt: "2026-01-01T00:00:00.000Z",
    reason: "the owning process is gone",
  });

  async function recovered(agents: ProviderAgents, fallback: ProviderFallback) {
    const store = new MemoryStore();
    const saved = record();
    await store.save(saved);
    const orch = await createOrchestrator(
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
        agents: [{ name: "claude", config: { command: COMMANDS.claude as [string] } }],
        recovery: saved,
        base: "",
        repoDir: "/chat",
        worktreeRoot: "/unused",
        turnTimeoutMs: TURN_TIMEOUT_MS,
        maxParallel: 1,
        policy: DEFAULT_PERMISSIONS,
        providerFallback: fallback,
      },
    );
    return { orch, run: () => orch.runs()[0] };
  }

  it("keeps a worker on its provider: the start failure ends the handoff as before", async () => {
    const agents = new ProviderAgents().plan("claude", signInError());
    const fallback = { ...fallbackOver(["claude", "codex"]), firstStartOnly: true };
    const { orch, run } = await recovered(agents, fallback);
    await expect(orch.handoff("run-1", "Summary", "Continue", "Fresh session")).rejects.toThrow(
      "could not start a fresh agent session: Authentication required",
    );
    expect(agents.attempts).toEqual(["claude"]);
    expect(run()?.agent).toBe("claude");
    expect(fallback.adopted).not.toHaveBeenCalled();
  });

  it("moves a chat to the next provider, since a handoff is a turn start", async () => {
    const agents = new ProviderAgents().plan("claude", signInError());
    const fallback = fallbackOver(["claude", "codex"]);
    const { orch, run } = await recovered(agents, fallback);
    await orch.handoff("run-1", "Summary", "Continue", "Fresh session");
    await vi.waitFor(() => expect(run()?.status).toBe("idle"));
    expect(agents.attempts).toEqual(["claude", "codex"]);
    expect(run()?.agent).toBe("codex");
    expect(fallback.adopted).toHaveBeenCalledWith("claude", "codex", "run-1");
    expect(agents.sessions.at(-1)?.prompts.at(-1)).toContain("Continue");
  });

  it("marks only the worker role as first-start-only", () => {
    const source = { enabled: () => [], config: () => undefined, selections: () => [] };
    expect(providerFallback(source, "worker").firstStartOnly).toBe(true);
    expect(providerFallback(source, "orchestrator").firstStartOnly).toBeUndefined();
  });
});
