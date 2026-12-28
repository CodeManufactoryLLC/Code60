import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CustomAgentStore } from "../src/application/custom-agent-store.js";
import { parseAutomationUiRequest, parseCustomAgentRequest } from "../src/bridge/index.js";
import { type AssistantHost, assistantHost, wait } from "./support/assistant-host.js";

// A campaign's side chats as the person makes, renames, archives and deletes them: no name,
// no special instructions, no schedule, and never turned into an assistant.

let h: AssistantHost;
beforeEach(async () => {
  h = await assistantHost();
});
afterEach(() => h.close());

async function side() {
  const { agent, problem } = await h.host.manage({ type: "create-side", campaign: h.campaign });
  expect(problem).toBeUndefined();
  if (!agent) throw new Error("Missing the side chat");
  return agent;
}
const summary = (id: string) => h.host.summaries().find((agent) => agent.id === id);
const archive = (archived: boolean) =>
  h.plugins.invoke("campaigns", "archive", { ...h.identity, id: h.campaign, archived });

it("creates one at once: an agent handle, no assistant handle, no question asked", async () => {
  const first = await side();
  expect(h.asked).toEqual([]);
  expect(first).toMatchObject({ kind: "side", campaign: h.campaign, archived: false });
  expect(first.agentHandle?.animal).toBeDefined();
  expect(first.handle).toBeUndefined();
  // Until it has a title, its handle's name stands in for one.
  expect(first.name).toBe(first.agentHandle?.name);
  expect(first.instructions).toBe("");
  // No other side chat holds its handle.
  const second = await side();
  expect(second.agentHandle).not.toEqual(first.agentHandle);
  // Its conversation opens, ready for the person's first message.
  const chat = await h.open(first.id);
  expect(chat).not.toBe("");
  expect(h.chatOf(first.id)?.title).toBe(first.name);
});

it("takes its handle from Code60's handle source, which sees every loaded chat and subagent", async () => {
  const handle = { name: "calm-crane", animal: "crane", color: "blue" } as const;
  const assignHandle = vi.fn(() => handle);
  const own = await assistantHost({ assignHandle });
  try {
    const { agent } = await own.host.manage({ type: "create-side", campaign: own.campaign });
    expect(assignHandle).toHaveBeenCalledTimes(1);
    expect(agent?.agentHandle).toEqual(handle);
  } finally {
    await own.close();
  }
});

it("is refused, and nothing saved, where no handle source is wired", async () => {
  // The catalog alone cannot see the handles of loaded chats and subagents.
  const bare = await assistantHost({ assignHandle: null });
  try {
    await expect(
      bare.host.manage({ type: "create-side", campaign: bare.campaign }),
    ).rejects.toThrow("A side chat cannot be made here");
    expect(bare.host.summaries().filter((agent) => agent.kind === "side")).toEqual([]);
  } finally {
    await bare.close();
  }
});

it("is told apart from the campaign's assistants", async () => {
  const { agent } = await h.host.manage({
    ...{ type: "create", name: "Bug Tracker", instructions: "Watch the bug reports." },
    campaign: h.campaign,
  });
  const chat = await side();
  expect(h.plugins.campaigns.assistants(h.campaign)).toEqual([
    { name: "Bug Tracker", address: `assistant:${agent?.id}` },
  ]);
  expect(h.plugins.campaigns.sideChats(h.campaign)).toEqual([
    { title: chat.name, address: `side:${chat.id}` },
  ]);
});

it("takes no name, instructions or schedule when it is made", () => {
  const campaign = h.campaign;
  for (const extra of [
    { name: "Releases" },
    { instructions: "Look after releases." },
    { goal: { statement: "Releases go out", everyMinutes: 60, onlyIfChanged: true } },
    { schedule: { everyMinutes: 60 } },
  ])
    expect(() => parseCustomAgentRequest({ type: "create-side", campaign, ...extra })).toThrow();
  expect(() => parseCustomAgentRequest({ type: "create-side" })).toThrow();
});

it("is not made in an archived campaign, and says why", async () => {
  await archive(true);
  await expect(h.host.manage({ type: "create-side", campaign: h.campaign })).rejects.toThrow(
    "This campaign is archived or not available.",
  );
  expect(h.host.summaries()).toEqual([]);
});

it("keeps the title the person gives it, and renames no assistant this way", async () => {
  const chat = await side();
  const renamed = await h.host.manage({
    ...{ type: "rename", id: chat.id, revision: chat.revision },
    name: "Flaky checkout test",
  });
  expect(renamed.agent).toMatchObject({ name: "Flaky checkout test", titleSource: "person" });
  await h.open(chat.id);
  expect(h.chatOf(chat.id)?.title).toBe("Flaky checkout test");
  const { agent } = await h.host.manage({
    ...{ type: "create", name: "Bug Tracker", instructions: "Watch the bug reports." },
    campaign: h.campaign,
  });
  await expect(
    h.host.manage({
      ...{ type: "rename", id: agent?.id ?? "", revision: agent?.revision ?? 0 },
      name: "Bugs",
    }),
  ).rejects.toThrow("Only a side chat is renamed this way.");
});

