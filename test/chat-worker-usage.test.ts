import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionUsageCollector } from "../src/agents/usage-collector.js";
import type { ChatSession } from "../src/application/conversation-coordinator.js";
import { dispatchOrigin } from "../src/application/host-chat-tools.js";
import type { UsageAttribution } from "../src/contracts/index.js";
import {
  DEFAULT_CONFIG,
  type DispatchOrigin,
  defaultDeps,
  prepareRuns,
} from "../src/core/index.js";
import { UsageStore } from "../src/usage/usage-store.js";
import { FakeAgents, FakeGit, FakeProcesses } from "./fakes.js";
import { createHermeticEnvironment, type HermeticEnvironment } from "./support/hermetic-env.js";

let hermetic: HermeticEnvironment;
let repo: string;
let projectId: string;

beforeEach(async () => {
  hermetic = await createHermeticEnvironment({ prefix: "code60-chat-worker-usage-" });
  repo = join(hermetic.home, "repo");
  await mkdir(repo);
  projectId = createHash("sha256").update(repo).digest("hex").slice(0, 16);
});

afterEach(async () => {
  await hermetic.cleanup();
});

/**
 * Prepares and starts one worker as the host's batch start does, with the request spread before
 * the dispatch origin, and returns the usage attribution its agent session was given.
 */
async function workerAttribution(origin?: DispatchOrigin) {
  const agents = new FakeAgents();
  const git = new FakeGit();
  git.repoInfo = async () => ({ topLevel: repo, commonDir: join(repo, ".git") });
  const prepared = await prepareRuns(
    { ...defaultDeps(), agents, git, processes: new FakeProcesses(), usage: () => {} },
    {
      prompt: "fix the typo",
      agents: ["claude"],
      ...origin,
      cwd: repo,
      env: hermetic.env,
      mode: "interactive",
      requireIsolation: true,
    },
    DEFAULT_CONFIG,
  );
  try {
    prepared.orchestrator.start();
    await expect.poll(() => agents.specs.length).toBe(1);
    const [run] = prepared.orchestrator.runs();
    return { runId: run?.id, attribution: agents.specs[0]?.usage };
  } finally {
    await prepared.orchestrator.shutdown(true);
  }
}

/** Records one turn with the attribution, as the agent session does, and reads it back. */
function recordedTurn(attribution: UsageAttribution | undefined) {
  const store = new UsageStore(join(hermetic.home, "usage"), {
    now: () => Date.parse("2026-12-18T12:00:00.000Z"),
  });
  try {
    let now = Date.parse("2026-12-18T11:59:00.000Z");
    const collector = new SessionUsageCollector("claude", attribution, () => now);
    collector.startTurn("fix the typo");
    now += 1_000;
    const observation = collector.finishTurn({
      sessionId: "sess-1",
      model: "claude-test",
      stopReason: "end_turn",
    });
    if (observation) store.record(observation);
    return store.turns({ range: "24h" }).turns;
  } finally {
    store.close();
  }
}

describe("usage attribution of chat-dispatched workers", () => {
  it("tags a worker a chat dispatches with the chat's conversation id (REQ-2.1, REQ-2.2)", async () => {
    const session = { chatDirectory: join(hermetic.home, "chats", "chat-abc") } as ChatSession;
    const origin = dispatchOrigin(session);
    expect(origin.usageAttribution).toEqual({ surface: "worker", conversationId: "chat-abc" });

    const { runId, attribution } = await workerAttribution(origin);
    expect(runId).toBeTruthy();
    const expected = { surface: "worker", conversationId: "chat-abc", runId, projectId };
    expect(attribution).toEqual(expected);
    const turns = recordedTurn(attribution);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.attribution).toEqual(expected);
    expect(turns[0]?.attribution.conversationId).toBe("chat-abc");
  });

  it("leaves a worker started without a chat origin, as today, without a conversation id", async () => {
    expect(
      dispatchOrigin({ chatDirectory: null } as unknown as ChatSession).usageAttribution,
    ).toBeUndefined();

    const { runId, attribution } = await workerAttribution();
    expect(attribution).toEqual({ surface: "worker", runId, projectId });
    const [turn] = recordedTurn(attribution);
    expect(turn?.attribution).not.toHaveProperty("conversationId");
  });
});

describe("the owner a chat's worker is dispatched with (REQ-1.4)", () => {
  it("is the chat's own run, or its spec for a Work Owner, and is saved on the run", async () => {
    const chat = { runs: () => [{ id: "run-1" }] };
    expect(
      dispatchOrigin({ chatDirectory: null, chat } as unknown as ChatSession).ownerAddress,
    ).toBe("chat:run-1");
    const saved = { chatDirectory: null, saved: { runId: "run-2" } } as unknown as ChatSession;
    expect(dispatchOrigin(saved).ownerAddress).toBe("chat:run-2");
    const specId = "00000000-0000-4000-8000-000000000001";
    const owner = { chatDirectory: null, chat, spec: { id: specId } } as unknown as ChatSession;
    const origin = dispatchOrigin(owner);
    expect(origin.ownerAddress).toBe(`spec:${specId}`);
    // A chat that has not run yet names no owner.
    expect(
      dispatchOrigin({ chatDirectory: null } as unknown as ChatSession).ownerAddress,
    ).toBeUndefined();

    const agents = new FakeAgents();
    const git = new FakeGit();
    git.repoInfo = async () => ({ topLevel: repo, commonDir: join(repo, ".git") });
    const prepared = await prepareRuns(
      { ...defaultDeps(), agents, git, processes: new FakeProcesses(), usage: () => {} },
      {
        prompt: "fix the typo",
        agents: ["claude"],
        ...origin,
        cwd: repo,
        env: hermetic.env,
        mode: "interactive",
        requireIsolation: true,
      },
      DEFAULT_CONFIG,
    );
    try {
      const [run] = prepared.orchestrator.runs();
      if (!run) throw new Error("No run was prepared");
      expect((await prepared.workspace.store.read(run.id)).ownerAddress).toBe(`spec:${specId}`);
    } finally {
      await prepared.orchestrator.shutdown(true);
    }
  });
});
