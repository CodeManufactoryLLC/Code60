import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CampaignTask } from "../src/bridge/index.js";
import { type AssistantHost, assistantHost, wait } from "./support/assistant-host.js";

// What a side chat's own session may do: a campaign assistant's tools without the schedule
// tools, and a subagent only for a task, as an assistant's.

let h: AssistantHost;
let id: string;
beforeEach(async () => {
  h = await assistantHost();
  const { agent } = await h.host.manage({ type: "create-side", campaign: h.campaign });
  id = agent?.id ?? "";
  await h.open(id);
});
afterEach(() => h.close());

const session = () => {
  const [, second] = h.agents.sessions;
  if (!second) throw new Error("The side chat has no session");
  return second;
};
const tool = (name: string, args: unknown = {}) => h.tool(session(), name, args);
const role = () => {
  const server = session().spec?.mcpServers?.find((entry) => entry.name === "code60");
  if (!server || "type" in server) throw new Error("Missing gateway");
  return server.env?.find(({ name }) => name === "CODE60_MCP_ROLE")?.value;
};

it("runs its session in the side chat role", () => {
  expect(role()).toBe("side-chat");
});

it("refuses each schedule tool with the reason, and sets no schedule", async () => {
  const refusal = "A side chat has no schedules. A campaign assistant does scheduled work.";
  await expect(
    tool("code60_set_schedule", {
      name: "Hourly look",
      brief: "Look at the flaky test.",
      when: { type: "interval", everyMinutes: 60 },
    }),
  ).rejects.toThrow(refusal);
  for (const name of ["code60_list_schedules", "code60_report_run", "code60_end_schedule"])
    await expect(tool(name, {})).rejects.toThrow(refusal);
  expect(await h.hub.list()).toEqual([]);
  // The person has none to end, pause or run either.
  expect(h.chatOf(id)?.schedules).toBeUndefined();
});

it("starts a subagent only for a task of the campaign, as an assistant does", async () => {
  const chat = h.chatOf(id)?.run?.id ?? "";
  await h.host.action({ type: "send", id: chat, text: "Fix the typo" });
  await vi.waitFor(() => expect(h.chatOf(id)?.run?.status).toBe("idle"), wait);
  const context = await tool("code60_get_context");
  const dispatch = { scope: context.scope, requestId: "typo", prompt: "Fix the typo" };
  await expect(tool("code60_dispatch_agent", dispatch)).rejects.toThrow();
  await expect(
    tool("code60_dispatch_agent", { ...dispatch, campaignTask: "none-1a2b3c" }),
  ).rejects.toThrow();
  const { task } = (await tool("code60_tasks", {
    action: "create",
    task: { title: "Fix the typo" },
  })) as unknown as CampaignTask;
  await tool("code60_dispatch_agent", { ...dispatch, campaignTask: task.id });
  await vi.waitFor(() => expect(h.git.worktrees).toHaveLength(1), wait);
});

it("is refused the Work Owner's question card and the assistant tools", async () => {
  await expect(tool("code60_ask_person", { path: "plan.md" })).rejects.toThrow(
    "Only a campaign's Work Owner can use this tool.",
  );
  expect(await tool("code60_list_assistants")).toEqual({
    status: "not_done",
    reason: "Only Relay and a campaign's Work Owner manage assistants.",
  });
});

it("leads each turn with the side chat rules, the campaign's rules and no special instructions", async () => {
  await h.plugins.invoke("campaigns", "saveRule", {
    ...h.identity,
    id: h.campaign,
    action: "create",
    text: "Combine pending work onto one branch and one PR.",
  });
  const chat = h.chatOf(id)?.run?.id ?? "";
  for (const text of ["What is this campaign for?", "And who leads it?"]) {
    const turns = session().prompts.length;
    await h.host.action({ type: "send", id: chat, text });
    await vi.waitFor(() => expect(session().prompts.length).toBeGreaterThan(turns), wait);
    await vi.waitFor(() => expect(h.chatOf(id)?.run?.status).toBe("idle"), wait);
    const prompt = session().prompts.at(-1) ?? "";
    expect(prompt).toContain(
      '--- Campaign side chat ---\nYou are a side chat in the campaign "Refunds"',
    );
    expect(prompt).toContain(`campaign:${h.campaign}`);
    expect(prompt).toContain("Work the person asks for in this chat is your own work");
    expect(prompt).toContain("You have no standing job, no special instructions and no schedule.");
    // The campaign's rules lead it as they lead an assistant's turn.
    expect(prompt).toContain("--- Campaign rules (set by the person for this campaign) ---\n");
    expect(prompt).toContain("1. Combine pending work onto one branch and one PR.");
    expect(prompt).not.toContain("--- Campaign assistant ---");
    expect(prompt).not.toContain("Special instructions");
    expect(prompt).not.toContain("You are Relay");
  }
});
