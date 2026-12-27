import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSession } from "../src/application/conversation-coordinator.js";
import { dispatchOrigin } from "../src/application/host-chat-tools.js";
import { renderCampaignRules, renderGlobalRules } from "../src/contracts/index.js";
import { DEFAULT_PERMISSIONS } from "../src/core/config.js";
import { DEFAULT_CONFIG, defaultDeps, prepareRecovery, prepareRuns } from "../src/core/index.js";
import { createOrchestrator } from "../src/core/orchestrator.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses, MemoryStore } from "./fakes.js";
import { createHermeticEnvironment, type HermeticEnvironment } from "./support/hermetic-env.js";

const RULE = "Combine pending work onto one branch and one PR.";

async function setup(options: {
  globalRules?: () => string;
  campaignRules?: () => string | undefined;
  promptContext?: () => string;
}) {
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
      ...(options.globalRules ? { globalRules: options.globalRules } : {}),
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
      ...(options.promptContext ? { promptContext: options.promptContext } : {}),
      ...(options.campaignRules ? { campaignRules: options.campaignRules } : {}),
    },
  );
  orch.start();
  await vi.waitFor(() => expect(orch.runs()[0]?.status).toBe("idle"));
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

describe("campaign rules in agent turns", () => {
  it("A-004: lead with the global rules, then the campaign rules, then the operating context", async () => {
    const campaign = renderCampaignRules("Refunds", [RULE]);
    const { orch, store, sent, reply } = await setup({
      globalRules: () => "Be brief.",
      campaignRules: () => campaign,
      promptContext: () => "Operating context",
    });
    await reply("hello");
    expect(sent().at(-1)).toBe(
      `${renderGlobalRules("Be brief.")}\n\n${campaign}\n\nOperating context\n\n--- User request ---\nhello`,
    );
    // A-013: the rules are not in the transcript; the envelope records them as rules parts.
    const prompts = store.events.flatMap((event) => (event.type === "prompt" ? [event] : []));
    expect(prompts.map(({ text }) => text)).toEqual(["fix the typo", "hello"]);
    expect(prompts[1]?.message?.parts.map((part) => [part.kind, part.promptId])).toEqual([
      ["rules", "context.global-rules"],
      ["rules", "context.campaign-rules"],
      ["contract", undefined],
      ["notice", "context.turn-delimiter"],
      ["instruction", undefined],
    ]);
    const delivered = sent().at(-1) as string;
    expect(prompts[1]?.message?.parts.reduce((sum, part) => sum + part.chars, 0)).toBe(
      delivered.length,
    );
    await orch.shutdown();
  });

  it("A-014: read at each turn, so a change applies from the next one, and none sends nothing", async () => {
    let rules: string | undefined = renderCampaignRules("Refunds", ["Old rule."]);
    const { orch, sent, reply } = await setup({ campaignRules: () => rules });
    expect(sent()).toEqual([`${rules}\n\nfix the typo`]);
    rules = renderCampaignRules("Refunds", ["New rule."]);
    await reply("next");
    expect(sent().at(-1)).toBe(`${rules}\n\nnext`);
    expect(sent().at(-1)).not.toContain("Old rule.");
    rules = undefined;
    await reply("last");
    expect(sent().at(-1)).toBe("last");
    await orch.shutdown();
  });
});

describe("a Work Owner's subagent (AC-01)", () => {
  let hermetic: HermeticEnvironment;
  let repo: string;
  beforeEach(async () => {
    hermetic = await createHermeticEnvironment({ prefix: "code60-campaign-rules-run-" });
    repo = join(hermetic.home, "repo");
    await mkdir(repo);
  });
  afterEach(() => hermetic.cleanup());

  it("starts its first turn with the global rules, then its campaign's rules", async () => {
    const campaign = renderCampaignRules("Refunds", [RULE]);
    const agents = new FakeAgents();
    const git = new FakeGit();
    git.repoInfo = async () => ({ topLevel: repo, commonDir: join(repo, ".git") });
    const session = { chatDirectory: null } as unknown as ChatSession;
    const origin = dispatchOrigin(session, () => campaign);
    // Outside a campaign a chat's workers get none.
    expect(dispatchOrigin(session)).not.toHaveProperty("campaignRules");
    const prepared = await prepareRuns(
      {
        ...defaultDeps(),
        agents,
        git,
        processes: new FakeProcesses(),
        usage: () => {},
        globalRules: () => "Be brief.",
      },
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
      await expect.poll(() => agents.sessions[0]?.prompts.length ?? 0).toBe(1);
      expect(agents.sessions[0]?.prompts[0]).toBe(
        `${renderGlobalRules("Be brief.")}\n\n${campaign}\n\nfix the typo`,
      );
      expect(agents.sessions[0]?.prompts[0]).toContain(`1. ${RULE}`);
    } finally {
      await prepared.orchestrator.shutdown(true);
    }
  });
});

describe("a Work Owner's subagent continued after its run ended (B1)", () => {
  let hermetic: HermeticEnvironment;
  let repo: string;
  beforeEach(async () => {
    hermetic = await createHermeticEnvironment({ prefix: "code60-campaign-rules-recovery-" });
    repo = join(hermetic.home, "repo");
    await mkdir(repo);
  });
  afterEach(() => hermetic.cleanup());

  it.each(["restored", "handed off"] as const)(
    "leads its next turn with the campaign rules when %s",
    async (how) => {
      const campaign = renderCampaignRules("Refunds", [RULE]);
      const agents = new FakeAgents();
      const git = new FakeGit();
      git.repoInfo = async () => ({ topLevel: repo, commonDir: join(repo, ".git") });
      const deps = {
        ...defaultDeps(),
        agents,
        git,
        processes: new FakeProcesses(),
        usage: () => {},
        globalRules: () => "Be brief.",
      };
      const initial = await prepareRuns(
        deps,
        {
          prompt: "fix the typo",
          agents: ["claude"],
          cwd: repo,
          env: hermetic.env,
          mode: "headless",
          campaignRules: () => campaign,
        },
        DEFAULT_CONFIG,
      );
      initial.orchestrator.start();
      await initial.orchestrator.done;
      const record = (await initial.workspace.store.list())[0];
      if (!record) throw new Error("missing record");
      const { orchestrator } = await prepareRecovery(
        deps,
        initial.workspace,
        record,
        hermetic.env,
        {},
        undefined,
        DEFAULT_CONFIG,
        undefined,
        undefined,
        { campaignRules: () => campaign },
      );
      try {
        const expected = `${renderGlobalRules("Be brief.")}\n\n${campaign}\n\n`;
        if (how === "restored") {
          expect(await orchestrator.restore(record.id)).toEqual({ type: "restored" });
          orchestrator.reply(record.id, "carry on");
          await expect.poll(() => agents.sessions.at(-1)?.prompts.at(-1)).toContain("carry on");
          expect(agents.sessions.at(-1)?.prompts.at(-1)?.startsWith(expected)).toBe(true);
        } else {
          agents.restoreUnavailable = true;
          expect((await orchestrator.restore(record.id)).type).toBe("handoff-required");
          await orchestrator.handoff(record.id, "Check existing work.", "carry on", "gone");
          await expect.poll(() => agents.sessions.at(-1)?.prompts.at(-1)).toContain("carry on");
          expect(agents.sessions.at(-1)?.prompts.at(-1)?.startsWith(expected)).toBe(true);
        }
      } finally {
        await orchestrator.shutdown(true);
      }
    },
  );
});
