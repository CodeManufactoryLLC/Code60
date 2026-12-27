import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CampaignTask } from "../src/bridge/index.js";
import type { FakeSession } from "./fakes.js";
import { type AssistantHost, assistantHost, wait } from "./support/assistant-host.js";

// Campaign assistants and Relay against their real conversations and the real campaign store:
// which turns lead with a campaign's rules (REQ-012, REQ-013, INV-003, M1).

const RULE = "Combine pending work onto one branch and one PR.";
const BLOCK = '--- Campaign rules (set by the person for campaign "Refunds") ---';

let h: AssistantHost;
beforeEach(async () => {
  h = await assistantHost();
});
afterEach(() => h.close());

const saveRule = (campaign: string, text: string) =>
  h.plugins.invoke("campaigns", "saveRule", {
    ...h.identity,
    id: campaign,
    action: "create",
    text,
  });

/** An assistant of `campaign`, opened, and the session its turns go to. */
async function assistant(campaign: string, name: string) {
  const before = h.agents.sessions.length;
  const { agent } = await h.host.manage({
    type: "create",
    name,
    instructions: "Watch the bug reports.",
    campaign,
  });
  if (!agent) throw new Error("Missing the assistant");
  const chat = await h.open(agent.id);
  await vi.waitFor(() => expect(h.agents.sessions.length).toBeGreaterThan(before), wait);
  const session = h.agents.sessions[before] as FakeSession;
  const say = async (text: string) => {
    const turns = session.prompts.length;
    await h.host.action({ type: "send", id: chat, text });
    await vi.waitFor(() => expect(session.prompts.length).toBeGreaterThan(turns), wait);
    await vi.waitFor(() => expect(h.chatOf(agent.id)?.run?.status).toBe("idle"), wait);
    return session.prompts.at(-1) ?? "";
  };
  return { agent, session, say };
}

it("leads an assistant's own turns and its subagents' with its campaign's rules", async () => {
  await saveRule(h.campaign, RULE);
  const { session, say } = await assistant(h.campaign, "Bug Tracker");
  const turn = await say("Fix the typo");
  expect(turn).toContain(`${BLOCK}\n`);
  expect(turn).toContain(`1. ${RULE}`);

  const context = await h.tool(session, "code60_get_context");
  const { task } = (await h.tool(session, "code60_tasks", {
    action: "create",
    task: { title: "Fix the typo" },
  })) as unknown as CampaignTask;
  const before = h.agents.sessions.length;
  // The fake Git records a worktree; the worker starts in it, so it has to exist.
  const add = h.git.addWorktree.bind(h.git);
  h.git.addWorktree = async (spec) => {
    await add(spec);
    await mkdir(spec.path, { recursive: true });
  };
  await h.tool(session, "code60_dispatch_agent", {
    scope: context.scope,
    requestId: "typo",
    prompt: "Fix the typo",
    campaignTask: task.id,
  });
  await vi.waitFor(() => expect(h.agents.sessions.length).toBeGreaterThan(before), wait);
  const worker = h.agents.sessions.at(-1) as FakeSession;
  await vi.waitFor(() => expect(worker.prompts.length).toBeGreaterThan(0), wait);
  expect(worker.prompts[0]).toContain(`${BLOCK}\n`);
  expect(worker.prompts[0]).toContain(`1. ${RULE}\n--- End campaign rules ---\n\nFix the typo`);
});

it("gives Relay and another campaign's assistant none of a campaign's rules", async () => {
  await saveRule(h.campaign, RULE);
  const relay = h.agents.sessions[0] as FakeSession;
  const relayChat = h.host.snapshots(true).find((chat) => !chat.customAgentId);
  const relayId = relayChat?.conversationId ?? relayChat?.run?.id;
  if (!relayId) throw new Error("Relay's chat is not listed");
  const turns = relay.prompts.length;
  await h.host.action({ type: "send", id: relayId, text: "How is it going?" });
  await vi.waitFor(() => expect(relay.prompts.length).toBeGreaterThan(turns), wait);
  expect(relay.prompts.at(-1)).not.toContain("Campaign rules");
  expect(relay.prompts.at(-1)).not.toContain(RULE);

  const other = randomUUID();
  await h.plugins.invoke("campaigns", "create", { ...h.identity, id: other, title: "Billing" });
  const { say } = await assistant(other, "Invoices");
  const turn = await say("Check the invoices");
  expect(turn).not.toContain("Campaign rules");
  expect(turn).not.toContain(RULE);
});

it("AC-02, AC-06: a waiting or declined proposal is in no turn; an approved one is in the next", async () => {
  const { session, say } = await assistant(h.campaign, "Bug Tracker");
  const proposed = (await h.tool(session, "code60_propose_campaign_rule", {
    action: "create",
    text: RULE,
  })) as { proposal: string };
  expect(await say("Go on")).not.toContain(RULE);
  await h.plugins.invoke("campaigns", "answerRule", {
    ...h.identity,
    id: h.campaign,
    proposalId: proposed.proposal,
    outcome: "decline",
    note: "Too broad.",
  });
  expect(await say("Go on")).not.toContain(RULE);
  const again = (await h.tool(session, "code60_propose_campaign_rule", {
    action: "create",
    text: RULE,
  })) as { proposal: string };
  await h.plugins.invoke("campaigns", "answerRule", {
    ...h.identity,
    id: h.campaign,
    proposalId: again.proposal,
    outcome: "approve",
  });
  expect(await say("Go on")).toContain(`1. ${RULE}`);
});
