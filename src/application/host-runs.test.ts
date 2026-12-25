import { describe, expect, it, vi } from "vitest";
import type { DesktopRun, SequencedEvent } from "../bridge/index.js";
import type { Orchestrator, RunEvent, RunStatus, RunView, Workspace } from "../core/index.js";
import { ConversationCoordinator } from "./conversation-coordinator.js";
import { ConversationReplies } from "./conversation-replies.js";
import type { HostBatch, ProjectState } from "./host-project-state.js";
import {
  HostRuns,
  type HostRunsPorts,
  releaseRun,
  releaseRuns,
  replaceHistory,
  settleHistory,
} from "./host-runs.js";
import type { MailPost, MailRecord } from "./mailbox-store.js";
import { captureTask } from "./task-context.js";

type State = Pick<ProjectState, "batches" | "history" | "events" | "pending" | "replies">;

const at = "2026-12-15T00:00:00.000Z";
const message = (runId: string, text: string): RunEvent => ({ type: "message", runId, at, text });
const ended = (runId: string, status: RunStatus = "finished"): RunEvent => ({
  type: "status",
  runId,
  at,
  status,
});

function view(id: string, status: RunStatus, turns = 1): RunView {
  return { id, status, turns } as RunView;
}

function batch(...views: RunView[]): Orchestrator {
  return { runs: () => views } as unknown as Orchestrator;
}

function record(id: string, status: RunStatus, turns = 1): DesktopRun {
  return { record: { id, status, turns } } as unknown as DesktopRun;
}

/** A project state holding the given events for each run, published as the host does. */
function state(events: RunEvent[]): State {
  const result: State = {
    batches: new Map<Orchestrator, HostBatch>(),
    history: [],
    events: [],
    pending: [],
    replies: new Map(),
  };
  events.forEach((event, revision) => {
    const entry: SequencedEvent = { revision, event };
    result.events.push(entry);
    result.pending.push(entry);
    const replies = result.replies.get(event.runId) ?? new ConversationReplies();
    result.replies.set(event.runId, replies);
    replies.event(event);
  });
  return result;
}

const held = (value: State, runId: string) => ({
  events: value.events.filter((entry) => entry.event.runId === runId).length,
  pending: value.pending.filter((entry) => entry.event.runId === runId).length,
  replies: value.replies.has(runId),
});
/** A released run keeps no live events, pending entries or reply summary. */
const released = { events: 0, pending: 0, replies: false };

