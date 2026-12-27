import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  type AssistantChangePorts,
  AssistantChanges,
  runModel,
} from "../src/application/assistant-changes.js";
import { savedProvider } from "../src/application/relay-store.js";
import type { AssistantChangeCard, CustomAgent } from "../src/bridge/index.js";
import { DECISION_ANSWER_RULE, mcpToolsForRole } from "../src/contracts/index.js";
import { code60Paths } from "../src/platform/index.js";
import { type AssistantHost, assistantHost, wait } from "./support/assistant-host.js";

// The assistant tools as Relay, a Work Owner and a campaign assistant call them: every change
// waits for the person's Confirm on a card in the chat that asked.

let h: AssistantHost;
beforeEach(async () => {
  h = await assistantHost();
});
afterEach(() => h.close());

const relay = () => h.agents.sessions[0]!;
const relayChat = () => h.host.snapshots(true)[0]!;
const cards = (): AssistantChangeCard[] => relayChat().assistantCards ?? [];
const change = (args: Record<string, unknown>) =>
  h.tool(relay(), "code60_change_assistant", args) as Promise<{
    status: string;
    cardId?: string;
    reason?: string;
  }>;
const names = () =>
  h.host
    .summaries()
    .filter((agent) => !agent.archived)
    .map(({ name }) => name);
/** The person answers the card in Relay's chat; their answer is Relay's next message. */
async function answer(cardId: string, confirmed: boolean): Promise<string> {
  const before = relay().prompts.length;
  await h.host.action({
    type: "answer-assistant-change",
    id: relayChat().run!.id,
    cardId,
    confirmed,
  });
  await vi.waitFor(() => expect(relay().prompts.length).toBe(before + 1), wait);
  return relay().prompts.at(-1) ?? "";
}
async function created(name: string): Promise<CustomAgent> {
  const summary = h.host.summaries().find((agent) => agent.name === name);
  if (!summary) throw new Error(`No ${name}`);
  return (await h.host.manage({ type: "read", id: summary.id })).agent!;
}

it("offers the tools to Relay and Work Owners only", () => {
  const offered = (role: Parameters<typeof mcpToolsForRole>[0]) =>
    mcpToolsForRole(role).some(({ name }) => name === "code60_change_assistant");
  expect(offered("relay")).toBe(true);
  expect(offered("work-owner")).toBe(true);
  expect(offered("assistant")).toBe(false);
  expect(offered("campaign-assistant")).toBe(false);
  expect(offered("project")).toBe(false);
});

it("creates nothing until the person confirms, then exactly what the card showed", async () => {
  await vi.waitFor(() => expect(relayChat().run?.status).toBe("idle"), wait);
  const result = await change({
    action: "create",
    name: "Docs Keeper",
    instructions: "Keep the docs in step with the code.",
    schedule: { everyMinutes: 60 },
  });
  expect(result).toMatchObject({ status: "waiting" });
  expect(names()).not.toContain("Docs Keeper");
  const [card] = cards();
  expect(card).toMatchObject({
    action: "create",
    title: "Create assistant Docs Keeper",
    confirm: "Create",
    danger: false,
    warnings: [],
  });
  expect(card?.fields).toEqual([
    { label: "Name", value: "Docs Keeper" },
    { label: "Instructions", value: "Keep the docs in step with the code." },
    { label: "Where", value: "Custom Assistants (across projects)" },
    { label: "Provider", value: "claude" },
    { label: "Model", value: "The provider's default" },
    { label: "Schedule", value: "Checks in every 1 hour, skipped when nothing changed" },
  ]);

  const message = await answer(card!.id, true);
  const agent = await created("Docs Keeper");
  expect(agent).toMatchObject({ instructions: "Keep the docs in step with the code." });
  expect(agent.campaign).toBeUndefined();
  expect(agent.model).toBeUndefined();
  // The answer names the card, says what the person chose, and reports the result as Code60's.
  expect(message).toContain(
    [
      "--- Answer on a card ---",
      DECISION_ANSWER_RULE,
      `Decision ${card!.id}: Create assistant Docs Keeper`,
      "Answer: Approved.",
      `Code60 reports: Done: Docs Keeper, address assistant:${agent.id}.`,
    ].join("\n"),
  );
  expect((await h.host.manage({ type: "read", id: agent.id })).schedule).toEqual({
    statement: "Keep the docs in step with the code.",
    everyMinutes: 60,
    onlyIfChanged: true,
  });
  expect(cards()).toEqual([]);
  await expect(answer(card!.id, true)).rejects.toThrow(/already answered/);
});

