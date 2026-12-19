import { afterEach, describe, expect, it, vi } from "vitest";
import type { Orchestrator, RunEvent, RunView } from "../core/index.js";
import {
  ConversationCoordinator,
  queueSpecItem,
  type SpecChatItem,
  type SpecChatItemKind,
  stillCurrent,
  type Worker,
} from "./conversation-coordinator.js";
import type { PlanStore } from "./plans.js";
import { captureTask } from "./task-context.js";

function harness() {
  let directory = "/project";
  const chat = { id: "chat", status: "idle", stopping: false } as RunView;
  const worker = { id: "worker", status: "idle", turns: 1, stopping: false } as RunView;
  let dispatch = true;
  const deliver = vi.fn(() => {
    if (chat.status !== "idle") throw new Error("not ready");
    chat.status = "running";
    return Promise.resolve(dispatch);
  });
  const coordinator = new ConversationCoordinator({
    directory: () => directory,
    view: (id) => (id === "worker" || id === "other" ? worker : undefined),
    closing: () => false,
    changed: vi.fn(),
    formatUpdates: JSON.stringify,
    deliver,
  });
  const session = coordinator.current;
  session.chat = { runs: () => [chat] } as Orchestrator;
  coordinator.register("worker", session, directory, "claude");
  const end = () =>
    coordinator.trackWorker({
      type: "status",
      runId: "worker",
      at: "2026-01-01",
      status: "idle",
      reason: "turn 1 ended",
    });
  return {
    coordinator,
    session,
    chat,
    worker,
    deliver,
    end,
    refuse: () => {
      dispatch = false;
    },
    project: (value: string) => {
      directory = value;
    },
  };
}
/** A chat with one task whose dispatched worker ran turn 1, ready to end. */
function ended() {
  const views = new Map<string, RunView>();
  const view = { id: "worker", status: "running", turns: 1, stopping: false } as RunView;
  views.set("worker", view);
  const chat = { id: "chat", status: "idle", stopping: false } as RunView;
  const deliver = vi.fn(() => Promise.resolve(true));
  const state = { review: false };
  const coordinator = new ConversationCoordinator({
    directory: () => "/project",
    view: (id) => views.get(id),
    closing: () => false,
    changed: vi.fn(),
    formatUpdates: JSON.stringify,
    deliver,
    openReview: () => state.review,
  });
  const session = coordinator.current;
  session.chat = { runs: () => [chat] } as Orchestrator;
  const task = captureTask("Build", 1, "/project");
  session.tasks.push(task);
  session.taskId = task.id;
  coordinator.register("worker", session, "/project", "codex", "builder");
  coordinator.trackWorker({
    type: "prompt",
    runId: "worker",
    at: "2026-01-01",
    turn: 1,
    text: "Build it",
  } as RunEvent);
  return Object.assign(state, {
    coordinator,
    session,
    task,
    view,
    views,
    deliver,
    finish: () => {
      view.status = "finished";
      coordinator.trackWorker({
        type: "status",
        runId: "worker",
        at: "2026-01-01",
        status: "finished",
      });
    },
  });
}
afterEach(() => vi.useRealTimers());

