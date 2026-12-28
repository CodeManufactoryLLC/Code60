import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FakeSession } from "./fakes.js";
import { type AssistantHost, assistantHost, wait } from "./support/assistant-host.js";

// A side chat is titled as a project chat is: by the title its agent reports, or else by one
// fallback title run, and a title the person set is never replaced.

const titleRun = (text: string) => text.startsWith("Write a descriptive chat title");
const agentTitle = (title: string) => ({
  type: "sessionState" as const,
  state: {
    model: null,
    usage: null,
    modes: null,
    info: { title, updatedAt: null, reportedAt: "2026-12-15T00:00:00.000Z" },
  },
});

let h: AssistantHost;
let id: string;
let chat: string;
beforeEach(async () => {
  h = await assistantHost();
  const { agent } = await h.host.manage({ type: "create-side", campaign: h.campaign });
  id = agent?.id ?? "";
});
afterEach(() => h.close());

const summary = () => h.host.summaries().find((agent) => agent.id === id);
const titleRuns = () => h.agents.sessions.filter((session) => session.prompts.some(titleRun));
/** Opens the side chat with `script` answering its turns: a session keeps the script it began with. */
async function open(script: AssistantHost["agents"]["script"]) {
  h.agents.script = script;
  chat = await h.open(id);
}
async function say(text: string) {
  await h.host.action({ type: "send", id: chat, text });
  await vi.waitFor(() => expect(h.chatOf(id)?.run?.status).toBe("idle"), wait);
}
/** Answers a title run with `title`, and any other turn with a short reply. */
const replies = (title: string) => (text: string, session: FakeSession) => {
  session.update({ type: "message", text: titleRun(text) ? title : "Looked at it." });
  return "end_turn" as const;
};

it("makes one fallback title after the first exchange, and no second one", async () => {
  await open(replies("Flaky checkout test"));
  const handle = summary()?.name;
  expect(h.chatOf(id)?.title).toBe(handle);
  await say("Why does the checkout test flake?");
  await vi.waitFor(() => expect(summary()?.name).toBe("Flaky checkout test"), wait);
  expect(summary()).toMatchObject({ titleSource: "fallback", revision: 1 });
  // Its open conversation shows the title at once, and the Work Owner is told it.
  expect(h.chatOf(id)?.title).toBe("Flaky checkout test");
  expect(h.plugins.campaigns.sideChats(h.campaign)).toEqual([
    { title: "Flaky checkout test", address: `side:${id}` },
  ]);
  await say("And the next step?");
  expect(titleRuns()).toHaveLength(1);
});

it("takes the title its agent reports, and then runs no fallback", async () => {
  await open((text, session) => {
    if (!titleRun(text)) session.update(agentTitle("Checkout retries"));
    return replies("Never used")(text, session);
  });
  await say("Why does the checkout test flake?");
  await vi.waitFor(() => expect(summary()?.name).toBe("Checkout retries"), wait);
  expect(summary()?.titleSource).toBe("agent");
  expect(titleRuns()).toHaveLength(0);
});

it("keeps the person's title: no agent title or fallback replaces it", async () => {
  await open((text, session) => {
    if (!titleRun(text)) session.update(agentTitle("Checkout retries"));
    return replies("Never used")(text, session);
  });
  await h.host.manage({
    ...{ type: "rename", id, revision: summary()?.revision ?? 0 },
    name: "My flaky test",
  });
  // The open conversation shows the new title without being opened again.
  expect(h.chatOf(id)?.title).toBe("My flaky test");
  await say("Why does the checkout test flake?");
  await say("And the next step?");
  expect(summary()).toMatchObject({ name: "My flaky test", titleSource: "person" });
  expect(h.chatOf(id)?.title).toBe("My flaky test");
  expect(titleRuns()).toHaveLength(0);
});

it("stops a title run that is under way when the person names the chat", async () => {
  await open((text, session) => {
    if (titleRun(text)) return "hang";
    session.update({ type: "message", text: "Looked at it." });
    return "end_turn";
  });
  await say("Why does the checkout test flake?");
  await vi.waitFor(() => expect(titleRuns()).toHaveLength(1), wait);
  await h.host.manage({
    ...{ type: "rename", id, revision: summary()?.revision ?? 0 },
    name: "Human title",
  });
  await vi.waitFor(() => expect(titleRuns()[0]?.stops.length).toBeGreaterThan(0), wait);
  expect(summary()?.name).toBe("Human title");
});
