import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AssistantChangeCard } from "../src/bridge/index.js";
import { DECISION_ANSWER_RULE, MCP_ASSISTANT_TOOL_DEFINITIONS } from "../src/contracts/index.js";
import { type AssistantHost, assistantHost, wait } from "./support/assistant-host.js";

// Relay and a campaign's Work Owner ask for a side chat with code60_change_assistant; the person
// confirms it on a card. No other agent may ask, and nothing turns one into an assistant.

let h: AssistantHost;
beforeEach(async () => {
  h = await assistantHost();
  await vi.waitFor(() => expect(relayChat()?.run?.status).toBe("idle"), wait);
});
afterEach(() => h.close());

const relay = () => h.agents.sessions[0];
const relayChat = () => h.host.snapshots(true)[0];
const cards = (): AssistantChangeCard[] => relayChat()?.assistantCards ?? [];
type Result = { status: string; cardId?: string; reason?: string };
const asRelay = (args: Record<string, unknown>) =>
  h.tool(relay() as never, "code60_change_assistant", args) as unknown as Promise<Result>;
const asOwner = (args: Record<string, unknown>, campaign = h.campaign) =>
  h.host.workOwnerAssistantTool(campaign, "code60_change_assistant", args, {}) as Promise<Result>;
const sides = () => h.host.summaries().filter((agent) => agent.kind === "side");
/** The person answers the card in Relay's chat; their answer is Relay's next message. */
async function answer(cardId: string, confirmed: boolean): Promise<string> {
  const before = relay()?.prompts.length ?? 0;
  await h.host.action({
    type: "answer-assistant-change",
    id: relayChat()?.run?.id ?? "",
    cardId,
    confirmed,
  });
  await vi.waitFor(() => expect(relay()?.prompts.length).toBe(before + 1), wait);
  return relay()?.prompts.at(-1) ?? "";
}
const refused = (reason: string) => ({ status: "not_done", reason });

it("names the action in the tool, and says a side chat is no assistant", () => {
  const tool = MCP_ASSISTANT_TOOL_DEFINITIONS.find(
    ({ name }) => name === "code60_change_assistant",
  );
  expect(tool?.inputSchema.properties).toHaveProperty("action");
  expect(JSON.stringify(tool?.inputSchema)).toContain("create_side_chat");
  expect(tool?.description).toContain(
    "or ask for a side chat in a campaign, only when the person asks you to.",
  );
  expect(tool?.description).toContain(
    "create_side_chat makes a side chat, a chat in a campaign for the person's ad hoc work: give only campaign. A side chat is not an assistant, and nothing here lists or changes one.",
  );
});

it("asks the person on a card when Relay requests one, and creates it in the named campaign", async () => {
  const result = await asRelay({ action: "create_side_chat", campaign: h.campaign });
  expect(result).toMatchObject({ status: "waiting" });
  expect(sides()).toEqual([]);
  const [card] = cards();
  expect(card).toMatchObject({
    action: "create",
    title: "Create a side chat in Refunds",
    confirm: "Create",
    danger: false,
    warnings: [],
  });
  expect(card?.fields).toEqual([
    { label: "Where", value: "Campaign Refunds" },
    { label: "Provider", value: "claude" },
    { label: "Model", value: "The provider's default" },
  ]);
  const message = await answer(card?.id ?? "", true);
  const [side] = sides();
  expect(side).toMatchObject({ kind: "side", campaign: h.campaign, archived: false });
  expect(side?.agentHandle).toBeDefined();
  expect(side?.handle).toBeUndefined();
  expect(message).toContain(
    [
      "--- Answer on a card ---",
      DECISION_ANSWER_RULE,
      `Decision ${card?.id}: Create a side chat in Refunds`,
      "Answer: Approved.",
      `Code60 reports: Done: Side chat ${side?.name}, address side:${side?.id}.`,
    ].join("\n"),
  );
  expect(cards()).toEqual([]);
});

it("creates nothing when the person declines, and tells the agent that asked", async () => {
  await asRelay({ action: "create_side_chat", campaign: `campaign:${h.campaign}` });
  const [card] = cards();
  const message = await answer(card?.id ?? "", false);
  expect(message).toContain("Answer: Cancelled.");
  expect(message).toContain("Code60 reports: Nothing was changed.");
  expect(sides()).toEqual([]);
});

it("lets a Work Owner ask for one in its own campaign only", async () => {
  expect(await asOwner({ action: "create_side_chat" })).toMatchObject({ status: "waiting" });
  expect(await asOwner({ action: "create_side_chat", campaign: h.campaign })).toMatchObject({
    status: "waiting",
  });
  expect(await asOwner({ action: "create_side_chat", campaign: crypto.randomUUID() })).toEqual(
    refused("A Work Owner asks for side chats only in its own campaign."),
  );
  expect(await asRelay({ action: "create_side_chat" })).toEqual(
    refused("A side chat belongs to a campaign: name one in campaign."),
  );
  expect(await asRelay({ action: "create_side_chat", campaign: crypto.randomUUID() })).toEqual(
    refused("There is no open campaign with that id. code60_list_campaigns lists them."),
  );
});