it("changes nothing when the person declines, and says so", async () => {
  await vi.waitFor(() => expect(relayChat().run?.status).toBe("idle"), wait);
  await change({ action: "create", name: "Spare", instructions: "Nothing much." });
  const [card] = cards();
  const message = await answer(card!.id, false);
  expect(message).toContain(
    `Decision ${card!.id}: Create assistant Spare\nAnswer: Cancelled.\nCode60 reports: Nothing was changed.`,
  );
  expect(names()).toEqual([]);
});

it("refuses a name already used in the same scope, on create and on rename", async () => {
  await h.host.manage({ type: "create", name: "Triage", instructions: "Triage." });
  await h.host.manage({
    ...{ type: "create", name: "Sorter", instructions: "Sort." },
    campaign: h.campaign,
  });
  expect(await change({ action: "create", name: "triage", instructions: "Again." })).toEqual({
    status: "not_done",
    reason: "There is already a global assistant named Triage.",
  });
  // The same name in another scope is fine.
  expect(
    await change({ action: "create", name: "Triage", instructions: "x", campaign: h.campaign }),
  ).toMatchObject({ status: "waiting" });
  const sorter = await created("Sorter");
  expect(
    await h.host.workOwnerAssistantTool(
      h.campaign,
      "code60_change_assistant",
      { action: "create", name: "Sorter", instructions: "x" },
      {},
    ),
  ).toEqual({ status: "not_done", reason: "This campaign already has an assistant named Sorter." });
  await h.host.manage({
    ...{ type: "create", name: "Helper", instructions: "Help." },
    campaign: h.campaign,
  });
  expect(
    await change({ action: "edit", assistant: (await created("Helper")).id, name: "SORTER" }),
  ).toEqual({ status: "not_done", reason: "This campaign already has an assistant named Sorter." });
  expect(sorter.name).toBe("Sorter");
});

it("refuses callers outside Relay and the assistant's own Work Owner", async () => {
  const global = (await h.host.manage({ type: "create", name: "G", instructions: "g" })).agent!;
  const own = (
    await h.host.manage({ type: "create", name: "C", instructions: "c", campaign: h.campaign })
  ).agent!;
  const other = crypto.randomUUID();
  const owner = (args: Record<string, unknown>, campaign = h.campaign) =>
    h.host.workOwnerAssistantTool(campaign, "code60_change_assistant", args, {});
  expect(await owner({ action: "pause", assistant: global.id })).toEqual({
    status: "not_done",
    reason: "A Work Owner manages only its own campaign's assistants.",
  });
  expect(await owner({ action: "pause", assistant: own.id }, other)).toMatchObject({
    status: "not_done",
  });
  expect(await owner({ action: "create", name: "N", instructions: "n" }, other)).toMatchObject({
    status: "not_done",
  });
  expect(await owner({ action: "pause", assistant: own.id })).toMatchObject({
    status: "waiting",
  });
  // An assistant's own session calls through its own gateway, and is refused.
  await h.open(own.id);
  const session = h.agents.sessions.at(-1)!;
  expect(
    await h.tool(session, "code60_change_assistant", { action: "pause", assistant: global.id }),
  ).toEqual({
    status: "not_done",
    reason: "Only Relay and a campaign's Work Owner manage assistants.",
  });
  expect(await h.tool(session, "code60_list_assistants")).toEqual({
    status: "not_done",
    reason: "Only Relay and a campaign's Work Owner manage assistants.",
  });
  // ... and above all cannot change the chat it runs in.
  expect(
    await h.tool(session, "code60_change_assistant", { action: "delete", assistant: own.id }),
  ).toEqual({
    status: "not_done",
    reason: "An assistant cannot change, pause or delete the chat it runs in.",
  });
  expect(h.host.summaries().map(({ id }) => id)).toContain(own.id);
});

