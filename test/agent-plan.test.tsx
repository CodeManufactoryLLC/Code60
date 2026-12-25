import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { AgentUpdate } from "../src/agents/index.js";
import { createOrchestrator } from "../src/core/orchestrator.js";
import { runEventSchema } from "../src/core/record-schemas.js";
import { planTracker } from "../src/renderer/chat-plan.js";
import { chatTail } from "../src/renderer/chat-timeline.js";
import { ChatTranscript } from "../src/renderer/chat-transcript.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses, MemoryStore } from "./fakes.js";

const plans: AgentUpdate[] = [
  {
    type: "plan",
    entries: [
      { content: "Read the issue", priority: "high", status: "in_progress" },
      { content: "Write tests", priority: "medium", status: "pending" },
    ],
  },
  {
    type: "plan",
    entries: [
      { content: "Read the issue", priority: "high", status: "completed" },
      { content: "Write tests", priority: "medium", status: "in_progress" },
    ],
    omitted: 1,
  },
];

it("records the agent's plan as run events that the chat shows as the current plan", async () => {
  const agents = new FakeAgents((_text, session) => {
    for (const plan of plans) session.update(plan);
    session.update({ type: "message", text: "Working on it." });
    return "end_turn";
  });
  const store = new MemoryStore();
  const orchestrator = await createOrchestrator(
    {
      agents,
      git: new FakeGit(),
      store,
      clock: new FakeClock(),
      processes: new FakeProcesses(),
      ownerPid: 500,
    },
    {
      mode: "headless",
      prompt: "Fix it",
      agents: [{ name: "claude", config: { command: ["claude", "acp"] } }],
      base: "c0ffee",
      repoDir: "/repo",
      worktreeRoot: "/worktrees",
      turnTimeoutMs: 30_000,
      maxParallel: 1,
      policy: { default: "allow" },
    },
  );
  orchestrator.start();
  await orchestrator.done;

  const events = store.events.filter((event) => event.type === "plan");
  expect(events).toHaveLength(2);
  // Saved events read back through the record schema, as the renderer receives them.
  const read = store.events.map((event) => runEventSchema.parse(JSON.parse(JSON.stringify(event))));
  const shown = planTracker()(read);
  expect(shown?.entries.map((entry) => entry.status)).toEqual(["completed", "in_progress"]);
  expect(shown?.omitted).toBe(1);

  const html = renderToStaticMarkup(
    <ChatTranscript
      scrollKey="run"
      active
      label="Chat"
      items={chatTail({ events: read, live: null, plan: shown })}
      openLink={async () => true}
    />,
  );
  expect(html).toContain("Plan, 1 of 3 done");
  expect(html).toContain('aria-expanded="false"');
  await orchestrator.shutdown();
});
