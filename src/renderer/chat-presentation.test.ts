import { describe, expect, it, vi } from "vitest";
import type { DesktopRun } from "../bridge/index.js";
import type { RunEvent, RunStatus, RunView } from "../core/index.js";
import {
  chatFailureReason,
  continueAfterLimitText,
  delegatedActivity,
  durationText,
  isLiveMessage,
  limitNoticeText,
  limitStop,
  messageAgeText,
  newestMessage,
  newestProjectMessage,
  sessionChoice,
  sessionStatus,
  timingText,
  turnTimings,
} from "./chat-presentation.js";
import { copyMessage } from "./message-controls.js";
import { transcript } from "./transcript.js";

const at = (seconds: number) => new Date(seconds * 1000).toISOString();

it("captures the control kind from the displayed settings even for identical choice values", () => {
  const change = { source: "config", configId: "fast", value: "false" } as const;
  const control = {
    id: "fast",
    name: "Fast",
    currentValue: "true",
    options: [{ name: "Off", value: "false" }],
  };
  const state = {
    model: null,
    usage: null,
    modes: null,
    info: null,
    settings: { confirmed: true, reportedAt: at(0), controls: [control] },
  };
  expect(sessionChoice(state, change)).toEqual({ ...change, kind: "select" });
  expect(
    sessionChoice(
      { ...state, settings: { ...state.settings, controls: [{ ...control, kind: "boolean" }] } },
      change,
    ),
  ).toEqual({ ...change, kind: "boolean" });
});

it("omits only the known exited-owner diagnostic from interrupted chat presentation", () => {
  const reason = "the owning process (PID 12345) is gone";
  expect(chatFailureReason("interrupted", reason)).toBeUndefined();
  for (const status of ["running", "failed", "timed_out"] as const)
    expect(chatFailureReason(status, reason)).toBe(reason);
  for (const reason of [
    "Provider connection failed",
    "Permission denied while checking PID 12345",
    "the owning process (PID 12345) is gone; history could not be read",
    undefined,
  ])
    expect(chatFailureReason("interrupted", reason)).toBe(reason);
});

it("does not replay background replies delivered by a resumed detail read", () => {
  expect(isLiveMessage(at(1), 2000)).toBe(false);
  expect(isLiveMessage(at(2), 2000)).toBe(true);
  expect(isLiveMessage(at(3), 2000)).toBe(true);
  expect(isLiveMessage(undefined, 2000)).toBe(false);
  expect(isLiveMessage("invalid", 2000)).toBe(false);
});

const event = (seconds: number, body: object) =>
  ({ runId: "a", at: at(seconds), ...body }) as RunEvent;
const prompt = (seconds: number, turn = 1) =>
  event(seconds, { type: "prompt", turn, text: " prompt\n" });
const view = (status: RunStatus, patch: Partial<RunView> = {}) =>
  ({ status, turns: 1, stopping: false, pending: [], ...patch }) as RunView;
const worker = (id: string, status: RunStatus, patch: Partial<RunView> = {}) =>
  ({ record: { id, status }, view: view(status, patch) }) as DesktopRun;

describe("authoritative activity", () => {
  it("isolates ownership and excludes idle, ended, and process-only sessions", () => {
    const runs = [
      worker("a", "running"),
      worker("b", "waiting"),
      worker("c", "idle"),
      worker("d", "failed"),
    ];
    expect(delegatedActivity(["a"], runs)).toBe("1 subagent: working");
    expect(delegatedActivity(["a", "b"], runs)).toBe("2 subagents: waiting for approval");
    expect(delegatedActivity(["c", "d", "unknown"], runs)).toBe("");
    expect(delegatedActivity([], runs)).toBe("");
    expect(
      delegatedActivity(["a"], [{ record: { id: "a" }, agentAlive: true } as DesktopRun]),
    ).toBe("");
    expect(delegatedActivity(["c"], [worker("c", "idle", { stopping: true })])).toBe(
      "1 subagent: stopping",
    );
  });
  it("distinguishes all dock transitions with labels and icons", () => {
    const transitions = [
      view("queued"),
      view("running", { turns: 0 }),
      view("running"),
      view("waiting"),
      view("idle"),
      view("running", { stopping: true }),
      view("failed"),
      view("finished"),
      view("cancelled"),
      view("timed_out"),
      view("interrupted"),
    ];
    expect(transitions.map((run) => sessionStatus(run).label)).toEqual([
      "Queued",
      "Connecting",
      "Working",
      "Approval needed",
      "Awaiting input",
      "Stopping",
      "Failed",
      "Finished",
      "Cancelled",
      "Timed out",
      "Interrupted",
    ]);
    expect(transitions.every((run) => sessionStatus(run).icon.length)).toBe(true);
  });
});

