import { describe, expect, it } from "vitest";
import { ActiveClock, activeDeadline } from "../../src/core/kernel/index.js";
import { createOrchestrator } from "../../src/core/orchestrator.js";
import type { FakeSession } from "../fakes.js";
import { kernelHarness } from "../support/kernel-harness.js";

describe("kernel contract: active time (section 2.5)", () => {
  it("advances only while running and continues from saved time", async () => {
    const { clock } = kernelHarness();
    const active = new ActiveClock(clock, 500);
    expect(active.elapsed).toBe(500);
    await clock.advance(1_000);
    expect(active.elapsed).toBe(500);
    active.set(true);
    active.set(true);
    await clock.advance(250);
    expect(active.running).toBe(true);
    expect(active.elapsed).toBe(750);
    active.set(false);
    await clock.advance(5_000);
    expect(active.running).toBe(false);
    expect(active.elapsed).toBe(750);
  });

  it("fires a deadline on active time, never while the clock is stopped", async () => {
    const { clock } = kernelHarness();
    const active = new ActiveClock(clock);
    let expired = 0;
    const deadline = activeDeadline(clock, active, 1_000, () => {
      expired += 1;
    });
    deadline.sync();
    await clock.advance(10_000);
    expect(expired).toBe(0);

    active.set(true);
    deadline.sync();
    await clock.advance(600);
    active.set(false);
    deadline.sync();
    await clock.advance(10_000);
    expect(expired).toBe(0);

    active.set(true);
    deadline.sync();
    await clock.advance(399);
    expect(expired).toBe(0);
    await clock.advance(1);
    expect(expired).toBe(1);
    await clock.advance(10_000);
    expect(expired).toBe(1);
  });

  it("never fires once cleared", async () => {
    const { clock } = kernelHarness();
    const active = new ActiveClock(clock);
    let expired = 0;
    const deadline = activeDeadline(clock, active, 100, () => {
      expired += 1;
    });
    active.set(true);
    deadline.sync();
    deadline.clear();
    deadline.sync();
    await clock.advance(1_000);
    expect(expired).toBe(0);
  });
});

describe("kernel contract: runs on active time", () => {
  const once = [{ optionId: "o", name: "Allow once", kind: "allow_once" }];

  async function start() {
    const { agents, git, clock, processes, store } = kernelHarness();
    agents.script = () => "hang";
    const orchestrator = await createOrchestrator(
      { agents, git, store, clock, processes, ownerPid: 500 },
      {
        mode: "interactive",
        prompt: "Do it",
        agents: [{ name: "claude", config: { command: ["claude", "acp"] } }],
        base: "c0ffee",
        repoDir: "/repo",
        worktreeRoot: "/worktrees",
        turnTimeoutMs: 30_000,
        maxParallel: 1,
        policy: { default: "ask", read: "allow" },
      },
    );
    orchestrator.start();
    await expect.poll(() => agents.sessions[0]?.turnActive).toBe(true);
    const id = orchestrator.runs()[0]?.id ?? "";
    return { orchestrator, store, clock, id, fake: agents.sessions[0] as FakeSession };
  }

  it("does not time a turn out while a person decides a permission", async () => {
    const { orchestrator, clock, fake } = await start();
    await clock.advance(20_000);
    const answer = fake.requestPermission({
      toolCallId: "t1",
      title: "Run",
      kind: "execute",
      options: once,
    });
    await expect.poll(() => orchestrator.runs()[0]?.status).toBe("waiting");
    // Far longer than the turn timeout: the deadline stands still while waiting.
    await clock.advance(600_000);
    expect(orchestrator.runs()[0]?.status).toBe("waiting");
    expect(fake.cancels).toBe(0);

    const [pending] = orchestrator.runs()[0]?.pending ?? [];
    orchestrator.answerPermission(pending?.id ?? "", "allow");
    expect(await answer).toBe("allow");
    await expect.poll(() => orchestrator.runs()[0]?.status).toBe("running");
    await clock.advance(9_999);
    expect(fake.cancels).toBe(0);
    await clock.advance(1);
    await expect.poll(() => fake.cancels).toBe(1);
    await orchestrator.shutdown(true);
  });

  it("saves the active time of its turns in the run record", async () => {
    const { orchestrator, store, clock, id, fake } = await start();
    await clock.advance(4_000);
    fake.endTurn("end_turn");
    await expect.poll(() => orchestrator.runs()[0]?.status).toBe("idle");
    // Idle time is not active time.
    await clock.advance(60_000);
    await orchestrator.shutdown();
    expect((await store.read(id)).activeMs).toBe(4_000);
  });
});
