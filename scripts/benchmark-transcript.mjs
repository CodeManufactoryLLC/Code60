// Times the chat transcript per streamed event at several conversation lengths (issue #779).
// Run with `npm run test:transcript:performance`; it reads the TypeScript source through tsx.
// "transcript" is the blocks alone; "page" adds what the chat page derives from the same events
// on each streamed event (timeline rows, the user's last turn, the limit stop, the latest activity).
import { performance } from "node:perf_hooks";
import { latestActivityEvent, limitStop } from "../src/renderer/chat-presentation.ts";
import { chatHistory, lastUserTurn } from "../src/renderer/chat-timeline.ts";
import * as transcriptModule from "../src/renderer/transcript.ts";

const SIZES = (process.env.SIZES ?? "100,1000,5000,20000").split(",").map(Number);
// Appends timed after each size is reached; the median is reported, so one slow GC does not count.
const APPENDS = 200;
// The chat page renders this many blocks until the reader asks for earlier ones.
const VISIBLE = 300;

/** A turn-shaped event stream: prompt, thoughts, tool calls, streamed reply chunks, end. */
function conversation(length) {
  const events = [];
  const at = "2026-12-24T00:00:00.000Z";
  const runId = "bench";
  let turn = 0;
  while (events.length < length) {
    turn++;
    events.push({ runId, at, type: "prompt", turn, text: `Question ${turn}` });
    events.push({ runId, at, type: "status", status: "running", turn });
    for (let chunk = 0; chunk < 4; chunk++)
      events.push({ runId, at, type: "thought", text: `thinking ${chunk} ` });
    const id = `tool-${turn}`;
    events.push({
      runId,
      at,
      type: "toolCall",
      toolCallId: id,
      title: "Read",
      kind: "read",
      status: "in_progress",
    });
    events.push({ runId, at, type: "stderr", text: "warning: something\n" });
    events.push({
      runId,
      at,
      type: "toolCall",
      toolCallId: id,
      title: "Read",
      kind: "read",
      status: "completed",
    });
    for (let chunk = 0; chunk < 12; chunk++)
      events.push({ runId, at, type: "message", text: `word ${chunk} of the **reply** ` });
    events.push({ runId, at, type: "turnEnd", turn, stopReason: "end_turn" });
    events.push({ runId, at, type: "status", status: "idle", turn });
  }
  return events.slice(0, length);
}

const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** What the chat page derives from its events on every render, given the blocks. */
function page(events, blocks) {
  chatHistory({ events, blocks, status: "running", visible: VISIBLE });
  lastUserTurn(events);
  limitStop(events);
  latestActivityEvent(events);
}

/** Median milliseconds per appended event, with `blocksFor` building the blocks each time. */
function time(all, size, blocksFor, withPage) {
  const times = [];
  for (let step = 0; step < APPENDS; step++) {
    // A new array per event, as each snapshot merge hands the page one.
    const events = all.slice(0, size + step + 1);
    const start = performance.now();
    const blocks = blocksFor(events);
    if (withPage) page(events, blocks);
    times.push(performance.now() - start);
  }
  return median(times);
}

function measure(size) {
  const all = conversation(size + APPENDS);
  const kept = () => {
    if (typeof transcriptModule.transcriptBuilder !== "function") return undefined;
    const build = transcriptModule.transcriptBuilder();
    build(all.slice(0, size));
    return build;
  };
  const results = {
    transcriptFull: time(all, size, transcriptModule.transcript, false),
    pageFull: time(all, size, transcriptModule.transcript, true),
  };
  const forTranscript = kept();
  const forPage = kept();
  if (forTranscript && forPage) {
    results.transcriptKept = time(all, size, forTranscript, false);
    results.pageKept = time(all, size, forPage, true);
  }
  return results;
}

const format = (value) => (value === undefined ? "n/a" : value.toFixed(4));
// Warm the JIT so the first size is not charged for compilation.
measure(1_000);
console.log(
  "events\ttranscript rebuilt\ttranscript kept\tpage rebuilt\tpage kept\t(ms per streamed event)",
);
for (const size of SIZES) {
  const r = measure(size);
  console.log(
    [size, ...[r.transcriptFull, r.transcriptKept, r.pageFull, r.pageKept].map(format)].join("\t"),
  );
}