describe("message ages and turn history", () => {
  it.each([
    [0, "0s ago"],
    [999, "0s ago"],
    [59000, "59s ago"],
    [60000, "1m ago"],
    [3599999, "59m ago"],
    [3600000, "1h ago"],
    [86399999, "23h ago"],
    [86400000, "1d ago"],
    [172800000, "2d ago"],
    [-1000, "0s ago"],
  ])("formats compact message ages at %i ms", (elapsed, expected) => {
    const now = Date.parse("2026-01-04T00:00:00Z");
    expect(messageAgeText(now - elapsed, now)).toBe(expected);
  });
  it("does not fabricate a message age from invalid timestamps or clocks", () => {
    for (const [timestamp, now] of [
      [NaN, 1000],
      [Infinity, 1000],
      [1000, NaN],
      [1000, Infinity],
    ] as const)
      expect(messageAgeText(timestamp, now)).toBe("Time unavailable");
  });
  it("uses only original response chunk times, not replay or other event types", () => {
    const events = [
      prompt(1),
      event(2, { type: "message", text: "hi" }),
      event(3, { type: "message", text: " there" }),
      event(20, { type: "thought", text: "thinking" }),
      event(25, { type: "status", status: "idle" }),
    ];
    expect(newestMessage(events)).toBe(3000);
    expect(newestMessage(structuredClone(events))).toBe(3000);
    expect(newestMessage([prompt(100)])).toBeUndefined();
    expect(newestMessage([{ ...events[1], at: "invalid" } as RunEvent])).toBeNull();
    expect(newestMessage([event(1, { type: "message", text: "" })])).toBeUndefined();
  });
  it("excludes startup/idle, includes permissions, freezes completion and separates followups", () => {
    const events = [
      event(1, { type: "status", status: "queued" }),
      prompt(10),
      event(12, { type: "status", status: "waiting" }),
      event(94, { type: "turnEnd", turn: 1, stopReason: "end_turn" }),
      prompt(200, 2),
    ];
    const groups = [...turnTimings(events, "running").values()];
    if (!groups[0] || !groups[1]) throw new Error("Missing turn timing");
    expect(timingText(groups[0], 999999)).toBe("Worked for 1m 24s");
    expect(timingText(groups[1], 212000)).toBe("Working for 12s");
    expect([...turnTimings(structuredClone(events), "running").values()]).toEqual(groups);
    expect([...turnTimings([prompt(1)], "idle").values()][0]?.active).toBe(false);
  });
  it("preserves precise timeout/failure timing and marks legacy crash timing incomplete", () => {
    for (const outcome of ["cancelled", "timed_out", "failed", "interrupted"]) {
      const terminal = event(100, {
        type: "status",
        status: outcome,
        turn: 1,
        completedAt: at(22),
      });
      const timing = [...turnTimings([prompt(10), terminal], outcome as RunStatus).values()][0];
      if (!timing) throw new Error("Missing terminal timing");
      expect(timingText(timing, 999999)).toBe(`Worked for 12s (${outcome.replaceAll("_", " ")})`);
    }
    const incomplete = [
      ...turnTimings(
        [prompt(10), event(100, { type: "status", status: "interrupted" })],
        "interrupted",
      ).values(),
    ][0];
    if (!incomplete) throw new Error("Missing incomplete timing");
    expect(timingText(incomplete, 999999)).toBe("Incomplete (interrupted)");
    const timeout = [
      ...turnTimings(
        [
          prompt(10),
          event(40, {
            type: "turnEnd",
            turn: 1,
            stopReason: "cancelled",
            outcome: "timed_out",
            completedAt: at(22),
          }),
        ],
        "idle",
      ).values(),
    ][0];
    if (!timeout) throw new Error("Missing timeout timing");
    expect(timingText(timeout, 999999)).toBe("Worked for 12s (timed out)");
    const legacy = [
      ...turnTimings(
        [
          prompt(10),
          event(22, { type: "turnEnd", turn: 1, stopReason: "cancelled" }),
          event(100, { type: "status", status: "timed_out" }),
        ],
        "timed_out",
      ).values(),
    ][0];
    if (!legacy) throw new Error("Missing legacy timeout timing");
    expect(timingText(legacy, 999999)).toBe("Worked for 12s (timed out)");
  });
  it("formats clocks safely without negative or fabricated durations", () => {
    expect(durationText(-10)).toBe("0s");
    expect(durationText(3724000)).toBe("1h 2m 4s");
    for (const start of [NaN, 20])
      expect(timingText({ key: "0", turn: 1, start, end: 10, active: false }, 30)).toContain(
        "Incomplete",
      );
  });
});

describe("plain-source Copy", () => {
  it("captures current streaming source and awaits completion", async () => {
    const events = [prompt(1), event(2, { type: "message", text: "```ts\n  x();\n```\n" })];
    const blocks = transcript(events);
    let finish = () => {};
    const write = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    let complete = false;
    const copied = copyMessage(blocks[1]?.text ?? "", write).then(() => {
      complete = true;
    });
    events.push(event(3, { type: "message", text: "later" }));
    events.splice(
      2,
      0,
      event(3, {
        type: "acp",
        update: "agent_message_chunk",
        payload: "{}",
        size: 2,
      }),
    );
    expect(write).toHaveBeenCalledWith("```ts\n  x();\n```\n");
    expect(complete).toBe(false);
    finish();
    await copied;
    expect(complete).toBe(true);
    expect(transcript(structuredClone(events))[0]?.text).toBe(" prompt\n");
    expect(transcript(structuredClone(events))[1]?.text).toBe("```ts\n  x();\n```\nlater");
  });
  it("propagates clipboard failure for actionable retry", async () => {
    await expect(
      copyMessage(" source ", async () => {
        throw Error("Denied");
      }),
    ).rejects.toThrow("Denied");
    const write = vi.fn(async () => {});
    await copyMessage(" source ", write);
    expect(write).toHaveBeenCalledWith(" source ");
  });
});

