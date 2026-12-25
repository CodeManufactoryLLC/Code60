import { describe, expect, it } from "vitest";
import { createOrchestrator } from "../src/core/orchestrator.js";
import type { RunStatus } from "../src/core/types.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses, MemoryStore } from "./fakes.js";

/**
 * Campaign task owners rely on this order: a run's view shows its new status before any listener
 * sees the status event. assign checks the view, and the claim is cleared on the event, so a
 * subagent assigned a task is either still live or its end is still on its way.
 */
describe("run status order", () => {
  it("shows each status in the run's view before its status event is delivered", async () => {
    const orchestrator = await createOrchestrator(
      {
        agents: new FakeAgents(() => new Error("agent exited with code 1")),
        git: new FakeGit(),
        store: new MemoryStore(),
        clock: new FakeClock(),
        processes: new FakeProcesses(),
        ownerPid: 500,
      },
      {
        mode: "headless",
        prompt: "Do it",
        agents: [{ name: "claude", config: { command: ["claude", "acp"] } }],
        base: "c0ffee",
        repoDir: "/repo",
        worktreeRoot: "/worktrees",
        turnTimeoutMs: 30_000,
        maxParallel: 1,
        policy: { default: "allow" },
      },
    );
    const seen: [RunStatus, RunStatus | undefined][] = [];
    orchestrator.onEvent((event) => {
      if (event.type !== "status") return;
      seen.push([event.status, orchestrator.runs().find(({ id }) => id === event.runId)?.status]);
    });
    orchestrator.start();
    await orchestrator.done;
    expect(seen.at(-1)?.[0]).toBe("failed");
    for (const [status, view] of seen) expect(view).toBe(status);
  });
});