it("refuses a request that carries a name, special instructions, a schedule or a model", async () => {
  const reason =
    "A side chat takes no name, instructions, provider, model or schedule: give only campaign.";
  for (const extra of [
    { name: "Releases" },
    { instructions: "Look after releases." },
    { schedule: { everyMinutes: 60 } },
    { removeSchedule: true },
    { provider: "codex" },
    { model: "gpt-5" },
    { assistant: crypto.randomUUID() },
  ])
    expect(await asRelay({ action: "create_side_chat", campaign: h.campaign, ...extra })).toEqual(
      refused(reason),
    );
  expect(cards()).toEqual([]);
});

it("refuses an agent that is not Relay or a Work Owner", async () => {
  const reason = "Only Relay and a campaign's Work Owner can ask for a side chat.";
  const { agent } = await h.host.manage({
    ...{ type: "create", name: "Tracker", instructions: "Track." },
    campaign: h.campaign,
  });
  const { agent: side } = await h.host.manage({ type: "create-side", campaign: h.campaign });
  for (const id of [agent?.id ?? "", side?.id ?? ""]) {
    await h.open(id);
    const session = h.agents.sessions.at(-1);
    expect(
      await h.tool(session as never, "code60_change_assistant", {
        action: "create_side_chat",
        campaign: h.campaign,
      }),
    ).toEqual(refused(reason));
  }
  expect(sides()).toHaveLength(1);
});

it("refuses every assistant change that names a side chat, and lists none as an assistant", async () => {
  const { agent: side } = await h.host.manage({ type: "create-side", campaign: h.campaign });
  const id = side?.id ?? "";
  const reason =
    "That is a side chat, not an assistant. Only the person renames, archives or deletes a side chat.";
  for (const args of [
    { action: "edit", assistant: id, instructions: "Look after releases." },
    { action: "edit", assistant: `side:${id}`, name: "Releases" },
    { action: "edit", assistant: id, schedule: { everyMinutes: 60 } },
    { action: "pause", assistant: id },
    { action: "resume", assistant: `assistant:${id}` },
    { action: "delete", assistant: id },
  ]) {
    expect(await asRelay(args)).toEqual(refused(reason));
    expect(await asOwner(args)).toEqual(refused(reason));
  }
  expect(cards()).toEqual([]);
  expect(sides()[0]).toEqual(side && { ...side, instructions: undefined });
  for (const list of [
    await h.tool(relay() as never, "code60_list_assistants"),
    await h.host.workOwnerAssistantTool(h.campaign, "code60_list_assistants", {}, {}),
  ])
    expect(list).toEqual({ assistants: [] });
});

it("gives a requested side chat the calling chat's provider and model, as a requested assistant", async () => {
  const defaults = { provider: "codex", model: "gpt-5" };
  const result = (await h.host.workOwnerAssistantTool(
    h.campaign,
    "code60_change_assistant",
    { action: "create_side_chat" },
    defaults,
  )) as Result;
  const card = h.host.changes.cards(`campaign:${h.campaign}`)[0];
  expect(card?.fields).toEqual([
    { label: "Where", value: "Campaign Refunds" },
    { label: "Provider", value: "codex" },
    { label: "Model", value: "gpt-5" },
  ]);
  await h.host.changes.answer(`campaign:${h.campaign}`, result.cardId ?? "", true);
  expect(sides()[0]).toMatchObject({ model: "gpt-5" });
  expect(await h.host.providerOf(sides()[0]?.id ?? "")).toBe("codex");
});

it("does not count side chats when it warns of many assistants, nor block on their names", async () => {
  for (let i = 0; i < 6; i++) await h.host.manage({ type: "create-side", campaign: h.campaign });
  // A side chat's title may match an assistant's name: it is not a name in that sense.
  const [first] = sides();
  await h.host.manage({
    ...{ type: "rename", id: first?.id ?? "", revision: first?.revision ?? 0 },
    name: "Docs Keeper",
  });
  await asRelay({
    ...{ action: "create", name: "Docs Keeper", instructions: "Keep the docs." },
    campaign: h.campaign,
  });
  expect(cards()[0]).toMatchObject({ title: "Create assistant Docs Keeper", warnings: [] });
});

it("says the catalog is full before it shows a card", async () => {
  for (let i = 0; i < 64; i++) await h.host.manage({ type: "create-side", campaign: h.campaign });
  expect(await asRelay({ action: "create_side_chat", campaign: h.campaign })).toEqual(
    refused(
      "Code60 holds 64 assistants and side chats, archived ones included. The person can delete one in Settings, Archive.",
    ),
  );
});
