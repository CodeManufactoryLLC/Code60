import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Orchestrator, RunEvent, RunView } from "../core/index.js";
import {
  type ChatMail,
  type ChatSession,
  ConversationCoordinator,
  type Worker,
} from "./conversation-coordinator.js";
import type { ConversationSchedules, ScheduleDelivery } from "./conversation-schedules.js";
import { HeldMail } from "./mail/held-mail.js";
import { agentMailKey, BRIEF_MAIL, withdrawnWhenSpent } from "./mail/post.js";
import { chatMailAddresses } from "./mailbox-chat-receiver.js";
import { type MailboxStore, openMailboxStore } from "./mailbox-store.js";
import { sqliteAvailable } from "./projects.js";
import { captureTask } from "./task-context.js";

let root: string;
let stores: MailboxStore[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "code60-coordinator-mail-"));
});
afterEach(() => {
  // A test's refusing mailbox or silenced warnings must not reach the next one.
  vi.restoreAllMocks();
  for (const store of stores) store.close();
  stores = [];
  rmSync(root, { recursive: true, force: true });
});

/**
 * The chats' mail on a real mailbox store (Agent Comms Part 3): what the coordinator posts is
 * what is stored. Delivery itself is the Mailbox's (`mailbox-chat-receiver.test.ts`).
 */
function storeMail() {
  const store = openMailboxStore(join(root, `${randomUUID()}.sqlite`), { exists: () => true });
  stores.push(store);
  const mail: ChatMail = {
    asked: () => false,
    due: () => false,
    kick: () => {},
    closed: () => {},
    post: (post) => store.insert(post),
    open: (session) =>
      chatMailAddresses(session).flatMap((address) => store.list(address, ["waiting", "in_turn"])),
    list: (address, states) => store.list(address, states),
    settle: (target) => {
      store.settle(target);
    },
  };
  /** Marks every waiting message of the chat delivered, as a turn that carried them ending does. */
  const deliverAll = (session: ChatSession) => {
    for (const address of chatMailAddresses(session)) {
      const batch = store.takeBatch(address);
      if (batch) store.markDelivered(batch.id);
    }
  };
  return { store, mail, deliverAll };
}

/** The chat's open mail, as stored: sender, receiver, kind, trust, key and text. */
function posts(mail: ChatMail, session: ChatSession) {
  return mail.open(session).map(({ from, to, kind, trust, key, text }) => ({
    from,
    to,
    kind,
    trust,
    key,
    text,
  }));
}

