import { describe, expect, it, vi } from "vitest";
import { renderGlobalRules } from "../src/contracts/index.js";
import { DEFAULT_PERMISSIONS } from "../src/core/config.js";
import { createOrchestrator } from "../src/core/orchestrator.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses, MemoryStore } from "./fakes.js";

async function setup(
  mode: "interactive" | "headless",
  globalRules: (() => string) | undefined,
  promptContext?: () => string,
) {
  const agents = new FakeAgents();
  const store = new MemoryStore();
  const orch = await createOrchestrator(
    {
      agents,
      git: new FakeGit(),
      store,
      clock: new FakeClock(),
      processes: new FakeProcesses(),
      ownerPid: 42,
      newRunId: () => "r1",
      ...(globalRules ? { globalRules } : {}),
    },
    {
      mode,
      prompt: "fix the typo",
      agents: [{ name: "fixture", config: { command: ["fixture"] } }],
      base: "c0ffee",
      repoDir: "/repo",
      worktreeRoot: "/repo.worktrees",
      turnTimeoutMs: 120_000,
      maxParallel: 1,
      policy: DEFAULT_PERMISSIONS,
      ...(promptContext ? { promptContext } : {}),
    },
  );
  orch.start();
  const settled = mode === "interactive" ? "idle" : "finished";
  await vi.waitFor(() => expect(orch.runs()[0]?.status).toBe(settled));
  const sent = () => agents.sessions[0]?.prompts ?? [];
  const reply = async (text: string) => {
    const turns = sent().length;
    await orch.reply("r1", text);
    await vi.waitFor(() => {
      expect(sent()).toHaveLength(turns + 1);
      expect(orch.runs()[0]?.status).toBe("idle");
    });
  };
  return { orch, store, sent, reply };
}

describe("global rules in agent turns", () => {
  it("leads a worker's first turn and each later turn with the rules as they are then", async () => {
    let rules = "Use metric units.";
    const { orch, store, sent, reply } = await setup("interactive", () => rules);
    expect(sent()).toEqual([`${renderGlobalRules("Use metric units.")}\n\nfix the typo`]);

    rules = "Ask before you add a dependency.";
    await reply("now add tests");
    expect(sent().at(-1)).toBe(
      `${renderGlobalRules("Ask before you add a dependency.")}\n\nnow add tests`,
    );
    // The transcript keeps the text that was typed; the rules are not recorded as a prompt.
    expect(store.events.flatMap((event) => (event.type === "prompt" ? [event.text] : []))).toEqual([
      "fix the typo",
      "now add tests",
    ]);
    await orch.shutdown();
  });

  it("puts the rules ahead of an orchestration chat's operating context", async () => {
    const { orch, sent, reply } = await setup(
      "interactive",
      () => "Be brief.",
      () => "Operating context",
    );
    await reply("hello");
    expect(sent().at(-1)).toBe(
      `${renderGlobalRules("Be brief.")}\n\nOperating context\n\n--- User request ---\nhello`,
    );
    await orch.shutdown();
  });

  it("records each turn's envelope, whose stored text is exactly what the agent received", async () => {
    const { orch, store, sent, reply } = await setup(
      "interactive",
      () => "Be brief.",
      () => "Operating context",
    );
    await reply("hello");
    const prompts = store.events.flatMap((event) => (event.type === "prompt" ? [event] : []));
    expect(prompts).toHaveLength(2);
    for (const [index, prompt] of prompts.entries()) {
      const delivered = sent()[index] as string;
      expect(prompt.message?.delivered.chars).toBe(delivered.length);
      await vi.waitFor(async () =>
        expect(await store.readBlob(prompt.message?.delivered.sha256 ?? "")).toBe(delivered),
      );
      // The parts account for every delivered character.
      expect(prompt.message?.parts.reduce((sum, part) => sum + part.chars, 0)).toBe(
        delivered.length,
      );
    }
    expect(prompts[1]?.message).toMatchObject({
      v: 1,
      channel: "request",
      intent: "instruct",
      from: { kind: "person" },
      to: { kind: "agent", role: "worker", id: "r1" },
      trace: { traceId: "r1", runId: "r1" },
    });
    expect(prompts[1]?.message?.parts.map((part) => [part.kind, part.promptId])).toEqual([
      ["rules", "context.global-rules"],
      ["contract", undefined],
      ["notice", "context.turn-delimiter"],
      ["instruction", undefined],
    ]);
    expect(prompts[1]?.message?.parts[0]?.fingerprint).toMatch(/^sha256:[a-f0-9]{64}$/);
    await orch.shutdown();
  });

  it("sends the turn and says so when the delivered text cannot be kept", async () => {
    const { orch, store, sent, reply } = await setup("interactive", undefined);
    const warnings: string[] = [];
    orch.onWarning((warning) => warnings.push(warning));
    store.putBlob = async () => {
      throw new Error("disk is full");
    };
    await reply("next");
    expect(sent().at(-1)).toBe("next");
    await vi.waitFor(() =>
      expect(warnings).toEqual(["could not keep the delivered prompt of run r1: disk is full"]),
    );
    await orch.shutdown();
  });

  it("sends turns unchanged when no rules are saved", async () => {
    for (const rules of [undefined, () => "", () => " \n"]) {
      const { orch, sent, reply } = await setup("interactive", rules);
      await reply("next");
      expect(sent()).toEqual(["fix the typo", "next"]);
      await orch.shutdown();
    }
  });

  it("leads a headless run's one turn with the rules, as a Scheduled Job supplies them", async () => {
    const { orch, store, sent } = await setup("headless", () => "Use metric units.");
    expect(sent()).toEqual([`${renderGlobalRules("Use metric units.")}\n\nfix the typo`]);
    expect(store.events.flatMap((event) => (event.type === "prompt" ? [event.text] : []))).toEqual([
      "fix the typo",
    ]);
    await orch.shutdown();
  });

  it("sends a headless run unchanged when no rules are supplied, as for the CLI", async () => {
    const { orch, sent } = await setup("headless", undefined);
    expect(sent()).toEqual(["fix the typo"]);
    await orch.shutdown();
  });
});
