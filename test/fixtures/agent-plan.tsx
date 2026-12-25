import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "../../src/renderer/style.css";
import "../../src/renderer/carbon/application.scss";
import "../../src/renderer/carbon/chat.scss";
import type { RunEvent } from "../../src/core/index.js";
import { accentProperties, defaultAccentColor } from "../../src/renderer/appearance.js";
import { planTracker } from "../../src/renderer/chat-plan.js";
import { liveStatus } from "../../src/renderer/chat-presentation.js";
import { chatHistory, chatTail } from "../../src/renderer/chat-timeline.js";
import { ChatTranscript } from "../../src/renderer/chat-transcript.js";
import { transcriptBuilder } from "../../src/renderer/transcript.js";

// A chat whose agent streams its plan, rendered by the real transcript with the real styles.
const runId = "agent-plan";
const at = (second: number) => new Date(Date.UTC(2026, 11, 24, 9, 0, second)).toISOString();
type Entry = Extract<RunEvent, { type: "plan" }>["entries"][number];

const opening = [
  { runId, at: at(0), type: "prompt", turn: 1, text: "Show the agent's plan in the chat." },
  { runId, at: at(1), type: "status", status: "running", turn: 1 },
  {
    runId,
    at: at(2),
    type: "toolCall",
    toolCallId: "t1",
    title: "Read src/agents/acp-client.ts",
    kind: "read",
    status: "completed",
  },
  { runId, at: at(3), type: "message", text: "I'll map the update first, then show it." },
] as RunEvent[];

interface Controls {
  plan(entries: Entry[]): void;
  end(): void;
  scheme(value: "light" | "dark"): void;
}
declare global {
  interface Window {
    agentPlan: Controls;
  }
}

function Fixture() {
  const [scheme, setScheme] = useState<"light" | "dark">("light");
  const [events, setEvents] = useState<RunEvent[]>(opening);
  const [running, setRunning] = useState(true);
  const [build] = useState(transcriptBuilder);
  const [track] = useState(planTracker);
  const blocks = useMemo(() => build(events), [build, events]);
  const status = running ? "running" : "idle";
  const history = useMemo(() => chatHistory({ events, blocks, status }), [events, blocks, status]);
  const live = running ? liveStatus({ run: { status, turns: 1, stopping: false } }) : null;
  window.agentPlan = {
    scheme: setScheme,
    plan: (entries) =>
      setEvents((current) => [...current, { runId, at: at(4), type: "plan", entries }]),
    end: () => {
      setEvents((current) => [
        ...current,
        { runId, at: at(9), type: "turnEnd", turn: 1, stopReason: "end_turn" },
        { runId, at: at(9), type: "status", status: "idle", turn: 1 },
      ]);
      setRunning(false);
    },
  };
  return (
    <div
      className="carbon-app"
      data-color-scheme={scheme}
      style={accentProperties(defaultAccentColor)}
    >
      <div
        className="chat-surface"
        style={{ blockSize: "100vh", background: "var(--cds-background)" }}
      >
        <ChatTranscript
          scrollKey="agent-plan"
          active
          label="Plan chat"
          items={[...history.items, ...chatTail({ events, live, plan: track(events) })]}
          openLink={async () => true}
        />
      </div>
    </div>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Fixture />);