function harness(more: { heldUntil?: () => number | undefined } = {}) {
  const m = storeMail();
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
    ...more,
    view: (id) => (id === "worker" || id === "other" ? worker : undefined),
    closing: () => false,
    changed: vi.fn(),
    formatUpdates: JSON.stringify,
    deliver,
    mail: () => m.mail,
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
    ...m,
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
  const m = storeMail();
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
    mail: () => m.mail,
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
    ...m,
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
  it("lets the tasks an ended worker owned go once per run, however many final statuses follow", () => {
    const m = storeMail();
    const view = { id: "worker", status: "running", turns: 1, stopping: false } as RunView;
    const workerEnded = vi.fn();
    const coordinator = new ConversationCoordinator({
      directory: () => "/project",
      view: (id) => (id === "worker" ? view : undefined),
      closing: () => false,
      changed: vi.fn(),
      formatUpdates: JSON.stringify,
      deliver: vi.fn(() => Promise.resolve(true)),
      openReview: () => true,
      mail: () => m.mail,
      workerEnded,
    });
    const session = coordinator.current;
    session.chat = { runs: () => [] } as unknown as Orchestrator;
    coordinator.register("worker", session, "/project", "codex");
    const status = (value: "idle" | "running" | "interrupted" | "failed") =>
      coordinator.trackWorker({ type: "status", runId: "worker", at: "2026-01-01", status: value });
    status("idle");
    expect(workerEnded).not.toHaveBeenCalled();
    status("interrupted");
    status("failed");
    status("failed");
    expect(workerEnded).toHaveBeenCalledTimes(1);
    expect(workerEnded).toHaveBeenCalledWith(session, "worker");
    // An open review keeps the ended worker, so a resume gets the same entry back.
    const kept = coordinator.workers.get("worker");
    expect(kept).toBeDefined();
    const resume = () => {
      coordinator.reinstate("worker", { ...(kept as NonNullable<typeof kept>) });
      coordinator.resumed("worker");
    };
    resume();
    status("running");
    status("failed");
    expect(workerEnded).toHaveBeenCalledTimes(2);
    // A resume whose run ends before any active status still releases what it owned.
    resume();
    status("interrupted");
    expect(workerEnded).toHaveBeenCalledTimes(3);
    // Any path that runs it again, with or without reinstate, counts as a new run.
    status("running");
    status("failed");
    expect(workerEnded).toHaveBeenCalledTimes(4);
  });

  it("records the provider a new worker fell back to, and ignores a worker it does not know", () => {
    const h = harness();
    expect(h.coordinator.workers.get("worker")?.provider).toBe("claude");
    h.coordinator.providerChanged("worker", "codex");
    expect(h.coordinator.workers.get("worker")).toMatchObject({
      provider: "codex",
      directory: "/project",
      generation: h.session.chatGeneration,
    });
    h.coordinator.providerChanged("missing", "droid");
    expect(h.coordinator.workers.has("missing")).toBe(false);
  });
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
    // The rewound chat's waiting worker results are withdrawn from its mailbox.
    expect(posts(h.mail, h.session)).toEqual([]);
    expect(h.session.dispatches.size).toBe(0);
    expect(h.session.workerScope).not.toBe(originalScope);
    h.end();
    expect(posts(h.mail, h.session)).toEqual([]);
    h.coordinator.stop();
  });
  it("keeps a failed worker until its terminal event reaches the chat", () => {
    const h = ended();
    // The view advances before the event log append lets subscribers see the failure.
    h.view.status = "failed";
    h.coordinator.releaseEnded();
    h.coordinator.trackWorker({
      type: "status",
      runId: "worker",
      at: "2026-01-01",
      status: "failed",
      reason: "Verifier unavailable",
    });
    expect(posts(h.mail, h.session)).toMatchObject([
      { key: "worker:worker:1:failed", text: expect.stringContaining("Verifier unavailable") },
    ]);
    h.deliverAll(h.session);
    h.coordinator.releaseEnded();
    expect(h.coordinator.workers.has("worker")).toBe(false);
    h.coordinator.stop();
  });

  it("releases an ended worker once nothing refers to it, and rebuilds it from the saved task", async () => {
    vi.useFakeTimers();
    const h = ended();
    // Keep case: its update still waits in the chat's mailbox.
    h.finish();
    expect(posts(h.mail, h.session).map((post) => post.key)).toEqual(["worker:worker:1:finished"]);
    h.coordinator.releaseEnded();
    expect(h.coordinator.workers.has("worker")).toBe(true);
    // Release case: once the update is delivered nothing needs the registration.
    h.deliverAll(h.session);
    h.coordinator.releaseEnded();
    expect(posts(h.mail, h.session)).toEqual([]);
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
    expect(posts(h.mail, h.session).map((post) => post.key)).toEqual(["worker:worker:2:finished"]);
    h.coordinator.stop();
  });
  it("withdraws a worker's waiting result once its chat has read or acted on it", () => {
    vi.useFakeTimers();
    const h = ended();
    h.finish();
    expect(posts(h.mail, h.session)).toHaveLength(1);
    h.coordinator.heard(h.session, "another");
    expect(posts(h.mail, h.session)).toHaveLength(1);
    h.coordinator.heard(h.session, "worker");
    expect(posts(h.mail, h.session)).toEqual([]);
    // One already in a turn stays: that turn is carrying it.
    const again = ended();
    again.finish();
    const [row] = again.mail.open(again.session);
    expect(again.store.takeBatch(row?.to as never)).toBeDefined();
    again.coordinator.heard(again.session, "worker");
    expect(again.mail.open(again.session).map(({ state }) => state)).toEqual(["in_turn"]);
  });

  it("gives a chat loaded from its file the workers its tasks record", () => {
    vi.useFakeTimers();
    const h = ended();
    h.finish();
    // After a restart the tasks come from the saved file, and no worker is registered.
    const loaded = h.coordinator.create();
    loaded.tasks = structuredClone(h.session.tasks);
    expect(() => h.coordinator.ownedWorker("worker", loaded)).toThrow("No worker with this ID");
    h.coordinator.forgetWorkers(h.session);
    h.coordinator.adopt(loaded);
    expect(h.coordinator.ownedWorker("worker", loaded)).toMatchObject({
      taskId: h.task.id,
      generation: loaded.chatGeneration,
      directory: "/project",
      label: "builder",
    });
    expect(h.coordinator.ownedWorkerIds(loaded, "/project")).toEqual(["worker"]);
    // A worker the chat retired stays retired, and a task of no project grants nothing.
    const other = h.coordinator.create();
    other.tasks = structuredClone(h.session.tasks);
    other.retiredWorkers.add("worker");
    h.coordinator.adopt(other);
    const none = h.coordinator.create();
    none.tasks = structuredClone(h.session.tasks).map((task) => ({ ...task, project: null }));
    h.coordinator.adopt(none);
    for (const session of [other, none])
      expect(() => h.coordinator.ownedWorker("worker", session)).toThrow("No worker with this ID");
  });

  it("keeps an ended worker registered while a queued update or an open review needs it", () => {
    const h = ended();
    h.finish();
    h.coordinator.releaseEnded();
    expect(h.coordinator.workers.has("worker")).toBe(true);
    h.deliverAll(h.session);
    h.review = true;
    h.coordinator.releaseEnded();
    expect(h.coordinator.workers.has("worker")).toBe(true);
    h.review = false;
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
    h.deliverAll(h.session);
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
    expect(() => h.coordinator.assertCapacity(h.session, 1, "dispatch")).toThrow(
      "slots are in use",
    );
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
});