it("finds the newest project message without reading unloaded transcripts", () => {
  const message = (seconds: number) =>
    ({ runId: "a", at: at(seconds), type: "message", text: "reply" }) as RunEvent;
  const run = (id: string, endedAt?: string) => ({
    record: { id, ...(endedAt === undefined ? {} : { endedAt }) },
  });
  // Loaded transcripts win over the run's end time; unloaded runs count their end time.
  expect(newestProjectMessage([run("a", at(50)), run("b", at(30))], { a: [message(10)] })).toBe(
    30_000,
  );
  expect(newestProjectMessage([run("a", at(5)), run("b", at(30))], { a: [message(40)] })).toBe(
    40_000,
  );
  // A run without messages or an end time, such as a live run that has not replied, adds nothing.
  expect(newestProjectMessage([run("a"), run("b")], { a: [] })).toBeUndefined();
  expect(newestProjectMessage([], {})).toBeUndefined();
  // Any unreadable time makes the answer unavailable rather than wrong.
  expect(newestProjectMessage([run("a", "invalid")], {})).toBeNull();
  expect(
    newestProjectMessage([run("a"), run("b", at(1))], { a: [{ ...message(1), at: "invalid" }] }),
  ).toBeNull();
});

describe("limit stops", () => {
  const limited = (seconds: number, turn = 1, stopReason = "max_tokens") =>
    event(seconds, { type: "turnEnd", turn, stopReason, outcome: "limited" });

  it("is present after a limited turn and names the limit", () => {
    const stop = limitStop([prompt(1), limited(5), event(6, { type: "status", status: "idle" })]);
    expect(stop).toEqual({ turn: 1, stopReason: "max_tokens", limit: "output token limit" });
    if (!stop) throw new Error("Missing limit stop");
    expect(limitNoticeText(stop)).toBe(
      "Turn 1 stopped at the output token limit. The session is still open.",
    );
    expect(limitStop([prompt(1), limited(5, 1, "max_turn_requests")])?.limit).toBe(
      "turn request limit",
    );
  });

  it("is cleared by any later prompt, including a manual or automatic one", () => {
    expect(limitStop([prompt(1), limited(5), prompt(10, 2)])).toBeUndefined();
    expect(
      limitStop([
        prompt(1),
        limited(5),
        event(10, { type: "prompt", turn: 2, text: "go", origin: "automatic" }),
      ]),
    ).toBeUndefined();
    // A later turn that finished normally is the latest turn, not the limit stop.
    expect(
      limitStop([
        prompt(1),
        limited(5),
        prompt(10, 2),
        event(20, { type: "turnEnd", turn: 2, stopReason: "end_turn", outcome: "finished" }),
      ]),
    ).toBeUndefined();
  });

  it("is absent for legacy events", () => {
    expect(
      limitStop([prompt(1), event(5, { type: "turnEnd", turn: 1, stopReason: "max_tokens" })]),
    ).toBeUndefined();
    expect(
      limitStop([
        prompt(1),
        event(5, { type: "turnEnd", turn: 1, stopReason: "max_tokens", outcome: "failed" }),
      ]),
    ).toBeUndefined();
    expect(limitStop([])).toBeUndefined();
  });

  it("shows the turn as stopped at a limit, while legacy limit turns still read as failed", () => {
    const [timing] = [...turnTimings([prompt(1), limited(5)], "idle").values()];
    if (!timing) throw new Error("Missing turn timing");
    expect(timing.outcome).toBe("limited");
    expect(timingText(timing, 0)).toBe("Worked for 4s (Stopped at a limit)");
    const [legacy] = [
      ...turnTimings(
        [prompt(1), event(5, { type: "turnEnd", turn: 1, stopReason: "max_tokens" })],
        "idle",
      ).values(),
    ];
    if (!legacy) throw new Error("Missing turn timing");
    expect(timingText(legacy, 0)).toBe("Worked for 4s (failed)");
  });

  it("renders the continue prompt from the user's template or the default", () => {
    const stop = { turn: 2, stopReason: "max_tokens", limit: "output token limit" } as const;
    expect(continueAfterLimitText(stop)).toBe(
      "Your last turn stopped at the output token limit. Continue the task from where you left off. Do not repeat finished work.",
    );
    expect(continueAfterLimitText(stop, "Hit the {{limit}}; go on.")).toBe(
      "Hit the output token limit; go on.",
    );
  });
});