it("refuses special instructions, a schedule, a pause and a resume, with the reason", async () => {
  const chat = await side();
  const identity = { id: chat.id, revision: chat.revision };
  await expect(
    h.host.manage({
      ...{ type: "edit", ...identity, name: "Releases" },
      instructions: "Look after releases.",
    }),
  ).rejects.toThrow("A side chat has no special instructions or schedule.");
  await expect(
    h.host.manage({
      ...{ type: "edit", ...identity, name: chat.name, instructions: "x" },
      schedule: { statement: "Check", everyMinutes: 60, onlyIfChanged: true },
    }),
  ).rejects.toThrow("A side chat has no special instructions or schedule.");
  for (const type of ["pause", "resume"] as const)
    await expect(h.host.manage({ type, ...identity })).rejects.toThrow(
      "A side chat cannot be paused.",
    );
  // Nothing was asked and nothing changed.
  expect(h.asked).toEqual([]);
  expect(summary(chat.id)).toMatchObject({ kind: "side", revision: chat.revision });
  expect(summary(chat.id)?.paused).toBeUndefined();
  expect(await h.hub.list()).toEqual([]);
});

it("gives the Schedules page no way to make a schedule for one", async () => {
  const chat = await side();
  // The page ends, pauses and runs schedules; only an assistant's own form makes one.
  expect(() =>
    parseAutomationUiRequest({
      action: "scheduleCreate",
      owner: { kind: "assistant", id: chat.id },
      setBy: "person",
      draft: { name: "Check-in", brief: "Check", when: { type: "interval", everyMinutes: 60 } },
    }),
  ).toThrow();
});

it("archives and restores one in the person's words for a side chat", async () => {
  const chat = await side();
  h.page.answer = false;
  await h.host.manage({ type: "archive", id: chat.id, revision: chat.revision });
  expect(h.asked.at(-1)).toMatchObject({ presentation: "archive-side-chat" });
  expect(h.asked.at(-1)?.detail).not.toMatch(/assistant|schedule/i);
  expect(summary(chat.id)?.archived).toBe(false);

  h.page.answer = true;
  await h.host.manage({ type: "archive", id: chat.id, revision: chat.revision });
  expect(summary(chat.id)).toMatchObject({ archived: true, kind: "side" });
  expect(h.plugins.campaigns.sideChats(h.campaign)).toEqual([]);
  expect(await h.host.mailTarget(`assistant:${chat.id}`)).toBe("gone");

  await h.host.manage({ type: "restore", id: chat.id, revision: summary(chat.id)?.revision ?? 0 });
  expect(summary(chat.id)).toMatchObject({ archived: false, kind: "side" });
  expect(h.plugins.campaigns.sideChats(h.campaign)).toHaveLength(1);
});

it("deletes a busy one for good: its turn stops first, then its history goes", async () => {
  const chat = await side();
  h.agents.script = () => "hang";
  const id = await h.open(chat.id);
  await h.host.action({ type: "send", id, text: "Look into the flaky test" });
  await vi.waitFor(() => expect(h.agents.sessions[1]?.turnActive).toBe(true), wait);
  h.page.answer = false;
  await h.host.manage({ type: "delete", id: chat.id, revision: chat.revision });
  expect(h.asked.at(-1)).toMatchObject({ presentation: "delete-side-chat" });
  expect(h.asked.at(-1)?.detail).toContain("It is working now");
  expect(h.asked.at(-1)?.detail).not.toMatch(/schedule/i);
  expect(h.agents.sessions[1]?.turnActive).toBe(true);

  // What happens, in order: its turn is stopped before its history and its worktrees go.
  const order: string[] = [];
  const session = h.agents.sessions[1];
  if (!session) throw new Error("Missing the side chat's session");
  const stop = session.stop.bind(session);
  vi.spyOn(session, "stop").mockImplementation(async (grace) => {
    order.push("stop");
    await stop(grace);
  });
  const remove = CustomAgentStore.prototype.remove;
  vi.spyOn(CustomAgentStore.prototype, "remove").mockImplementation(async function (
    this: CustomAgentStore,
    ...args
  ) {
    order.push("remove history");
    return remove.apply(this, args);
  });
  h.host.attachWorkerCleanup(async () => {
    order.push("remove worktrees");
    return [];
  });
  h.page.answer = true;
  const result = await h.host.manage({ type: "delete", id: chat.id, revision: chat.revision });
  expect(result).toEqual({ deleted: true });
  expect(order).toEqual(["stop", "remove history", "remove worktrees"]);
  expect(h.agents.sessions[1]?.stops.length).toBeGreaterThan(0);
  expect(summary(chat.id)).toBeUndefined();
  expect(await h.host.mailTarget(`assistant:${chat.id}`)).toBe("gone");
});