describe.skipIf(!sqliteAvailable())("project chat mail", () => {
  /** Schedules with one due run, handed out until the scheduler hears it went. */
  function schedules(session: ChatSession, coordinator: ConversationCoordinator) {
    const delivery: ScheduleDelivery = {
      text: "A schedule run came due.",
      inbox: {
        runs: [{ scheduleId: "sched-0000000a", dueAt: "2026-12-19T02:00:00.000Z" }] as never,
        notices: [],
        held: false,
      },
    };
    const fake = {
      due: true,
      held: false,
      list: [],
      take: vi.fn(async () => (fake.due ? delivery : undefined)),
      delivered: vi.fn(async () => {
        fake.due = false;
      }),
      pendingNotices: () => undefined,
      hold: vi.fn(),
    };
    coordinator.bindSchedules(session, fake as unknown as ConversationSchedules);
    return { fake, delivery };
  }

  it("posts each worker result to chat:<runId> as data from code60, rendered as before, once", () => {
    const h = harness();
    h.end();
    const [post] = posts(h.mail, h.session);
    expect(post).toEqual({
      from: "code60",
      to: "chat:chat",
      kind: "result",
      trust: "data",
      key: "worker:worker:1:idle",
      text: JSON.stringify([
        {
          runId: "worker",
          provider: "claude",
          status: "idle",
          turn: 1,
          excerpt: "",
        },
      ]),
    });
    // The same turn's result again gives the first message back.
    h.coordinator.trackWorker({
      type: "status",
      runId: "worker",
      at: "2026-01-01",
      status: "finished",
      reason: "the agent exited while idle",
    });
    expect(posts(h.mail, h.session).map((entry) => entry.key)).toEqual([
      "worker:worker:1:idle",
      "worker:worker:1:finished",
    ]);
    h.coordinator.stop();
  });

  it("posts a Work Owner's worker results to its own chat", () => {
    const h = harness();
    h.session.campaign = { id: randomUUID() };
    h.end();
    expect(posts(h.mail, h.session).map((post) => post.to)).toEqual(["chat:chat"]);
    h.coordinator.stop();
  });

  it("posts a stall notice to the chat's mailbox, once per kind and turn", () => {
    let now = 0;
    let check: (() => void) | undefined;
    const m = storeMail();
    const worker = { id: "worker", status: "running", turns: 0, stopping: false } as RunView;
    const coordinator = new ConversationCoordinator({
      directory: () => "/project",
      view: () => worker,
      closing: () => false,
      changed: vi.fn(),
      formatUpdates: JSON.stringify,
      deliver: vi.fn(() => Promise.resolve(true)),
      mail: () => m.mail,
      timerClock: {
        now: () => now,
        schedule: (run) => {
          check = run;
          return () => {
            check = undefined;
          };
        },
      },
    });
    const session = coordinator.current;
    session.chat = { runs: () => [{ id: "chat", status: "idle" } as RunView] } as Orchestrator;
    coordinator.register("worker", session, "/project", "claude");
    coordinator.trackWorker({
      type: "prompt",
      runId: "worker",
      at: "now",
      turn: 1,
      text: "Build",
    } as RunEvent);
    now = 11 * 60_000;
    check?.();
    expect(posts(m.mail, session)).toEqual([
      expect.objectContaining({
        to: "chat:chat",
        kind: "notice",
        trust: "data",
        key: "worker:worker:1:stall-silent",
        text: expect.stringContaining('"stall":{"kind":"silent"'),
      }),
    ]);
    coordinator.stop();
  });

  it("hands due schedule runs to the mailbox and tells the scheduler once they were delivered", async () => {
    vi.useFakeTimers();
    const h = harness();
    const s = schedules(h.session, h.coordinator);
    // The chat is busy: the runs are handed over, and wait in the mailbox for its turn.
    h.chat.status = "running";
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(posts(h.mail, h.session)).toEqual([
      {
        from: "code60",
        to: "chat:chat",
        kind: "request",
        trust: "act",
        key: expect.stringMatching(/^schedule:[0-9a-f]{16}:0000000a$/),
        text: "A schedule run came due.",
      },
    ]);
    // Still with the scheduler: runs coming due meanwhile merge there, and are not taken again.
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(s.fake.take).toHaveBeenCalledOnce();
    expect(s.fake.delivered).not.toHaveBeenCalled();
    h.deliverAll(h.session);
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(s.fake.delivered).toHaveBeenCalledExactlyOnceWith(s.delivery);
    expect(h.deliver).not.toHaveBeenCalled();
    h.coordinator.stop();
  });

  it("recognizes the active schedule and never reposts an escalated occurrence", async () => {
    vi.useFakeTimers();
    const h = harness();
    const { delivery } = schedules(h.session, h.coordinator);
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.session.schedules?.currentDelivery?.()).toBeUndefined();
    const batch = h.store.takeBatch("chat:chat");
    expect(h.session.schedules?.currentDelivery?.()).toEqual(delivery);
    h.store.escalate(batch!.rows[0]!.id, "person");
    for (let pass = 0; pass < 2; pass++) {
      h.coordinator.scheduleUpdates();
      await vi.advanceTimersByTimeAsync(50);
      expect(h.session.schedules?.currentDelivery?.()).toBeUndefined();
      expect(h.store.list("chat:chat").map((row) => row.state)).toEqual(["escalated"]);
    }
    delivery.inbox.runs[0]!.merged = 1;
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.store.list("chat:chat").map((row) => row.state)).toEqual(["escalated", "waiting"]);
    h.coordinator.stop();
  });

  it("finds runs delivered before a restart by their key instead of posting them again", async () => {
    vi.useFakeTimers();
    const h = harness();
    const s = schedules(h.session, h.coordinator);
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    h.deliverAll(h.session);
    // A new process: same store and scheduler, no memory of the post.
    const again = new ConversationCoordinator({
      directory: () => "/project",
      view: () => undefined,
      closing: () => false,
      changed: vi.fn(),
      formatUpdates: JSON.stringify,
      deliver: vi.fn(() => Promise.resolve(true)),
      mail: () => h.mail,
    });
    const session = again.current;
    session.chat = { runs: () => [h.chat] } as Orchestrator;
    again.bindSchedules(session, s.fake as unknown as ConversationSchedules);
    again.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(s.fake.delivered).toHaveBeenCalledExactlyOnceWith(s.delivery);
    expect(h.store.list("chat:chat").map((row) => row.state)).toEqual(["delivered"]);
    again.stop();
    h.coordinator.stop();
  });

  it("withdraws a waiting schedule run on Stop and when the chat is replaced", async () => {
    vi.useFakeTimers();
    const h = harness();
    const s = schedules(h.session, h.coordinator);
    h.chat.status = "running";
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(posts(h.mail, h.session)).toHaveLength(1);
    s.fake.held = true;
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(posts(h.mail, h.session)).toEqual([]);
    expect(s.fake.delivered).not.toHaveBeenCalled();
    s.fake.held = false;
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(posts(h.mail, h.session)).toHaveLength(1);
    // A restarted chat takes the schedules: the old chat's waiting run is withdrawn, not passed on.
    const closed = vi.spyOn(h.mail, "closed");
    const next = h.coordinator.replace(h.session, "/project");
    expect(closed).toHaveBeenCalledWith(h.session);
    expect(h.store.list("chat:chat").map((row) => row.state)).toEqual(["settled", "settled"]);
    next.chat = { runs: () => [{ id: "next", status: "idle" } as RunView] } as Orchestrator;
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.store.list("chat:next", ["waiting"])).toHaveLength(1);
    expect(s.fake.delivered).not.toHaveBeenCalled();
    h.coordinator.stop();
  });

  it("keeps a worker result the mailbox refused and posts it at the next pass", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const h = harness();
    vi.spyOn(h.mail, "post").mockImplementationOnce(() => {
      throw new Error("The mailbox has not started");
    });
    h.end();
    expect(posts(h.mail, h.session)).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      "Could not post a worker result yet: The mailbox has not started",
      expect.anything(),
    );
    expect(h.coordinator.hasPendingDelivery(h.session)).toBe(true);
    await vi.advanceTimersByTimeAsync(50);
    expect(posts(h.mail, h.session).map((post) => post.key)).toEqual(["worker:worker:1:idle"]);
    h.coordinator.stop();
  });

  it("keeps every refused worker result in memory past 256 without a held store (#1159)", async () => {
    vi.useFakeTimers();
    vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const m = storeMail();
    const coordinator = new ConversationCoordinator({
      directory: () => "/project",
      view: (id) => ({ id, status: "idle", turns: 1, stopping: false }) as unknown as RunView,
      closing: () => false,
      changed: vi.fn(),
      formatUpdates: JSON.stringify,
      deliver: vi.fn(() => Promise.resolve(true)),
      mail: () => m.mail,
    });
    const session = coordinator.current;
    session.chat = { runs: () => [{ id: "chat", status: "running" } as RunView] } as Orchestrator;
    const refuse = vi.spyOn(m.mail, "post").mockImplementation(() => {
      throw new Error("The mailbox has not started");
    });
    const ids = Array.from({ length: 300 }, (_, index) => `w${index}`);
    for (const id of ids) {
      coordinator.register(id, session, "/project", "claude");
      coordinator.trackWorker({
        type: "status",
        runId: id,
        at: "2026-01-01",
        status: "idle",
        reason: "turn 1 ended",
      });
    }
    refuse.mockRestore();
    await vi.advanceTimersByTimeAsync(50);
    expect(m.store.list("chat:chat", ["waiting"]).map((row) => row.key)).toEqual(
      ids.map((id) => `worker:${id}:1:idle`),
    );
    coordinator.stop();
  });

  it("drops no refused worker result, however many, and keeps them on disk past a restart (#1159)", async () => {
    vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const m = storeMail();
    const path = join(root, "held-mail.json");
    const held = new HeldMail(path);
    const view = (id: string) =>
      ({ id, status: "idle", turns: 1, stopping: false }) as unknown as RunView;
    const coordinator = new ConversationCoordinator({
      directory: () => "/project",
      view,
      closing: () => false,
      changed: vi.fn(),
      formatUpdates: JSON.stringify,
      deliver: vi.fn(() => Promise.resolve(true)),
      mail: () => m.mail,
      held: () => held,
    });
    const session = coordinator.current;
    session.chat = { runs: () => [{ id: "chat", status: "running" } as RunView] } as Orchestrator;
    // The mailbox is full the whole time 300 workers end.
    const refuse = vi.spyOn(m.mail, "post").mockImplementation(() => {
      throw new Error("The mailbox at chat:chat is full");
    });
    const ids = Array.from({ length: 300 }, (_, index) => `w${index}`);
    for (const id of ids) {
      coordinator.register(id, session, "/project", "claude");
      coordinator.trackWorker({
        type: "status",
        runId: id,
        at: "2026-01-01",
        status: "idle",
        reason: "turn 1 ended",
      });
    }
    coordinator.stop();
    await held.saved();
    // Code60 restarts: what was held is read back, every result in the order it ended.
    const again = new HeldMail(path);
    await again.load();
    expect(again.waiting("chat:chat").map((post) => post.key)).toEqual(
      ids.map((id) => `worker:${id}:1:idle`),
    );
    // Once the mailbox takes mail, all of them are posted, oldest first.
    refuse.mockRestore();
    again.flush("chat:chat", ({ route, key, text }) => {
      m.mail.post({ from: "code60", to: "chat:chat", kind: "result", trust: "data", text, key });
      return route === "worker.updates";
    });
    expect(m.store.list("chat:chat", ["waiting"]).map((row) => row.key)).toEqual(
      ids.map((id) => `worker:${id}:1:idle`),
    );
    expect(again.receivers()).toEqual([]);
    // The flush rewrites the file in the background: wait, so the test's folder is not removed
    // under the write.
    await again.saved();
  });

  it("runs a mail turn under the task of the oldest worker result it carries", async () => {
    const h = harness();
    const first = captureTask("First", 1, "/project");
    const second = captureTask("Second", 2, "/project");
    h.session.tasks.push(first, second);
    h.coordinator.register("a", h.session, "/project", "claude");
    (h.coordinator.workers.get("a") as Worker).taskId = second.id;
    h.coordinator.register("b", h.session, "/project", "claude");
    (h.coordinator.workers.get("b") as Worker).taskId = first.id;
    for (const runId of ["a", "b"])
      h.mail.post({
        from: "code60",
        to: "chat:chat",
        kind: "result",
        trust: "data",
        text: runId,
        key: `worker:${runId}:1:idle`,
      });
    h.store.takeBatch("chat:chat");
    h.session.chat = {
      runs: () => [h.chat],
      onEvent: () => () => {},
    } as unknown as Orchestrator;
    let during: string | undefined;
    const turn = await h.coordinator.deliverMail(h.session, async () => {
      during = h.session.mailTask;
      return true;
    });
    expect(turn.accepted).toBe(true);
    expect(during).toBe(second.id);
    expect(h.session.mailTask).toBeUndefined();
    h.coordinator.stop();
  });

  it("frees the chat for its mail only between turns, never while held", () => {
    const h = harness();
    expect(h.coordinator.mailFree(h.session)).toBe(true);
    for (const [hold, release] of [
      [() => (h.chat.status = "running"), () => (h.chat.status = "idle")],
      [() => (h.chat.modeChanging = true), () => (h.chat.modeChanging = false)],
      [() => (h.session.deliveryPending = true), () => (h.session.deliveryPending = false)],
      [() => h.coordinator.pause(h.session), () => h.coordinator.resume(h.session)],
    ] as const) {
      hold();
      expect(h.coordinator.mailFree(h.session)).toBe(false);
      release();
      expect(h.coordinator.mailFree(h.session)).toBe(true);
    }
    h.coordinator.stop();
  });

  it("holds automatic turns at the daily limit and tries them again once it is over", () => {
    vi.useFakeTimers({ now: 0 });
    let until: number | undefined = 60_000;
    const h = harness({ heldUntil: () => until });
    const tried = vi.spyOn(h.coordinator, "scheduleUpdates");
    expect(h.coordinator.mailFree(h.session)).toBe(false);
    expect(h.coordinator.mailFree(h.session)).toBe(false);
    until = undefined;
    vi.advanceTimersByTime(60_500);
    expect(tried).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(tried).toHaveBeenCalledOnce();
    expect(h.coordinator.mailFree(h.session)).toBe(true);
    h.coordinator.stop();
  });

  it("writes a brief the person asked for past the daily limit and an earlier Stop", () => {
    vi.useFakeTimers({ now: 0 });
    const h = harness({ heldUntil: () => 60_000 });
    h.mail.asked = () => true;
    h.coordinator.pause(h.session);
    expect(h.coordinator.mailFree(h.session)).toBe(true);
    h.mail.asked = () => false;
    expect(h.coordinator.mailFree(h.session)).toBe(false);
    h.coordinator.stop();
  });

  it("knows when the turns of the chat and its own workers began", () => {
    const h = harness();
    expect(h.coordinator.runningTurns(h.session)).toEqual([]);
    h.chat.turnStartedAt = "1970-01-01T00:00:01.000Z";
    h.worker.turnStartedAt = "1970-01-01T00:00:02.000Z";
    expect(h.coordinator.runningTurns(h.session)).toEqual([1_000, 2_000]);
    h.coordinator.stop();
  });

  it("counts open worker results for the chat, and keeps mail across a stop", () => {
    const h = harness();
    h.end();
    expect(h.coordinator.waitingUpdates(h.session)).toBe(1);
    h.coordinator.stop();
    // Mail outlives the process's own state: it is delivered after the next start.
    expect(h.coordinator.waitingUpdates(h.session)).toBe(1);
  });
});