it("lists what a caller may manage, with fields and state", async () => {
  const global = (
    await h.host.manage({ type: "create", name: "G", instructions: "Global one", model: "m1" })
  ).agent!;
  const own = (
    await h.host.manage({ type: "create", name: "C", instructions: "c", campaign: h.campaign })
  ).agent!;
  await h.host.manage({ type: "pause", id: own.id, revision: own.revision });
  const all = (await h.tool(relay(), "code60_list_assistants")) as {
    assistants: Record<string, unknown>[];
  };
  expect(all.assistants).toEqual([
    {
      id: global.id,
      address: `assistant:${global.id}`,
      name: "G",
      campaign: "global",
      instructions: "Global one",
      provider: "claude",
      model: "m1",
      schedule: "No schedule: works only when messaged",
      state: "idle",
    },
    expect.objectContaining({
      name: "C",
      campaign: { id: h.campaign, address: `campaign:${h.campaign}`, title: "Refunds" },
      state: "paused",
    }),
  ]);
  const owners = (await h.host.workOwnerAssistantTool(
    h.campaign,
    "code60_list_assistants",
    {},
    {},
  )) as { assistants: { name: string }[] };
  expect(owners.assistants.map(({ name }) => name)).toEqual(["C"]);
});

it("defaults to the calling chat's provider and model, and warns without blocking", async () => {
  for (const name of ["A", "B", "C", "D", "E", "F"])
    await h.host.manage({ type: "create", name, instructions: name, campaign: h.campaign });
  const result = await h.host.workOwnerAssistantTool(
    h.campaign,
    "code60_change_assistant",
    {
      action: "create",
      name: "Fast",
      instructions: "Watch the queue.",
      schedule: { everyMinutes: 15, onlyIfChanged: false },
    },
    { provider: "codex", model: "gpt-5" },
  );
  expect(result).toMatchObject({ status: "waiting" });
  const [card] = h.host.changes.cards(`campaign:${h.campaign}`);
  expect(card?.warnings).toEqual([
    "It checks in every 15 minutes, more often than every 30 minutes.",
    "Refunds already has 6 assistants.",
  ]);
  expect(card?.fields).toContainEqual({ label: "Provider", value: "codex" });
  expect(card?.fields).toContainEqual({ label: "Model", value: "gpt-5" });
  expect(card?.fields).toContainEqual({ label: "Where", value: "Campaign Refunds" });
  const answered = await h.host.changes.answer(`campaign:${h.campaign}`, card!.id, true);
  const agent = await created("Fast");
  expect(answered.text).toContain(`Done: Fast, address assistant:${agent.id}.`);
  // What the chat sends it with: the card it answers and how it ended.
  expect(answered.decision).toEqual({
    id: card!.id,
    kind: "assistant-change",
    title: "Create assistant Fast",
    outcome: "approved",
  });
  expect(agent).toMatchObject({ campaign: h.campaign, model: "gpt-5" });
  expect(await savedProvider(join(code60Paths(h.env).customAgents, agent.id))).toBe("codex");
  // A provider of the call's own leaves the chat's model behind, since it may not have it.
  await h.host.workOwnerAssistantTool(
    h.campaign,
    "code60_change_assistant",
    { action: "create", name: "Other", instructions: "x", provider: "claude" },
    { provider: "codex", model: "gpt-5" },
  );
  expect(h.host.changes.cards(`campaign:${h.campaign}`)[0]?.fields).toContainEqual({
    label: "Model",
    value: "The provider's default",
  });
  expect(
    await change({ action: "create", name: "X", instructions: "x", provider: "gemini" }),
  ).toEqual({
    status: "not_done",
    reason: "gemini is not a connected provider. Connected: claude, codex.",
  });
});

it("shows only the changed fields old beside new, and applies exactly those", async () => {
  await vi.waitFor(() => expect(relayChat().run?.status).toBe("idle"), wait);
  const agent = (
    await h.host.manage({ type: "create", name: "Docs", instructions: "Keep docs.", model: "m1" })
  ).agent!;
  expect(await change({ action: "edit", assistant: agent.id, name: "Docs" })).toEqual({
    status: "not_done",
    reason: "Nothing would change: Docs already has these.",
  });
  await change({
    action: "edit",
    assistant: `assistant:${agent.id}`,
    name: "Docs Keeper",
    schedule: { everyMinutes: 120 },
  });
  const [card] = cards();
  expect(card).toMatchObject({ title: "Change assistant Docs", confirm: "Save changes" });
  expect(card?.fields).toEqual([
    { label: "Name", value: "Docs Keeper", old: "Docs" },
    {
      label: "Schedule",
      value: "Checks in every 2 hours, skipped when nothing changed",
      old: "No schedule: works only when messaged",
    },
  ]);
  expect((await created("Docs")).name).toBe("Docs");
  const message = await answer(card!.id, true);
  expect(message).toContain(`Done: Docs Keeper, address assistant:${agent.id}.`);
  expect(await created("Docs Keeper")).toMatchObject({ instructions: "Keep docs.", model: "m1" });
  expect((await h.host.manage({ type: "read", id: agent.id })).schedule?.everyMinutes).toBe(120);
});

