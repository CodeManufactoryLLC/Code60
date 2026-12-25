// Times the chat transcript per streamed event at several conversation lengths (issue #779).
// Run with `npm run test:transcript:performance`; it reads the TypeScript source through tsx.
import { performance } from "node:perf_hooks";
import * as transcriptModule from "../src/renderer/transcript.ts";

const SIZES = [100, 1_000, 5_000];
// Appends timed after each size is reached; the median is reported, so one slow GC does not count.
const APPENDS = 200;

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

/** Milliseconds per appended event for each way of keeping the transcript. */
function measure(size) {
  const all = conversation(size + APPENDS);
  const results = {};
  // Before: every new event array is rebuilt from the first event.
  {
    const times = [];
    for (let step = 0; step < APPENDS; step++) {
      const events = all.slice(0, size + step + 1);
      const start = performance.now();
      transcriptModule.transcript(events);
      times.push(performance.now() - start);
    }
    results.full = median(times);
  }
  // After: one kept transcript is handed each new array and appends what is new.
  if (typeof transcriptModule.transcriptBuilder === "function") {
    const build = transcriptModule.transcriptBuilder();
    build(all.slice(0, size));
    const times = [];
    for (let step = 0; step < APPENDS; step++) {
      const events = all.slice(0, size + step + 1);
      const start = performance.now();
      build(events);
      times.push(performance.now() - start);
    }
    results.incremental = median(times);
  }
  return results;
}

// Warm the JIT so the first size is not charged for compilation.
measure(1_000);
console.log("events\tfull rebuild (ms/event)\tincremental (ms/event)");
for (const size of SIZES) {
  const { full, incremental } = measure(size);
  console.log(
    `${size}\t${full.toFixed(4)}\t${incremental === undefined ? "n/a" : incremental.toFixed(4)}`,
  );
}