describe("conversation coordination", () => {
  it("revokes discarded worker authority and deliveries without disturbing another conversation", () => {
    const h = harness();
    h.end();
    const originalScope = h.session.workerScope;
    const other = h.coordinator.create();
    h.coordinator.register("other", other, "/project", "claude");
    h.session.rewinding = true;
    expect(() => h.coordinator.requireScope(originalScope, h.session)).toThrow("no longer current");
    h.coordinator.forgetWorkers(h.session);
    h.session.rewinding = false;
    expect(h.coordinator.workers.has("worker")).toBe(false);
    expect(h.coordinator.workers.has("other")).toBe(true);
    expect(h.session.inbox).toEqual([]);
    expect(h.session.dispatches.size).toBe(0);
    expect(h.session.workerScope).not.toBe(originalScope);
    h.end();
    expect(h.session.inbox).toEqual([]);
    h.coordinator.stop();
  });
  it("releases an ended worker once nothing refers to it, and rebuilds it from the saved task", async () => {
    vi.useFakeTimers();
    const h = ended();
    // Keep case: its update is still queued for the chat.
    h.finish();
    expect(h.session.inbox.map((update) => update.runId)).toEqual(["worker"]);
    h.coordinator.releaseEnded();
    expect(h.coordinator.workers.has("worker")).toBe(true);
    // Release case: delivering the update leaves nothing that needs the registration.
    await vi.advanceTimersByTimeAsync(50);
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.session.inbox).toEqual([]);
    expect(h.coordinator.workers.has("worker")).toBe(false);
    // The list, read and resume tools, labels and rewind read the saved task instead.
    const saved = {
      taskId: h.task.id,
      generation: h.session.chatGeneration,
      directory: "/project",
      provider: "codex",
      label: "builder",
      reportedTurn: 1,
      reply: "",
    };
    expect(h.coordinator.ownedWorker("worker", h.session)).toEqual(saved);
    expect(h.coordinator.worker("worker")).toEqual(saved);
    expect(h.coordinator.ownedWorkerIds(h.session, "/project")).toEqual(["worker"]);
    expect(h.coordinator.ownedWorkerIds(h.session, "/elsewhere")).toEqual([]);
    // Rewind and the snapshot's worker list still see the released worker.
    expect([...h.coordinator.generationWorkers(h.session)]).toEqual([["worker", saved]]);
    expect(h.coordinator.dispatchedWorkers(h.session, "/project").get("worker")).toBe("builder");
    expect(h.coordinator.workerOwner("worker", "/project")).toBe(h.session);
    expect(() => h.coordinator.ownedWorker("worker", h.coordinator.create())).toThrow(
      "No worker with this ID",
    );
    // Resuming registers it again, and only its next turn wakes the chat.
    const resumed = h.coordinator.reinstate(
      "worker",
      h.coordinator.ownedWorker("worker", h.session),
    );
    expect(h.coordinator.reinstate("worker", { ...saved })).toBe(resumed);
    expect(h.coordinator.workers.get("worker")).toBe(resumed);
    // While the resume starts its run the old view still looks ended; it must not be released.
    h.coordinator.releaseEnded();
    expect(h.coordinator.workers.get("worker")).toBe(resumed);
    // Two resumes overlapped; the first to finish leaves it pinned for the other.
    h.coordinator.resumed("worker");
    h.coordinator.releaseEnded();
    expect(h.coordinator.workers.get("worker")).toBe(resumed);
    h.coordinator.resumed("worker");
    h.view.status = "running";
    h.coordinator.trackWorker({
      type: "prompt",
      runId: "worker",
      at: "2026-01-01",
      turn: 2,
      text: "More",
    } as RunEvent);
    expect(h.task.workers.map((entry) => entry.turn)).toEqual([1, 2]);
    h.view.turns = 2;
    h.finish();
    expect(h.session.inbox.map((update) => update.turn)).toEqual([2]);
    h.coordinator.stop();
  });
  it("keeps an ended worker registered while an active plan, a queued update or an open review needs it", () => {
    const h = ended();
    h.finish();
    h.session.inbox = [];
    h.review = true;
    h.coordinator.releaseEnded();
    expect(h.coordinator.workers.has("worker")).toBe(true);
    h.review = false;
    const plan = { id: "plan", tasks: [{ id: "step", workerIds: ["worker"] }] };
    h.session.plans = { active: () => plan } as unknown as PlanStore;
    h.coordinator.releaseEnded();
    expect(h.coordinator.workers.has("worker")).toBe(true);
    plan.tasks = [];
    (h.coordinator.workers.get("worker") as Worker).planId = "plan";
    h.coordinator.releaseEnded();
    expect(h.coordinator.workers.has("worker")).toBe(true);
    h.session.plans = undefined;
    // A live worker stays too.
    h.view.status = "idle";
    h.coordinator.releaseEnded();
    expect(h.coordinator.workers.has("worker")).toBe(true);
    h.view.status = "finished";
    h.coordinator.releaseEnded();
    expect(h.coordinator.workers.has("worker")).toBe(false);
    h.coordinator.stop();
  });
  it("keeps an ended worker its saved tasks do not record, and drops released ownership on rewind", () => {
    const h = ended();
    // A worker with no saved task entry has nothing to be rebuilt from.
    h.coordinator.register("untracked", h.session, "/project", "claude");
    h.views.set("untracked", { ...h.view, id: "untracked" });
    // A saved entry restored from an earlier launch grants no ownership.
    h.task.workers.push({ runId: "restored", turn: 1 });
    expect(h.coordinator.worker("restored")).toBeUndefined();
    h.finish();
    h.session.inbox = [];
    h.coordinator.releaseEnded();
    expect([...h.coordinator.workers.keys()]).toEqual(["untracked"]);
    expect(h.coordinator.ownedWorker("worker", h.session).label).toBe("builder");
    h.coordinator.forgetWorkers(h.session);
    expect(h.coordinator.workers.size).toBe(0);
    expect(h.coordinator.worker("worker")).toBeUndefined();
    expect(h.coordinator.generationWorkers(h.session).size).toBe(0);
    expect(() => h.coordinator.ownedWorker("worker", h.session)).toThrow("No worker with this ID");
    h.coordinator.stop();
  });
  it("keeps worker updates queued and pauses delivery when the chat refuses dispatch", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.refuse();
    h.end();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.session.inbox).toHaveLength(1);
    expect(h.session.updatesPaused).toBe(true);
    expect(h.session.chatError).toContain("did not accept");
  });
  it("keeps tasks apart across new human requests and groups interleaved updates by originating task", async () => {
    vi.useFakeTimers();
    const h = harness();
    const original = captureTask("Original implementation", 1, "/project");
    const newer = captureTask("New exploration", 2, "/project");
    h.session.tasks.push(original, newer);
    h.session.taskId = original.id;
    h.coordinator.register("worker", h.session, "/project", "claude", "Implementer");
    h.coordinator.trackWorker({
      type: "prompt",
      runId: "worker",
      at: "now",
      turn: 1,
      text: "Build",
    });
    h.end();
    h.session.taskId = newer.id;
    h.coordinator.register("other", h.session, "/project", "claude", "Code scout");
    h.coordinator.trackWorker({
      type: "status",
      runId: "other",
      at: "now",
      status: "failed",
      reason: "unavailable",
    });
    h.coordinator.trackWorker({
      type: "prompt",
      runId: "worker",
      at: "now",
      turn: 2,
      text: "Correct",
    });
    h.worker.turns = 2;
    h.coordinator.trackWorker({
      type: "status",
      runId: "worker",
      at: "now",
      status: "idle",
      reason: "turn 2 ended",
    });
    await vi.advanceTimersByTimeAsync(50);
    // Each update goes out as it is, with the session pointed at the task it belongs to.
    expect(h.deliver).toHaveBeenNthCalledWith(
      1,
      h.session,
      expect.not.stringContaining("unavailable"),
      "automatic",
      undefined,
    );
    expect(h.session.inbox).toHaveLength(1);
    expect(h.session.taskId).toBe(original.id);
    expect(original.workers).toMatchObject([
      { runId: "worker", turn: 1, label: "Implementer" },
      { runId: "worker", turn: 2 },
    ]);
    h.chat.status = "idle";
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.deliver).toHaveBeenNthCalledWith(
      2,
      h.session,
      expect.stringContaining("unavailable"),
      "automatic",
      undefined,
    );
    expect(h.session.taskId).toBe(newer.id);
    h.coordinator.stop();
  });

  it("holds worker updates while task context is being persisted", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.session.deliveryPending = true;
    h.end();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.deliver).not.toHaveBeenCalled();
    h.session.deliveryPending = false;
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.deliver).toHaveBeenCalledOnce();
    h.coordinator.stop();
  });
  it("retains dispatch role labels without inventing labels for older workers", () => {
    const h = harness();
    expect(h.coordinator.ownedWorker("worker", h.session)).not.toHaveProperty("label");
    h.coordinator.register("worker", h.session, "/project", "claude", "Market researcher");
    expect(h.coordinator.ownedWorker("worker", h.session)).toMatchObject({
      provider: "claude",
      label: "Market researcher",
    });
    h.coordinator.stop();
  });

  it("keeps workers from an earlier launch under the chat whose saved tasks dispatched them", () => {
    const coordinator = new ConversationCoordinator({
      directory: () => "/project",
      view: () => undefined,
      closing: () => false,
      changed: vi.fn(),
      formatUpdates: JSON.stringify,
      deliver: vi.fn(() => Promise.resolve(true)),
    });
    const task = (id: string, workers: { runId: string; turn: number; label?: string }[]) => ({
      id,
      title: "Request",
      turn: 1,
      project: "/project",
      planIds: [],
      workers,
    });
    // A restart rebuilds sessions from saved chats; the in-memory worker registry starts empty.
    const restored = coordinator.create();
    restored.tasks = [
      task("00000000-0000-4000-8000-000000000001", [
        { runId: "old-a", turn: 1, label: "Researcher" },
        { runId: "old-b", turn: 1 },
      ]),
      task("00000000-0000-4000-8000-000000000002", [{ runId: "old-a", turn: 2 }]),
    ];
    const other = coordinator.create();
    expect(coordinator.workers.size).toBe(0);
    expect([...coordinator.dispatchedWorkers(restored, "/project")]).toEqual([
      ["old-a", "Researcher"],
      ["old-b", undefined],
    ]);
    expect(coordinator.dispatchedWorkers(other, "/project").size).toBe(0);
    expect(coordinator.workerOwner("old-b", "/project")).toBe(restored);
    expect(coordinator.workerOwner("unknown", "/project")).toBeUndefined();
    // Saved ownership is for presentation only; control still needs a live registration.
    expect(() => coordinator.ownedWorker("old-a", restored)).toThrow("No worker");

    coordinator.register("new", restored, "/project", "codex", "Reviewer");
    coordinator.register("elsewhere", restored, "/other", "codex");
    expect([...coordinator.dispatchedWorkers(restored, "/project")]).toEqual([
      ["old-a", "Researcher"],
      ["old-b", undefined],
      ["new", "Reviewer"],
    ]);
    expect(coordinator.workerOwner("new", "/project")).toBe(restored);
    expect(coordinator.workerOwner("elsewhere", "/project")).toBeUndefined();

    // A rewind cuts tasks and registrations back; only workers the chat lost are retired.
    const before = [...coordinator.dispatchedWorkers(restored, "/project").keys()];
    restored.tasks = restored.tasks.slice(0, 1);
    coordinator.forgetWorkers(restored);
    coordinator.retire(restored, before, "/project");
    expect([...restored.retiredWorkers]).toEqual(["new"]);
    // A restart replaces the chat; everything the old chat dispatched or retired stays retired.
    const replacement = coordinator.replace(restored, "/project");
    expect([...replacement.retiredWorkers]).toEqual(["new", "old-a", "old-b"]);
    expect(coordinator.dispatchedWorkers(replacement, "/project").size).toBe(0);
    expect(coordinator.sessions).toContain(replacement);
    expect(coordinator.sessions).not.toContain(restored);
    coordinator.stop();
  });

  it("rejects missing project scope and sends without an available orchestration run", () => {
    const h = harness();
    h.project("");
    expect(() => h.coordinator.requireScope(h.session.workerScope, h.session)).toThrow(
      "Open a project",
    );
    h.session.chat = undefined;
    expect(() => h.coordinator.send(h.session, "/plan A request")).toThrow(
      "No orchestration session",
    );
    h.session.chat = { runs: () => [] } as unknown as Orchestrator;
    expect(() => h.coordinator.send(h.session, "A request")).toThrow("No orchestration session");
    expect(h.deliver).not.toHaveBeenCalled();
    h.coordinator.stop();
  });

  it("keeps worker authority in the owning generation and project", () => {
    const h = harness();
    expect(h.coordinator.ownedWorker("worker", h.session).provider).toBe("claude");
    expect(() => h.coordinator.assertCapacity(h.session, 1)).toThrow("slots are in use");
    const other = h.coordinator.create();
    expect(() => h.coordinator.ownedWorker("worker", other)).toThrow("No worker");
    const oldScope = h.session.workerScope;
    h.coordinator.rotateScopes();
    expect(() => h.coordinator.requireScope(oldScope, h.session)).toThrow("stale");
    h.project("/other");
    expect(() => h.coordinator.ownedWorker("worker", h.session)).toThrow("No worker");
    h.coordinator.revoke(h.session);
    expect(() => h.coordinator.send(h.session, "hello")).toThrow("no longer current");
    expect(h.deliver).not.toHaveBeenCalled();
  });

  it("coalesces worker updates and sends only between turns, respecting pause and human sends", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.chat.status = "running";
    h.end();
    h.end();
    expect(h.session.inbox).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(50);
    expect(h.deliver).not.toHaveBeenCalled();
    expect(() => h.coordinator.send(h.session, "too early")).toThrow("not ready");
    h.deliver.mockClear();
    h.coordinator.pause(h.session);
    h.chat.status = "idle";
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.deliver).not.toHaveBeenCalled();
    h.coordinator.send(h.session, "human message");
    expect(h.session.updatesPaused).toBe(false);
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.deliver).toHaveBeenCalledTimes(1);
    h.chat.status = "idle";
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.deliver).toHaveBeenCalledTimes(2);
    expect(h.deliver.mock.calls[1]).toEqual([
      h.session,
      expect.stringContaining("worker"),
      "automatic",
      undefined,
    ]);
    expect(h.session.inbox).toHaveLength(0);
    h.coordinator.stop();
  });

  it("passes command expansion separately from the literal human message", () => {
    const h = harness();
    h.coordinator.send(h.session, "/review My changes", undefined, "Inspect my changes.");
    expect(h.deliver).toHaveBeenCalledExactlyOnceWith(
      h.session,
      "/review My changes",
      undefined,
      "Inspect my changes.",
    );
    h.coordinator.stop();
  });

  it("holds automatic updates while a harness mode change is pending", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.chat.modeChanging = true;
    h.end();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.session.inbox).toHaveLength(1);
    h.chat.modeChanging = false;
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.session.inbox).toHaveLength(0);
    h.coordinator.stop();
  });

  it("keeps failed automatic delivery visible and clears pending work on revocation", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.deliver.mockImplementationOnce(() => {
      throw new Error("delivery failed");
    });
    h.end();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.session.chatError).toContain("delivery failed");
    expect(h.session.inbox).toHaveLength(1);
    h.coordinator.scheduleUpdates();
    h.coordinator.revoke(h.session);
    await vi.advanceTimersByTimeAsync(50);
    expect(h.session.inbox).toHaveLength(0);
    expect(h.deliver).toHaveBeenCalledTimes(1);
    h.coordinator.stop();
  });

  it("reports receipt only after successful delivery, never while a result is queued", async () => {
    vi.useFakeTimers();
    const h = harness();
    const received = vi.spyOn(h.session.activity, "received");
    h.chat.status = "running";
    h.end();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.session.inbox).toHaveLength(1);
    expect(received).not.toHaveBeenCalled();
    h.chat.status = "idle";
    h.deliver.mockImplementationOnce(() => {
      throw new Error("not delivered");
    });
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(received).not.toHaveBeenCalled();
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(received).toHaveBeenCalledTimes(1);
    expect(h.session.inbox).toHaveLength(0);
    h.coordinator.stop();
  });

  it("deduplicates dispatches and permits retry after a failed start", async () => {
    const h = harness();
    const start = vi.fn(async () => "accepted");
    const first = h.coordinator.deduplicate(h.session, "request", "same", start);
    expect(h.coordinator.deduplicate(h.session, "request", "same", start)).toBe(first);
    await expect(
      h.coordinator.deduplicate(h.session, "request", "different", start),
    ).rejects.toThrow("other arguments");
    expect(await first).toBe("accepted");
    expect(start).toHaveBeenCalledTimes(1);
    const fails = () => Promise.reject(new Error("failed"));
    await expect(h.coordinator.deduplicate(h.session, "retry", "same", fails)).rejects.toThrow(
      "failed",
    );
    expect(await h.coordinator.deduplicate(h.session, "retry", "same", start)).toBe("accepted");
  });
  it("sends an agent message after waiting decisions, with its stamped sender, and marks it taken only once accepted", async () => {
    vi.useFakeTimers();
    const chat = { id: "chat", status: "idle", turns: 3, stopping: false } as RunView;
    let accept = false;
    const sent: unknown[][] = [];
    const coordinator = new ConversationCoordinator({
      directory: () => "/project",
      view: () => undefined,
      closing: () => false,
      changed: vi.fn(),
      formatUpdates: JSON.stringify,
      deliver: () => Promise.resolve(true),
      sendAutomatic: async (_session, text, _taskId, kind, agent) => {
        sent.push([text, kind, agent]);
        if (accept) chat.status = "running";
        return { dispatched: Promise.resolve(accept) };
      },
    });
    const session = coordinator.current;
    session.chat = { runs: () => [chat] } as Orchestrator;
    const delivered = vi.fn();
    const agent = { from: { type: "relay" as const }, reply: false };
    session.specInbox.push({ kind: "agent-message", text: "Message", agent, delivered });
    // A chat that refuses the turn keeps the item, and the message is not marked as taken.
    coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual([["Message", "agent-message", agent]]);
    expect(delivered).not.toHaveBeenCalled();
    expect(session.specInbox).toHaveLength(1);
    expect(session.updatesPaused).toBe(true);
    // Decisions go first; the message follows at the next free turn and is then marked.
    session.updatesPaused = false;
    accept = true;
    session.specInbox.unshift({ kind: "decision", text: "Decide" });
    coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent.at(-1)).toEqual(["Decide", "decision", undefined]);
    expect(delivered).not.toHaveBeenCalled();
    // While the turn runs nothing more is sent.
    coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toHaveLength(2);
    chat.status = "idle";
    coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent.at(-1)).toEqual(["Message", "agent-message", agent]);
    expect(delivered).toHaveBeenCalledOnce();
    expect(session.specInbox).toEqual([]);
  });
});

describe("Work Owner items", () => {
  const item = (kind: SpecChatItemKind, text: string = kind): SpecChatItem => ({ kind, text });

  it("orders decisions, then questions, then gate requests, then notes and agent messages, each in arrival order", () => {
    const inbox: SpecChatItem[] = [];
    for (const entry of [
      item("agent-message"),
      item("gate-request", "gate 1"),
      item("factory-note"),
      item("build-question"),
      item("gate-request", "gate 2"),
      item("decision"),
    ])
      queueSpecItem(inbox, entry);
    expect(inbox.map((entry) => entry.text)).toEqual([
      "decision",
      "build-question",
      "gate 1",
      "gate 2",
      "agent-message",
      "factory-note",
    ]);
  });

  it("drops only a gate request whose check is false or throws", () => {
    expect(stillCurrent(item("factory-note"))).toBe(true);
    expect(stillCurrent({ ...item("gate-request"), current: () => true })).toBe(true);
    expect(stillCurrent({ ...item("gate-request"), current: () => false })).toBe(false);
    expect(
      stillCurrent({
        ...item("gate-request"),
        current: () => {
          throw new Error("gone");
        },
      }),
    ).toBe(false);
  });
});