describe("releasing ended project runs", () => {
  it("releases an evicted batch's events and pending events, and only that run's", () => {
    const value = state([message("a", "done"), ended("a"), message("b", "working")]);
    const finished = batch(view("a", "finished"));
    const live = batch(view("b", "running"));
    value.batches.set(finished, { active: false, disposers: [] });
    value.batches.set(live, { active: true, disposers: [] });
    value.history = [record("a", "finished"), record("b", "running")];

    expect([...settleHistory(value)]).toEqual(["a"]);

    expect([...value.batches.keys()]).toEqual([live]);
    expect(held(value, "a")).toEqual(released);
    expect(held(value, "b")).toEqual({ events: 1, pending: 1, replies: true });
  });

  it("keeps a live run's events while its batch is active, even with a terminal record", () => {
    const value = state([message("a", "hi"), ended("a")]);
    value.batches.set(batch(view("a", "finished")), { active: true, disposers: [] });
    value.history = [record("a", "finished")];

    expect(settleHistory(value).size).toBe(0);
    expect(held(value, "a")).toEqual({ events: 2, pending: 2, replies: true });
  });

  it("keeps an ended run until the run history agrees with its last view", () => {
    const value = state([message("a", "hi"), ended("a")]);
    const finished = batch(view("a", "finished", 2));
    value.batches.set(finished, { active: false, disposers: [] });
    // The history read predates the end of the run.
    value.history = [record("a", "running", 1)];
    expect(settleHistory(value).size).toBe(0);
    expect(value.batches.has(finished)).toBe(true);
    expect(held(value, "a")).toEqual({ events: 2, pending: 2, replies: true });

    // A later read agrees: the batch goes and the run is released.
    value.history = [record("a", "finished", 2)];
    expect([...settleHistory(value)]).toEqual(["a"]);
    expect(held(value, "a")).toEqual(released);
  });

  it("keeps a run that has no saved record yet, or whose record is still active", () => {
    const value = state([message("new", "hi"), message("idle", "waiting")]);
    value.history = [record("idle", "idle")];
    expect(settleHistory(value).size).toBe(0);
    expect(held(value, "new").events).toBe(1);
    expect(held(value, "idle").events).toBe(1);
  });

  it("keeps a run that a newer kept batch has taken over", () => {
    const value = state([message("a", "first"), ended("a"), message("a", "resumed")]);
    value.batches.set(batch(view("a", "finished")), { active: false, disposers: [] });
    // A resumed run reports finished from the old batch while the new one runs it again.
    const resumed = batch(view("a", "running", 2));
    value.batches.set(resumed, { active: true, disposers: [] });
    value.history = [record("a", "finished")];

    expect(settleHistory(value).size).toBe(0);
    expect([...value.batches.keys()]).toEqual([resumed]);
    expect(held(value, "a")).toEqual({ events: 3, pending: 3, replies: true });
  });

  it("releases an ended chat worker that no batch holds once its terminal record is saved", () => {
    const value = state([message("worker", "result"), ended("worker", "cancelled")]);
    value.history = [record("worker", "cancelled")];
    expect([...settleHistory(value)]).toEqual(["worker"]);
    expect(held(value, "worker")).toEqual(released);
  });

  it("releaseRun drops one run's entries and keeps every other run's", () => {
    const value = state([message("a", "1"), message("b", "2"), message("a", "3")]);
    releaseRun(value, "a");
    expect(held(value, "a")).toEqual(released);
    expect(held(value, "b")).toEqual({ events: 1, pending: 1, replies: true });
  });

  it("releaseRuns drops several runs in one pass and leaves the lists alone when given none", () => {
    const value = state([message("a", "1"), message("b", "2"), message("c", "3")]);
    const { events, pending } = value;
    releaseRuns(value, new Set());
    expect(value.events).toBe(events);
    expect(value.pending).toBe(pending);
    releaseRuns(value, new Set(["a", "c"]));
    expect(held(value, "a")).toEqual(released);
    expect(held(value, "c")).toEqual(released);
    expect(held(value, "b")).toEqual({ events: 1, pending: 1, replies: true });
  });

  it("still reads the full transcript after a run is released", async () => {
    const transcript = [message("a", "one"), message("a", "two"), ended("a")];
    const value = state(transcript);
    value.batches.set(batch(view("a", "finished")), { active: false, disposers: [] });
    value.history = [record("a", "finished")];
    const runs = new HostRuns({
      projects: { current: { state: value } },
    } as unknown as HostRunsPorts);
    // The saved log has caught up with every live event before the run is released.
    const workspace = {
      store: { readEvents: async () => transcript.map((event) => ({ ...event })) },
    } as unknown as Workspace;
    const before = await runs.mergedEvents(workspace, "a");

    settleHistory(value);

    expect(value.events).toEqual([]);
    const after = await runs.mergedEvents(workspace, "a");
    expect(after).toEqual(transcript);
    expect(after).toEqual(before);
  });

  /** A host publishing into `value` as the orchestrator's event listener does. */
  function publisher(value: State) {
    const full = Object.assign(value, {
      conversations: { workers: new Map(), sessions: [], trackWorker: () => {} },
      reviews: undefined,
    });
    let revision = 0;
    return new HostRuns({
      projects: { current: { state: full } },
      changed: () => {},
      revision: () => ++revision,
    } as unknown as HostRunsPorts);
  }

  it("keeps a run with an event its saved log may lack, since memory holds the only copy", () => {
    const value = state([]);
    const runs = publisher(value);
    runs.publishEvent(message("a", "saved"), { persisted: true });
    runs.publishEvent(ended("a"), { persisted: false });
    runs.publishEvent(message("b", "saved"), { persisted: true });
    runs.publishEvent(ended("b"), { persisted: true });
    value.history = [record("a", "finished"), record("b", "finished")];

    expect([...settleHistory(value)]).toEqual(["b"]);
    expect(held(value, "a")).toEqual({ events: 2, pending: 2, replies: true });
    expect(held(value, "b")).toEqual(released);
  });

  it("removes a released run's reply summary and keeps its count on the run list", () => {
    const value = state([]);
    const runs = publisher(value);
    const transcript: RunEvent[] = [
      { type: "prompt", runId: "a", at, turn: 1, text: "go" } as RunEvent,
      message("a", "first reply"),
      { type: "turnEnd", runId: "a", at, turn: 1 } as RunEvent,
      { type: "prompt", runId: "a", at, turn: 2, text: "more" } as RunEvent,
      message("a", "second reply"),
      ended("a"),
    ];
    for (const event of transcript) runs.publishEvent(event, { persisted: true });
    const shown = value.replies.get("a")?.snapshot();
    expect(shown).toEqual({ count: 2, lastTurn: 2, finishedTurn: 2 });
    value.history = [record("a", "finished")];

    expect([...settleHistory(value)]).toEqual(["a"]);
    expect(held(value, "a")).toEqual(released);
    expect(value.replies.size).toBe(0);
    // The run list reads the count from the run's history entry.
    expect(value.history[0]?.replies).toEqual(shown);

    // A newer listing from the saved records keeps the count; later refreshes release nothing.
    replaceHistory(value, [record("a", "finished"), record("b", "finished")]);
    expect(value.history[0]?.replies).toEqual(shown);
    expect(value.history[1]?.replies).toBeUndefined();
    expect(settleHistory(value).size).toBe(0);
    expect(value.replies.size).toBe(0);

    // A restore republishes the saved log; the live summary is rebuilt, not counted twice.
    runs.publishPriorEvents("a", transcript);
    expect(value.replies.get("a")?.snapshot()).toEqual(shown);
  });

  it("releases a run that holds only a reply summary", () => {
    const value = state([message("a", "reply"), ended("a")]);
    value.events = [];
    value.pending = [];
    value.history = [record("a", "finished")];
    expect([...settleHistory(value)]).toEqual(["a"]);
    expect(value.replies.has("a")).toBe(false);
    expect(value.history[0]?.replies).toEqual({ count: 1, lastTurn: 1, finishedTurn: 1 });
  });

  it("rebuilds a released run's events and reply count from its saved log on restore", () => {
    const transcript = [message("a", "reply"), ended("a")];
    const value = state([]);
    const runs = publisher(value);
    for (const event of transcript) runs.publishEvent(event, { persisted: true });
    const replies = value.replies.get("a")?.snapshot();
    value.history = [record("a", "finished")];
    settleHistory(value);
    expect(held(value, "a")).toEqual(released);

    // Restore and handoff publish the saved log before the new batch's own events.
    runs.publishPriorEvents("a", transcript);

    expect(value.events.map((entry) => entry.event)).toEqual(transcript);
    expect(value.replies.get("a")?.snapshot()).toEqual(replies);
  });
});

