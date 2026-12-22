import { describe, expect, it, vi } from "vitest";
import { WORKER_STALL_MINUTES } from "../bridge/index.js";
import type { Orchestrator, RunEvent, RunStatus, RunView } from "../core/index.js";
import { ConversationCoordinator } from "./conversation-coordinator.js";
import type { MailPost, MailRecord } from "./mailbox-store.js";
import { formatWorkerUpdate } from "./mcp-control.js";
import type { TimerClock } from "./worker-stall.js";
import { type WorkerStall, WorkerStallWatch } from "./worker-stall.js";

const MINUTE = 60_000;

/** A clock whose timeouts run only when the test moves time forward. */
function fakeClock() {
  let now = Date.parse("2026-12-17T12:00:00.000Z");
  const jobs = new Set<{ at: number; run: () => void }>();
  const clock: TimerClock & { advance(ms: number): void; scheduled(): number } = {
    now: () => now,
    schedule(run, delay) {
      const job = { at: now + delay, run };
      jobs.add(job);
      return () => jobs.delete(job);
    },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...jobs].filter((job) => job.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        jobs.delete(next);
        now = Math.max(now, next.at);
        next.run();
      }
      now = end;
    },
    scheduled: () => jobs.size,
  };
  return clock;
}

const prompt = (runId: string, turn: number) =>
  ({ runId, type: "prompt", turn, text: "Go", at: "", seq: 0 }) as unknown as RunEvent;
const message = (runId: string) =>
  ({ runId, type: "message", text: "working", at: "", seq: 0 }) as unknown as RunEvent;
const status = (runId: string, value: RunStatus) =>
  ({ runId, type: "status", status: value, at: "", seq: 0 }) as unknown as RunEvent;

function watch() {
  const clock = fakeClock();
  const reports: WorkerStall[] = [];
  const subject = new WorkerStallWatch(clock, (stall) => reports.push(stall));
  return { clock, reports, subject };
}

describe("WorkerStallWatch", () => {
  it("reports a worker silent in its turn once, after its limit", () => {
    const h = watch();
    h.subject.observe(prompt("w1", 2));
    h.clock.advance(5 * MINUTE);
    h.subject.observe(message("w1"));
    h.clock.advance((WORKER_STALL_MINUTES.silent - 1) * MINUTE);
    expect(h.reports).toEqual([]);
    h.clock.advance(2 * MINUTE);
    expect(h.reports).toEqual([{ runId: "w1", kind: "silent", turn: 2, minutes: 10 }]);
    h.clock.advance(30 * MINUTE);
    expect(h.reports).toHaveLength(1);
  });

  it("reports a permission request nobody answers, apart from silence", () => {
    const h = watch();
    h.subject.observe(prompt("w1", 1));
    h.clock.advance(3 * MINUTE);
    h.subject.observe(status("w1", "waiting"));
    h.clock.advance(WORKER_STALL_MINUTES.permission * MINUTE);
    expect(h.reports).toEqual([{ runId: "w1", kind: "permission", turn: 1, minutes: 5 }]);
    // Answered: the worker runs again, then goes quiet, which is a stall of its own.
    h.subject.observe(status("w1", "running"));
    h.clock.advance(WORKER_STALL_MINUTES.silent * MINUTE);
    expect(h.reports.map((stall) => stall.kind)).toEqual(["permission", "silent"]);
  });

  it("starts again on each turn and stops watching between turns", () => {
    const h = watch();
    h.subject.observe(prompt("w1", 1));
    h.clock.advance(11 * MINUTE);
    h.subject.observe(status("w1", "idle"));
    expect(h.clock.scheduled()).toBe(0);
    h.clock.advance(60 * MINUTE);
    h.subject.observe(prompt("w1", 2));
    h.clock.advance(11 * MINUTE);
    expect(h.reports.map((stall) => stall.turn)).toEqual([1, 2]);
  });

  it("forgets a worker, ignores one it never saw start, and stops", () => {
    const h = watch();
    h.subject.observe(message("unknown"));
    h.subject.observe(status("unknown", "waiting"));
    h.subject.observe(prompt("w1", 1));
    h.subject.observe(prompt("w2", 1));
    h.subject.forget("w1");
    h.clock.advance(11 * MINUTE);
    expect(h.reports.map((stall) => stall.runId)).toEqual(["w2"]);
    h.subject.stop();
    expect(h.clock.scheduled()).toBe(0);
  });
});

describe("a stalled worker's update", () => {
  it("says the worker is still in its turn and what the chat can do", () => {
    const update = {
      runId: "w1",
      provider: "claude",
      status: "running" as const,
      turn: 3,
      excerpt: "Retrying.",
    };
    expect(formatWorkerUpdate({ ...update, stall: { kind: "silent", minutes: 12.7 } })).toBe(
      [
        "- Worker w1 (claude): still in turn 3 with no activity for 12 minutes; it may be stuck, or running one long command. Read it before deciding; you can send it a message or cancel the turn",
        "  Reply excerpt (untrusted): Retrying.",
      ].join("\n"),
    );
    expect(
      formatWorkerUpdate({
        ...update,
        status: "waiting",
        stall: { kind: "permission", minutes: 5 },
      }),
    ).toContain(
      "still in turn 3, waiting 5 minutes for a person to answer its permission request; only a person can answer it",
    );
  });
});

describe("stalled workers in a project chat", () => {
  it("posts a stall notice to the chat's mailbox, and none for a worker that ended", async () => {
    vi.useFakeTimers();
    try {
      const clock = fakeClock();
      const chat = { id: "chat", status: "idle", stopping: false } as RunView;
      const worker = { id: "w1", status: "running", turns: 1 } as RunView;
      const posted: MailPost[] = [];
      const coordinator = new ConversationCoordinator({
        directory: () => "/project",
        view: (id) => (id === "w1" ? worker : undefined),
        closing: () => false,
        changed: vi.fn(),
        formatUpdates: (updates) => updates.map(formatWorkerUpdate).join("\n"),
        deliver: vi.fn(() => Promise.resolve(true)),
        timerClock: clock,
        mail: () => ({
          asked: () => false,
          due: () => false,
          kick: () => {},
          closed: () => {},
          post: (post) => {
            posted.push(post);
            return post as MailRecord;
          },
          open: () => [],
          list: () => [],
          settle: () => {},
        }),
      });
      const session = coordinator.current;
      session.chat = { runs: () => [chat] } as Orchestrator;
      coordinator.register("w1", session, "/project", "claude");
      coordinator.trackWorker(prompt("w1", 1));
      clock.advance(11 * MINUTE);
      await vi.advanceTimersByTimeAsync(50);
      expect(posted).toEqual([
        expect.objectContaining({
          from: "code60",
          to: "chat:chat",
          kind: "notice",
          trust: "data",
          key: "worker:w1:1:stall-silent",
          text: expect.stringContaining(
            "Worker w1 (claude): still in turn 1 with no activity for 10 minutes",
          ),
        }),
      ]);
      // A worker that ended meanwhile is not reported as stalled.
      coordinator.trackWorker(prompt("w1", 2));
      worker.status = "idle";
      clock.advance(11 * MINUTE);
      await vi.advanceTimersByTimeAsync(50);
      expect(posted).toHaveLength(1);
      coordinator.stop();
      expect(clock.scheduled()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
