import { describe, expect, it, vi } from "vitest";
import { agentActor, PERSON, systemActor } from "../src/contracts/index.js";
import { DEFAULT_PERMISSIONS } from "../src/core/config.js";
import { createOrchestrator } from "../src/core/orchestrator.js";
import {
  briefSender,
  personActionSender,
  reviewSender,
  scheduleRunSender,
  workerUpdatesSender,
} from "../src/core/senders.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses, MemoryStore } from "./fakes.js";

const relay = { from: agentActor("relay", "conversation-1"), onBehalfOf: PERSON };

async function setup(promptSender?: typeof relay) {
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
    },
    {
      mode: "interactive",
      prompt: "fix the typo",
      agents: [{ name: "fixture", config: { command: ["fixture"] } }],
      base: "c0ffee",
      repoDir: "/repo",
      worktreeRoot: "/repo.worktrees",
      turnTimeoutMs: 120_000,
      maxParallel: 1,
      policy: DEFAULT_PERMISSIONS,
      promptContext: () => "Operating context",
      trace: () => ({ traceId: "conversation-1", chatId: "conversation-1" }),
      ...(promptSender ? { promptSender } : {}),
    },
  );
  orch.start();
  await vi.waitFor(() => expect(orch.runs()[0]?.status).toBe("idle"));
  const sent = () => agents.sessions[0]?.prompts ?? [];
  const prompts = () => store.events.flatMap((event) => (event.type === "prompt" ? [event] : []));
  const reply = async (
    ...args: Parameters<typeof orch.reply> extends [string, ...infer R] ? R : never
  ) => {
    const turns = sent().length;
    await orch.reply("r1", ...args);
    await vi.waitFor(() => {
      expect(sent()).toHaveLength(turns + 1);
      expect(orch.runs()[0]?.status).toBe("idle");
    });
  };
  return { orch, store, sent, prompts, reply };
}

describe("Code60 tool calls", () => {
  it("records a gateway call on the run of the agent that made it", async () => {
    const { orch, store } = await setup();
    const call = {
      name: "code60_dispatch_worker",
      input: { sha256: "a".repeat(64), chars: 120 },
      outcome: "error" as const,
      durationMs: 14,
      error: "Refused",
    };
    orch.toolCalled("r1", call);
    expect(store.events.find((event) => event.type === "code60Tool")).toMatchObject({
      runId: "r1",
      ...call,
    });
    await orch.shutdown();
  });
});

describe("who a prompt comes from", () => {
  it("records a dispatched worker's first prompt as its orchestrator's, for the person", async () => {
    const { orch, store, prompts } = await setup(relay);
    expect(store.records.get("r1")?.firstPromptSender).toEqual(relay);
    expect(prompts()[0]?.message).toMatchObject({
      channel: "dispatch",
      from: relay.from,
      onBehalfOf: PERSON,
      to: { kind: "agent", role: "worker", id: "r1" },
      trace: { traceId: "conversation-1", chatId: "conversation-1", runId: "r1" },
    });
    // The orchestrator wrote it, but it is not one of Code60's own automatic updates.
    expect(prompts()[0]).not.toHaveProperty("origin");
    await orch.shutdown();
  });

  it("records the person as the sender when nobody else is named", async () => {
    const { orch, store, prompts } = await setup();
    expect(store.records.get("r1")).not.toHaveProperty("firstPromptSender");
    expect(prompts()[0]?.message).toMatchObject({ channel: "request", from: PERSON });
    expect(prompts()[0]?.message).not.toHaveProperty("onBehalfOf");
    await orch.shutdown();
  });

  it("keeps a follow-up from the orchestrator apart from one the person typed", async () => {
    const { orch, sent, prompts, reply } = await setup(relay);
    await reply("now add tests", { channel: "dispatch", ...relay });
    await reply("thanks");
    // The delivered text is the same either way until the receiver is told who wrote it.
    expect(sent().at(-2)).toBe("Operating context\n\n--- User request ---\nnow add tests");
    expect(prompts().map((prompt) => [prompt.message?.channel, prompt.message?.from.kind])).toEqual(
      [
        ["dispatch", "agent"],
        ["dispatch", "agent"],
        ["request", "person"],
      ],
    );
    expect(prompts().map((prompt) => prompt.origin)).toEqual([undefined, undefined, undefined]);
    await orch.shutdown();
  });

  it("marks Code60's own prompts automatic and says which part of it sent them", async () => {
    const { orch, sent, prompts, reply } = await setup();
    await reply(
      "Worker r2: finished",
      workerUpdatesSender("worker.updates.relay", undefined, "t1"),
    );
    expect(sent().at(-1)).toBe(
      "Operating context\n\n--- Automatic Code60 update (not written by the user) ---\nWorker r2: finished",
    );
    const update = prompts().at(-1);
    expect(update?.origin).toBe("automatic");
    expect(update?.message).toMatchObject({
      channel: "worker-update",
      from: { kind: "system" },
      trace: { taskId: "t1" },
    });
    expect(update?.message?.parts.at(-1)).toMatchObject({
      kind: "quoted",
      author: { kind: "agent", role: "worker" },
      authority: "data-only",
      promptId: "worker.updates.relay",
    });
    await reply("Gate request", briefSender(systemActor("line")));
    expect(prompts().at(-1)?.message).toMatchObject({
      channel: "brief",
      from: { kind: "system", role: "line" },
    });
    await orch.shutdown();
  });
});

describe("named senders", () => {
  it("describes each automatic prompt by channel, author and authority", () => {
    expect(scheduleRunSender()).toMatchObject({
      channel: "timer",
      automatic: true,
      part: { promptId: "task.schedule-run", authority: "may-instruct" },
    });
    expect(briefSender()).toMatchObject({
      channel: "brief",
      from: { kind: "system", role: "supervisor" },
      part: { authority: "data-only" },
    });
    expect(personActionSender("plan.accepted.relay")).toMatchObject({
      channel: "update",
      onBehalfOf: PERSON,
      automatic: true,
      part: { promptId: "plan.accepted.relay", author: { kind: "system" } },
    });
    expect(personActionSender("task.continue", "Keep going.").part).toMatchObject({
      edited: true,
    });
    expect(reviewSender("review.feedback-prefix.relay").part).toMatchObject({
      author: PERSON,
      authority: "may-instruct",
    });
    expect(workerUpdatesSender("worker.updates.project")).not.toHaveProperty("trace");
  });
});