it("does not make a change the card no longer shows", async () => {
  await vi.waitFor(() => expect(relayChat().run?.status).toBe("idle"), wait);
  const agent = (await h.host.manage({ type: "create", name: "Docs", instructions: "x" })).agent!;
  await change({ action: "edit", assistant: agent.id, instructions: "y" });
  await h.host.manage({
    ...{ type: "edit", id: agent.id, revision: agent.revision },
    name: "Docs",
    instructions: "z",
  });
  const message = await answer(cards()[0]!.id, true);
  expect(message).toContain(
    "Not done: The assistant changed while the card waited. Ask again for a new card.",
  );
  expect((await created("Docs")).instructions).toBe("z");
});

it("pauses, resumes and deletes through cards; a busy one is stopped before it is deleted", async () => {
  await vi.waitFor(() => expect(relayChat().run?.status).toBe("idle"), wait);
  const agent = (
    await h.host.manage({ type: "create", name: "Docs", instructions: "x", campaign: h.campaign })
  ).agent!;
  await change({ action: "pause", assistant: agent.id });
  expect(cards()[0]).toMatchObject({
    title: "Pause assistant Docs",
    about: "Docs takes no messages and its schedules stop until you resume it.",
  });
  await answer(cards()[0]!.id, true);
  expect((await created("Docs")).paused).toBeDefined();
  expect(h.asked).toEqual([]);
  expect(await change({ action: "pause", assistant: agent.id })).toEqual({
    status: "not_done",
    reason: "Docs is already paused.",
  });
  await change({ action: "resume", assistant: agent.id });
  expect(cards()[0]?.about).toBe(
    "Docs takes messages again, and the schedules the pause stopped start again.",
  );
  await answer(cards()[0]!.id, true);
  expect((await created("Docs")).paused).toBeUndefined();

  h.agents.script = () => "hang";
  const chat = await h.open(agent.id);
  await h.host.action({ type: "send", id: chat, text: "Work" });
  const session = h.agents.sessions.at(-1)!;
  await vi.waitFor(() => expect(session.turnActive).toBe(true), wait);
  expect(await change({ action: "edit", assistant: agent.id, name: "Busy" })).toEqual({
    status: "not_done",
    reason: "Docs is working now. Change it once its turn ends and it is idle.",
  });
  await change({ action: "delete", assistant: agent.id });
  expect(cards()[0]).toMatchObject({
    title: "Delete assistant Docs",
    confirm: "Delete",
    danger: true,
    about:
      "Docs is deleted for good. Its chat history and its schedules are lost. It is working now: deleting stops its current turn first.",
  });
  expect(session.turnActive).toBe(true);
  h.agents.script = () => "end_turn";
  const message = await answer(cards()[0]!.id, true);
  expect(message).toContain(`Done: Docs is deleted for good. It was assistant:${agent.id}.`);
  expect(session.stops.length).toBeGreaterThan(0);
  expect(h.host.summaries().map(({ id }) => id)).not.toContain(agent.id);
});

it("reads the model a chat's session runs on from its model menu", () => {
  expect(runModel(undefined)).toBeUndefined();
  expect(
    runModel({
      settings: {
        controls: [
          { category: "thought_level", currentValue: "high" },
          { category: "model", currentValue: "m2" },
        ],
      },
    }),
  ).toBe("m2");
});