describe("restarting a released chat worker", () => {
  /** A chat whose worker ended after turn 1, was reported and then released. */
  function releasedWorker() {
    const view = { id: "worker", status: "running", turns: 1, stopping: false } as RunView;
    const chat = { id: "chat", status: "idle", stopping: false } as RunView;
    // What the coordinator posts to the chat's mailbox, kept open until the test clears it.
    const mailed: MailPost[] = [];
    const mail = {
      asked: () => false,
      due: () => false,
      kick: () => {},
      closed: () => {},
      post: (post: MailPost) => {
        mailed.push(post);
        return post as MailRecord;
      },
      open: () => mailed as MailRecord[],
      list: () => [],
      settle: () => {},
    };
    const coordinator = new ConversationCoordinator({
      directory: () => "/project",
      view: (id) => (id === "worker" ? view : undefined),
      closing: () => false,
      changed: () => {},
      formatUpdates: JSON.stringify,
      deliver: () => Promise.resolve(true),
      mail: () => mail,
    });
    const session = coordinator.current;
    session.chat = { runs: () => [chat] } as Orchestrator;
    const task = captureTask("Build", 1, "/project");
    session.tasks.push(task);
    session.taskId = task.id;
    coordinator.register("worker", session, "/project", "codex", "builder");
    const value = Object.assign(state([]), { conversations: coordinator, reviews: undefined });
    let revision = 0;
    const runs = new HostRuns({
      projects: { current: { state: value } },
      git: { requireGitRun: async () => {} },
      changed: () => {},
      revision: () => ++revision,
    } as unknown as HostRunsPorts);
    const status = (turn: number, status: RunStatus = "finished"): RunEvent =>
      ({ type: "status", runId: "worker", at, turn, status }) as RunEvent;
    const prompt = (turn: number): RunEvent =>
      ({ type: "prompt", runId: "worker", at, turn, text: `turn ${turn}` }) as RunEvent;
    runs.publishEvent(prompt(1));
    view.status = "finished";
    runs.publishEvent(status(1));
    // Its update was delivered: nothing open refers to it.
    mailed.length = 0;
    coordinator.releaseEnded();
    expect(coordinator.workers.has("worker")).toBe(false);
    return { coordinator, session, task, view, runs, status, prompt, mailed };
  }

  it("registers it again on handoff, so the new run's turns reach the chat's task and inbox", async () => {
    const h = releasedWorker();
    vi.spyOn(h.runs, "resumeRun").mockResolvedValue({
      type: "handoff-required",
      reason: "no saved session",
    });
    // The handoff publishes the new run's events, as the orchestrator listener does.
    vi.spyOn(h.runs, "handoffRun").mockImplementation(async () => {
      // Still pinned while the handoff starts the run, though the old view looks ended.
      h.coordinator.releaseEnded();
      expect(h.coordinator.workers.has("worker")).toBe(true);
      h.view.status = "running";
      h.view.turns = 2;
      h.runs.publishEvent(h.prompt(2));
      return { type: "handoff-started" };
    });

    expect(await h.runs.continueRun({} as Workspace, "worker", "carry on")).toEqual({
      type: "handoff-started",
    });

    expect(h.task.workers.map((entry) => entry.turn)).toEqual([1, 2]);
    h.view.status = "finished";
    h.runs.publishEvent(h.status(2));
    expect(h.mailed.map((post) => [post.to, post.key, JSON.parse(post.text)[0].taskId])).toEqual([
      ["chat:chat", "worker:worker:2:finished", h.task.id],
    ]);
    h.coordinator.stop();
  });

  it("unpins it when the retry fails, so it can be released again", async () => {
    const h = releasedWorker();
    vi.spyOn(h.runs, "resumeRun").mockRejectedValue(new Error("restore failed"));

    await expect(h.runs.continueRun({} as Workspace, "worker", "retry")).rejects.toThrow(
      "restore failed",
    );

    expect(h.coordinator.workers.has("worker")).toBe(true);
    h.coordinator.releaseEnded();
    expect(h.coordinator.workers.has("worker")).toBe(false);
    h.coordinator.stop();
  });

  it("leaves project runs that no chat dispatched alone", async () => {
    const h = releasedWorker();
    vi.spyOn(h.runs, "resumeRun").mockRejectedValue(new Error("restore failed"));
    await expect(h.runs.continueRun({} as Workspace, "manual", "retry")).rejects.toThrow();
    expect(h.coordinator.workers.size).toBe(0);
    h.coordinator.stop();
  });
});