describe("mail withdrawn when its conversation cannot take it", () => {
  const SPEC = "spec:01900000-0000-4000-8000-0000000000b1" as const;

  it("is a message between agents, whose record is offered again, and never other chat mail", () => {
    for (const route of ["agent.message", "agent.reply"] as const) {
      const key = agentMailKey(route, "m-1", { type: "relay" });
      expect(withdrawnWhenSpent({ from: "code60", to: "chat:run-1", key })).toBe(true);
      // Relay's own is not a Work Owner's, and another sender cannot claim the key.
      expect(withdrawnWhenSpent({ from: "code60", to: "relay", key })).toBe(false);
      expect(withdrawnWhenSpent({ from: "relay", to: "chat:run-1", key })).toBe(false);
    }
    const brief = { from: "code60", to: "chat:run-1", key: `${BRIEF_MAIL}1` } as const;
    expect(withdrawnWhenSpent(brief)).toBe(true);
    for (const key of ["worker:run-1:1:idle", "feedback:r:b", undefined])
      expect(
        withdrawnWhenSpent({ from: "code60", to: "chat:run-1", ...(key ? { key } : {}) }),
      ).toBe(false);
  });

  it("is anything an earlier Code60 left for a spec's chat", () => {
    expect(withdrawnWhenSpent({ from: "code60", to: SPEC, key: "decision:1" })).toBe(true);
    expect(withdrawnWhenSpent({ from: "relay", to: SPEC })).toBe(true);
  });
});

it("forgets a deleted chat for good, and keeps a chat to show", () => {
  const { coordinator, session } = harness();
  const other = coordinator.create();
  other.archived = true;
  coordinator.current = session;
  coordinator.forget(session);
  expect(coordinator.sessions).toEqual([other]);
  // No open chat is left, so a new one takes the deleted chat's place.
  expect(coordinator.current).not.toBe(session);
  expect(coordinator.sessions).toContain(coordinator.current);
  const before = coordinator.sessions.length;
  coordinator.forget(session);
  expect(coordinator.sessions).toHaveLength(before);
});