it("keeps waiting cards across a restart and refuses more than ten in one chat", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-assistant-cards-")));
  try {
    const ports: AssistantChangePorts = {
      root: async () => root,
      summaries: () => [],
      get: async () => {
        throw new Error("none");
      },
      busy: () => false,
      providerOf: async () => undefined,
      ownProvider: async () => undefined,
      primaryProvider: () => "claude",
      providers: () => ["claude"],
      checkIn: async () => undefined,
      campaigns: () => [],
      apply: async () => ({}),
      changed: () => undefined,
    };
    const first = new AssistantChanges(ports);
    for (let index = 0; index < 10; index++)
      expect(
        await first.change(
          { kind: "relay" },
          { action: "create", name: `A${index}`, instructions: "x" },
          {},
        ),
      ).toMatchObject({ status: "waiting" });
    expect(
      await first.change(
        { kind: "relay" },
        { action: "create", name: "A10", instructions: "x" },
        {},
      ),
    ).toEqual({
      status: "not_done",
      reason: "This chat already has 10 assistant cards waiting for the person.",
    });
    const second = new AssistantChanges(ports);
    expect(second.cards("relay")).toEqual([]);
    await second.load();
    expect(second.cards("relay").map(({ assistant }) => assistant)).toEqual(
      first.cards("relay").map(({ assistant }) => assistant),
    );
    expect(second.cards("campaign:x")).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("refuses on Confirm a provider that was disconnected while the card waited", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-assistant-cards-")));
  try {
    let connected = ["claude", "codex"];
    const agent: CustomAgent = {
      id: crypto.randomUUID(),
      revision: 1,
      archived: false,
      name: "Docs",
      instructions: "x",
    };
    const apply = vi.fn(async () => ({ agent }));
    const changes = new AssistantChanges({
      root: async () => root,
      summaries: () => [agent],
      get: async () => agent,
      busy: () => false,
      providerOf: async () => undefined,
      ownProvider: async () => undefined,
      primaryProvider: () => "claude",
      providers: () => connected,
      checkIn: async () => undefined,
      campaigns: () => [],
      apply,
      changed: () => undefined,
    });
    const relay = { kind: "relay" } as const;
    await changes.change(
      relay,
      { action: "create", name: "New", instructions: "x", provider: "codex" },
      {},
    );
    await changes.change(relay, { action: "edit", assistant: agent.id, provider: "codex" }, {});
    const [create, edit] = changes.cards("relay");
    connected = ["claude"];
    for (const card of [create!, edit!])
      expect((await changes.answer("relay", card.id, true)).text).toContain(
        "Not done: codex is no longer a connected provider. Ask again for a new card.",
      );
    expect(apply).not.toHaveBeenCalled();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("renames an open assistant that follows the primary without pinning it, and keeps an own provider and model", async () => {
  await vi.waitFor(() => expect(relayChat().run?.status).toBe("idle"), wait);
  const follows = (await h.host.manage({ type: "create", name: "Follows", instructions: "x" }))
    .agent!;
  await h.open(follows.id);
  await change({ action: "edit", assistant: follows.id, name: "Follower" });
  expect(cards()[0]?.fields.map(({ label }) => label)).toEqual(["Name"]);
  expect(await answer(cards()[0]!.id, true)).toContain("Done: Follower");
  expect(await savedProvider(join(code60Paths(h.env).customAgents, follows.id))).toBeUndefined();

  const own = (
    await h.host.manage({
      type: "create",
      name: "Own",
      instructions: "x",
      provider: "codex",
      model: "gpt-5",
    })
  ).agent!;
  await change({ action: "edit", assistant: own.id, name: "Owned" });
  expect(await answer(cards()[0]!.id, true)).toContain("Done: Owned");
  expect(await created("Owned")).toMatchObject({ model: "gpt-5" });
  expect(await savedProvider(join(code60Paths(h.env).customAgents, own.id))).toBe("codex");

  // An edit that names a provider still sets it.
  await change({ action: "edit", assistant: follows.id, provider: "codex" });
  expect(cards()[0]?.fields).toContainEqual({ label: "Provider", value: "codex", old: "claude" });
  await answer(cards()[0]!.id, true);
  expect(await savedProvider(join(code60Paths(h.env).customAgents, follows.id))).toBe("codex");
});

it("reads the provider an assistant saved as its own, not the one its open chat runs on", async () => {
  const follows = (await h.host.manage({ type: "create", name: "Follows", instructions: "x" }))
    .agent!;
  await h.open(follows.id);
  expect((await h.host.manage({ type: "read", id: follows.id })).provider).toBeUndefined();
  const pinned = (
    await h.host.manage({ type: "create", name: "Pinned", instructions: "x", provider: "claude" })
  ).agent!;
  await h.open(pinned.id);
  expect((await h.host.manage({ type: "read", id: pinned.id })).provider).toBe("claude");
});
