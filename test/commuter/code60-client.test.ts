import { fauxAssistantMessage } from "@earendil-works/pi-ai/compat";
import { afterEach, describe, expect, it } from "vitest";
import { type AcpSession, openSession } from "../../src/agents/acp-client.js";
import type { AgentUpdate } from "../../src/agents/types.js";
import { createHarness, type Harness, tick } from "./harness.js";

let h: Harness | undefined;
let session: AcpSession | undefined;
afterEach(async () => {
  session?.close();
  session = undefined;
  await h?.cleanup();
  h = undefined;
});

/** Opens a session on the Code60 Agent through Code60's own ACP client, recording its updates. */
async function connect(harness: Harness) {
  const opened = await openSession(harness.agentApp, { cwd: harness.dir, agentName: "code60" });
  const updates: AgentUpdate[] = [];
  opened.onUpdate((update) => updates.push(update));
  const messages = () =>
    updates
      .filter((update) => update.type === "message")
      .map((update) => update.text)
      .join("");
  return { opened, updates, messages };
}

describe("the Code60 Agent through Code60's ACP client", () => {
  it("sends notices as notices, never as reply text", async () => {
    h = await createHarness({ contextWindow: 2000 });
    const client = await connect(h);
    session = client.opened;
    await session.prompt("/budget warn 1");
    h.faux.setResponses([fauxAssistantMessage("x ".repeat(200))]);
    await session.prompt("fill ".repeat(100));
    await tick();

    const notices = client.updates.filter((update) => update.type === "notice");
    expect(notices).toContainEqual(
      expect.objectContaining({
        type: "notice",
        severity: "warning",
        title: "Budget",
        description: expect.stringMatching(/Context is \d+% full/),
      }),
    );
    expect(client.messages()).not.toMatch(/Context is \d+% full/);
    expect(client.messages()).not.toContain("> Budget");
  });

  it("reports a compaction as typed updates", async () => {
    h = await createHarness({
      settings: { compaction: { enabled: true, reserveTokens: 1000, keepRecentTokens: 1 } },
    });
    const client = await connect(h);
    session = client.opened;
    h.faux.setResponses([
      fauxAssistantMessage("answer one ".repeat(40)),
      fauxAssistantMessage("answer two ".repeat(40)),
    ]);
    await session.prompt("question one ".repeat(40));
    await session.prompt("question two ".repeat(40));
    h.faux.setResponses([
      fauxAssistantMessage("SUMMARY: two questions"),
      fauxAssistantMessage("SUMMARY: two questions"),
    ]);
    await session.prompt("/compact");
    await tick();

    const compactions = client.updates.filter((update) => update.type === "compaction");
    expect(compactions.map((update) => update.status)).toEqual(["in_progress", "completed"]);
    expect(compactions[1]).toMatchObject({ summary: expect.stringContaining("SUMMARY") });
    expect(new Set(compactions.map((update) => update.compactionId)).size).toBe(1);
  });
});
