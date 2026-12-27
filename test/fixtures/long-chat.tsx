import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "../../src/renderer/style.css";
import "../../src/renderer/carbon/application.scss";
import "../../src/renderer/carbon/chat.scss";
import type { RunEvent } from "../../src/core/index.js";
import { resolveChatAgentIcon } from "../../src/renderer/chat-agent-icon.js";
import { chatHistory } from "../../src/renderer/chat-timeline.js";
import { ChatTranscript } from "../../src/renderer/chat-transcript.js";
import { transcriptBuilder } from "../../src/renderer/transcript.js";

// A long synthetic conversation, rendered by the real transcript with the real styles.
const TURNS = 400;
// The oldest turns are held back until the reader reaches the top, as saved history loads.
const HELD = 40;
const runId = "long-chat";
const at = (turn: number) => new Date(Date.UTC(2026, 11, 24, 0, 0, turn)).toISOString();

function turnEvents(turn: number): RunEvent[] {
  const lines = 1 + (turn % 5);
  const reply = Array.from(
    { length: lines },
    (_, line) => `Paragraph ${line + 1} of reply ${turn}: **bold** text and \`code\`.`,
  ).join("\n\n");
  return [
    { runId, at: at(turn), type: "prompt", turn, text: `Question ${turn}` },
    { runId, at: at(turn), type: "status", status: "running", turn },
    {
      runId,
      at: at(turn),
      type: "toolCall",
      toolCallId: `t${turn}`,
      title: `Read file ${turn}`,
      kind: "read",
      status: "completed",
    },
    { runId, at: at(turn), type: "message", text: reply },
    { runId, at: at(turn), type: "turnEnd", turn, stopReason: "end_turn" },
    { runId, at: at(turn), type: "status", status: "idle", turn },
  ] as RunEvent[];
}

const all = Array.from({ length: TURNS }, (_, turn) => turnEvents(turn + 1)).flat();
const live: RunEvent[] = [
  { runId, at: at(TURNS + 1), type: "prompt", turn: TURNS + 1, text: "Stream a reply" },
  { runId, at: at(TURNS + 1), type: "status", status: "running", turn: TURNS + 1 },
] as RunEvent[];

interface Controls {
  stream(text: string): void;
  jump(eventIndex: number): void;
  promptIndex(turn: number): number;
  loadedEarlier(): boolean;
  /** Every reply text the transcript was handed, joined, to compare with what is shown. */
  streamed(): string;
}
declare global {
  interface Window {
    longChat: Controls;
  }
}

function Fixture() {
  const [events, setEvents] = useState<RunEvent[]>(() => [...all.slice(HELD * 6), ...live]);
  const [earlier, setEarlier] = useState(false);
  const [target, setTarget] = useState<{ eventIndex: number; serial: number }>();
  const [build] = useState(transcriptBuilder);
  const blocks = useMemo(() => build(events), [build, events]);
  const { items } = useMemo(
    () => chatHistory({ events, blocks, status: "running" }),
    [events, blocks],
  );
  window.longChat = {
    stream: (text) =>
      setEvents((current) => [...current, { runId, at: at(TURNS + 1), type: "message", text }]),
    jump: (eventIndex) =>
      setTarget((current) => ({ eventIndex, serial: (current?.serial ?? 0) + 1 })),
    promptIndex: (turn) =>
      events.findIndex((event) => event.type === "prompt" && event.turn === turn),
    loadedEarlier: () => earlier,
    streamed: () =>
      events
        .slice(events.findIndex((event) => event.type === "prompt" && event.turn === TURNS + 1))
        .flatMap((event) => (event.type === "message" ? [event.text] : []))
        .join(""),
  };
  return (
    <div className="chat-surface" style={{ blockSize: "100vh" }}>
      <ChatTranscript
        scrollKey="long-chat"
        active
        label="Long chat"
        items={items}
        agentIcon={resolveChatAgentIcon(undefined)}
        openLink={async () => true}
        target={target}
        onReachTop={() => {
          if (earlier) return;
          setEarlier(true);
          setEvents((current) => [...all.slice(0, HELD * 6), ...current]);
        }}
      />
    </div>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Fixture />);
