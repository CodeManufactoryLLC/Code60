import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PROMPT_TEMPLATES, type MailAddress } from "../../bridge/index.js";
import type { Orchestrator, RunView } from "../../core/index.js";
import {
  type ChatMail,
  type ChatSession,
  ConversationCoordinator,
} from "../conversation-coordinator.js";
import type { ConversationSchedules } from "../conversation-schedules.js";
import { HostPlans, type HostPlansPorts } from "../host-plans.js";
import { HostReviews, type HostReviewsPorts } from "../host-reviews.js";
import { chatMailAddresses } from "../mailbox-chat-receiver.js";
import { type MailboxStore, openMailboxStore } from "../mailbox-store.js";
import { PlanStore } from "../plans.js";
import { ReviewStore } from "../reviews.js";
import { MAIL_UPGRADE_FORMAT, MailUpgrade, migratedKey } from "./upgrade.js";

/**
 * The one-time upgrade of saved waiting work (REQ-4.2) and the plan and feedback routes over the
 * lasting mailbox (REQ-3.4): a real mailbox file, real plan and review stores, and chats as the
 * routes see them. A restart closes and reopens all of them.
 */

const draft = {
  requestId: "first",
  title: "Build",
  description: "A small change",
  tasks: [{ text: "Implement" }, { text: "Verify" }],
};

const roots: string[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function folder() {
  const root = await mkdtemp(join(tmpdir(), "code60-mail-upgrade-"));
  roots.push(root);
  return {
    root,
    mailbox: join(root, "mailbox.sqlite"),
    upgrade: join(root, "mail-upgrade.json"),
    plans: join(root, "chat"),
    reviews: join(root, "reviews"),
  };
}

type Paths = Awaited<ReturnType<typeof folder>>;

/** A review of one worker's change with one pending feedback batch, as the person submits it. */
async function pendingFeedback(store: ReviewStore, chatId: string) {
  const review = await store.create(chatId, 1, "Validation task");
  await store.addWorker(review.id, "worker-a", "Validation");
  const file = {
    path: "a.ts",
    oldPath: "a.ts",
    status: "modified" as const,
    original: "before\n",
    modified: "after\n",
    fingerprint: "after",
  };
  await store.capture(review.id, [{ runId: "worker-a", files: [file] }]);
  const revisionId = store.get(review.id).revisions[0]?.id ?? "";
  await store.requestRevision(review.id, revisionId, "Rename the helper.");
  return review;
}

/** One start of Code60: the mailbox, a chat's plans and the project's reviews, opened again. */
async function start(
  paths: Paths,
  chatId: string,
  options: { upgrade?: MailUpgrade; plansLater?: boolean } = {},
) {
  const box: MailboxStore = openMailboxStore(paths.mailbox, { exists: () => true });
  box.recover();
  cleanups.push(() => box.close());
  const plans = await PlanStore.open(paths.plans, chatId);
  cleanups.push(() => plans.stopTiming());
  const reviews = await ReviewStore.open(paths.reviews, "/project", { keepWaiting: true });
  const session = {
    run: { id: chatId },
    spec: undefined,
    plans: options.plansLater ? undefined : plans,
    chatDirectory: paths.plans,
    restored: options.plansLater === true,
    revoked: false,
    planScope: undefined,
    workerScope: 1,
    tasks: [],
    chat: undefined,
    schedules: undefined,
    reviewTask: undefined,
  } as unknown as ChatSession;
  const state = {
    conversations: {
      sessions: [session],
      pause: vi.fn(),
      resume: vi.fn(),
      scheduleUpdates: vi.fn(),
      assertCurrent: vi.fn(),
    },
    workspace: undefined,
    warnings: [] as string[],
    reviews,
  };
  const owner = { closed: false, state };
  const projects = {
    current: owner,
    scope: owner,
    all: () => [owner],
    run: (_owner: unknown, operation: () => unknown) => operation(),
    assertCurrent: () => {},
    callerScope: () => owner,
  };
  let tail: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = tail.then(operation);
    tail = result.catch(() => {});
    return result;
  };
  const mail = {
    post: (post: Parameters<MailboxStore["insert"]>[0]) => box.insert(post),
    list: (address: MailAddress, states?: Parameters<MailboxStore["list"]>[1]) =>
      box.list(address, states),
    settle: (target: string | { from: string; key: string }) => {
      box.settle(target);
    },
  };
  const upgrade = options.upgrade ?? new MailUpgrade(paths.upgrade);
  const common = {
    projects,
    closing: () => false,
    exclusive,
    mail: () => mail,
    upgrade,
    activePrompts: () => DEFAULT_PROMPT_TEMPLATES,
    changed: () => {},
  };
  const planning = new HostPlans({
    ...common,
    relay: { owns: () => false },
    chatOwner: () => owner,
    openPlanStore: (root: string, id: string) => PlanStore.open(root, id),
    scheduleFeedback: () => {},
  } as unknown as HostPlansPorts);
  const reviewing = new HostReviews(common as unknown as HostReviewsPorts);
  /** Runs both routes' passes and waits until nothing more is queued. */
  const pass = async () => {
    planning.schedulePlans();
    reviewing.scheduleFeedback();
    for (let previous: unknown; previous !== tail; ) {
      previous = tail;
      await tail;
    }
  };
  const address = `chat:${chatId}` as const;
  /** Takes the chat's waiting mail into a turn, as the mailbox does when the chat is free. */
  const take = () => box.takeBatch(address);
  return { box, plans, reviews, session, state, planning, reviewing, pass, take, address };
}

/** Every message Code60 posted to the chat, in any state. */
const posted = (box: MailboxStore, address: MailAddress) =>
  box.list(address).filter((row) => row.from === "code60");

describe("MailUpgrade", () => {
  it("records each upgraded store once in a stamped file and reads it back", async () => {
    const paths = await folder();
    const first = new MailUpgrade(paths.upgrade);
    expect(await first.done("plans:a")).toBe(false);
    await first.record("plans:a");
    await first.record("plans:a");
    const saved = JSON.parse(await readFile(paths.upgrade, "utf8"));
    expect(saved.format).toBe(MAIL_UPGRADE_FORMAT);
    expect(Object.keys(saved.stores)).toEqual(["plans:a"]);
    const second = new MailUpgrade(paths.upgrade);
    expect(await second.done("plans:a")).toBe(true);
    expect(await second.done("plans:b")).toBe(false);
  });

  it("upgrades nothing and leaves a record a newer Code60 wrote unchanged (VER-4.2.1)", async () => {
    const paths = await folder();
    const newer = `${JSON.stringify({ format: MAIL_UPGRADE_FORMAT + 1, stores: {} })}\n`;
    await writeFile(paths.upgrade, newer, { mode: 0o600 });
    const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const upgrade = new MailUpgrade(paths.upgrade);
    expect(await upgrade.done("plans:a")).toBe(true);
    await upgrade.record("plans:a");
    expect(await readFile(paths.upgrade, "utf8")).toBe(newer);
    expect(String(warn.mock.calls[0]?.[0])).toContain("newer version of Code60");
    warn.mockRestore();
  });
});

describe("the one-time upgrade of saved waiting work (REQ-4.2)", () => {
  it("posts an accepted plan an older Code60 saved, once, under its migrated key", async () => {
    const paths = await folder();
    const chatId = randomUUID();
    const older = await PlanStore.open(paths.plans, chatId);
    const plan = await older.create(draft, null);
    await older.action({ type: "accept", chatId, planId: plan.id, revision: 1 });
    const revision = older.get(plan.id).revision;
    older.stopTiming();

    const first = await start(paths, chatId);
    expect(first.plans.get(plan.id).state).toBe("queued");
    await first.pass();
    const rows = posted(first.box, first.address);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      key: migratedKey("plan.accepted", `${plan.id}:${revision}`),
      kind: "request",
      state: "waiting",
    });
    expect(rows[0]?.text).toContain(plan.id);
    // More passes in the same start post nothing new.
    await first.pass();
    expect(posted(first.box, first.address)).toHaveLength(1);

    // The mailbox carries it into a turn: the plan runs, and stays running once delivered.
    const batch = first.take();
    await first.pass();
    expect(first.plans.get(plan.id).state).toBe("running");
    first.box.markDelivered(batch?.id ?? "");
    await first.pass();
    expect(first.plans.get(plan.id).state).toBe("running");
    for (const cleanup of cleanups.splice(0)) cleanup();

    // A second start posts nothing: the store is recorded, and the plan is no longer queued.
    const second = await start(paths, chatId);
    await second.pass();
    expect(posted(second.box, second.address)).toHaveLength(1);
  });

  it("posts queued review feedback once and follows it to delivered", async () => {
    const paths = await folder();
    const chatId = randomUUID();
    const older = await ReviewStore.open(paths.reviews, "/project");
    const review = await pendingFeedback(older, chatId);
    const batchId = older.get(review.id).submissions[0]?.id ?? "";

    const first = await start(paths, chatId);
    expect(first.reviews.get(review.id).submissions[0]?.state).toBe("pending");
    await first.pass();
    const rows = posted(first.box, first.address);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.key).toBe(migratedKey("review.feedback", `${review.id}:${batchId}`));
    expect(rows[0]?.text).toContain("Rename the helper.");

    const batch = first.take();
    await first.pass();
    expect(first.reviews.get(review.id).submissions[0]?.state).toBe("delivering");
    expect(first.session.reviewTask?.reviewId).toBe(review.id);
    first.box.markDelivered(batch?.id ?? "");
    await first.pass();
    const delivered = first.reviews.get(review.id);
    expect(delivered.submissions[0]).toMatchObject({ state: "delivered", deliveredChatId: chatId });
    expect(delivered.comments.every((comment) => comment.state === "sent")).toBe(true);
    for (const cleanup of cleanups.splice(0)) cleanup();

    const second = await start(paths, chatId);
    await second.pass();
    expect(posted(second.box, second.address)).toHaveLength(1);
  });

  it("sends nothing twice when the upgrade record was lost: the key gives the open message back", async () => {
    const paths = await folder();
    const chatId = randomUUID();
    const older = await PlanStore.open(paths.plans, chatId);
    const plan = await older.create(draft, null);
    await older.action({ type: "accept", chatId, planId: plan.id, revision: 1 });
    older.stopTiming();
    const first = await start(paths, chatId, { upgrade: new MailUpgrade(undefined) });
    await first.pass();
    for (const cleanup of cleanups.splice(0)) cleanup();
    // The record is gone (kept in memory only): the second start tries again, and gets the same row.
    const second = await start(paths, chatId, { upgrade: new MailUpgrade(undefined) });
    await second.pass();
    const rows = posted(second.box, second.address);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.state).toBe("waiting");
  });
});

describe("plans and feedback in the lasting mailbox (REQ-3.4)", () => {
  it("delivers an accepted plan that waited across a restart, without posting it again", async () => {
    const paths = await folder();
    const chatId = randomUUID();
    const first = await start(paths, chatId);
    await first.pass();
    const plan = await first.plans.create(draft, null);
    await first.plans.action({ type: "accept", chatId, planId: plan.id, revision: 1 });
    await first.pass();
    const rows = posted(first.box, first.address);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.key).toMatch(/^plan:/);
    // The turn that carried it was cut short by the restart.
    first.take();
    for (const cleanup of cleanups.splice(0)) cleanup();

    const second = await start(paths, chatId);
    expect(second.plans.get(plan.id).state).toBe("queued");
    await second.pass();
    const waiting = posted(second.box, second.address);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ state: "waiting", repeat: true });
    second.take();
    await second.pass();
    expect(second.plans.get(plan.id).state).toBe("running");
    expect(second.session.planScope).toBe(second.session.workerScope);
  });

  it("fails the plan when the mailbox passed its acceptance on, and posts afresh on resume", async () => {
    const paths = await folder();
    const chatId = randomUUID();
    const first = await start(paths, chatId);
    await first.pass();
    const plan = await first.plans.create(draft, null);
    await first.plans.action({ type: "accept", chatId, planId: plan.id, revision: 1 });
    await first.pass();
    const [row] = posted(first.box, first.address);
    first.box.escalate(row?.id ?? "", "person");
    await first.pass();
    const failed = first.plans.get(plan.id);
    expect(failed.state).toBe("failed");
    expect(failed.error).toContain("could not be delivered");
    expect(first.box.get(row?.id ?? "")?.state).toBe("settled");
    await first.plans.action({
      type: "resume",
      chatId,
      planId: plan.id,
      revision: failed.revision,
    });
    await first.pass();
    expect(
      posted(first.box, first.address).filter((entry) => entry.state === "waiting"),
    ).toHaveLength(1);
  });

  it("runs the turn that carries an accepted plan under the plan's task", async () => {
    const paths = await folder();
    const chatId = randomUUID();
    const first = await start(paths, chatId);
    await first.pass();
    const plan = await first.plans.create(draft, null);
    first.session.tasks.push({ id: "task-1", planIds: [plan.id] } as never);
    await first.plans.action({ type: "accept", chatId, planId: plan.id, revision: 1 });
    await first.pass();
    first.take();
    // The mailbox is sending the batch: the pass names the plan's task for that turn.
    first.session.updatesDelivering = true;
    await first.pass();
    expect(first.session.mailTask).toBe("task-1");
  });

  it("keeps a running plan's acceptance when its turn did not go, so it is sent again", async () => {
    const paths = await folder();
    const chatId = randomUUID();
    const first = await start(paths, chatId);
    await first.pass();
    const plan = await first.plans.create(draft, null);
    await first.plans.action({ type: "accept", chatId, planId: plan.id, revision: 1 });
    await first.pass();
    const batch = first.take();
    await first.pass();
    expect(first.plans.get(plan.id).state).toBe("running");
    first.box.returnBatch(batch?.id ?? "", "The receiver did not start the turn");
    await first.pass();
    expect(posted(first.box, first.address).map((row) => row.state)).toEqual(["waiting"]);
    expect(first.plans.get(plan.id).state).toBe("running");
  });

  it("withdraws the acceptance as soon as the person dismisses a paused plan", async () => {
    const paths = await folder();
    const chatId = randomUUID();
    const first = await start(paths, chatId);
    await first.pass();
    const plan = await first.plans.create(draft, null);
    await first.plans.action({ type: "accept", chatId, planId: plan.id, revision: 1 });
    await first.pass();
    const paused = await first.plans.mutate(plan.id, (current) => {
      current.state = "paused";
    });
    await first.plans.action({
      type: "dismiss",
      chatId,
      planId: plan.id,
      revision: paused.revision,
    });
    await first.pass();
    expect(posted(first.box, first.address).map((row) => row.state)).toEqual(["settled"]);
  });

  it("loads a saved chat's plans to upgrade them before its history is read", async () => {
    const paths = await folder();
    const chatId = randomUUID();
    const older = await PlanStore.open(paths.plans, chatId);
    const plan = await older.create(draft, null);
    await older.action({ type: "accept", chatId, planId: plan.id, revision: 1 });
    older.stopTiming();
    const first = await start(paths, chatId, { plansLater: true });
    await first.pass();
    expect(first.session.plans).toBeUndefined();
    expect(posted(first.box, first.address)).toHaveLength(1);
    // The mailbox takes the chat up for it, and its history loads the plans for that turn.
    first.take();
    first.session.plans = first.plans;
    expect(() => first.planning.assertPlanWork(first.session)).not.toThrow();
    await first.pass();
    expect(first.plans.get(plan.id).state).toBe("running");
  });

  it("fails feedback the mailbox will never take, with the reason", async () => {
    const paths = await folder();
    const chatId = randomUUID();
    const first = await start(paths, chatId);
    const review = await pendingFeedback(first.reviews, chatId);
    vi.spyOn(first.reviews, "feedback").mockResolvedValue("y".repeat(40_000));
    await first.pass();
    const batch = first.reviews.get(review.id).submissions[0];
    expect(batch?.state).toBe("failed");
    expect(batch?.error).toContain("too large");
    expect(posted(first.box, first.address)).toHaveLength(0);
  });

  it("withdraws a plan's waiting acceptance once the plan is dismissed", async () => {
    const paths = await folder();
    const chatId = randomUUID();
    const first = await start(paths, chatId);
    await first.pass();
    const plan = await first.plans.create(draft, null);
    await first.plans.action({ type: "accept", chatId, planId: plan.id, revision: 1 });
    await first.pass();
    await first.plans.mutate(plan.id, (current) => {
      current.state = "paused";
    });
    await first.pass();
    expect(posted(first.box, first.address).map((row) => row.state)).toEqual(["settled"]);
  });
});

describe("schedule runs saved as waiting (REQ-4.2)", () => {
  /** A scheduler that holds one run from before the upgrade until it hears the run went. */
  function heldRun() {
    const delivery = {
      text: "A schedule run came due.",
      inbox: {
        runs: [{ scheduleId: "sched-0000abcd", dueAt: "2026-12-19T02:00:00.000Z", merged: 1 }],
        notices: [],
        held: false,
      },
    };
    const hub = {
      due: true,
      held: false,
      list: [],
      take: vi.fn(async () => (hub.due ? delivery : undefined)),
      delivered: vi.fn(async () => {
        hub.due = false;
      }),
      pendingNotices: () => undefined,
      hold: vi.fn(),
    };
    return hub;
  }

  /** One start: the route that posts schedule runs, over the mailbox file. */
  function routeStart(path: string, hub: ReturnType<typeof heldRun>) {
    const box = openMailboxStore(path, { exists: () => true });
    box.recover();
    cleanups.push(() => box.close());
    const chat = { id: "chat", status: "idle", stopping: false } as RunView;
    const mail: ChatMail = {
      due: () => false,
      kick: () => {},
      closed: () => {},
      post: (post) => box.insert(post),
      open: (session) =>
        chatMailAddresses(session).flatMap((address) => box.list(address, ["waiting", "in_turn"])),
      list: (address, states) => box.list(address, states),
      settle: (target) => {
        box.settle(target);
      },
    };
    const coordinator = new ConversationCoordinator({
      directory: () => "/project",
      view: () => undefined,
      closing: () => false,
      changed: vi.fn(),
      formatUpdates: JSON.stringify,
      deliver: vi.fn(() => Promise.resolve(true)),
      mail: () => mail,
    });
    cleanups.push(() => coordinator.stop());
    coordinator.current.chat = { runs: () => [chat] } as Orchestrator;
    coordinator.bindSchedules(coordinator.current, hub as unknown as ConversationSchedules);
    return { box, coordinator, session: coordinator.current };
  }

  it("delivers a run the scheduler held from before the upgrade once, and not after a second start", async () => {
    vi.useFakeTimers();
    try {
      const paths = await folder();
      const hub = heldRun();
      const first = routeStart(paths.mailbox, hub);
      // The upgrade pass of the same start posts nothing for schedule runs: the route does.
      const upgrade = await start(paths, "chat", { upgrade: new MailUpgrade(undefined) });
      upgrade.session.schedules = hub as unknown as ConversationSchedules;
      await upgrade.pass();
      first.coordinator.scheduleUpdates();
      await vi.advanceTimersByTimeAsync(50);
      const rows = first.box.list("chat:chat");
      expect(rows.map((row) => [row.key?.split(":")[0], row.state])).toEqual([
        ["schedule", "waiting"],
      ]);
      const batch = first.box.takeBatch("chat:chat");
      first.box.markDelivered(batch?.id ?? "");
      first.coordinator.scheduleUpdates();
      await vi.advanceTimersByTimeAsync(50);
      expect(hub.delivered).toHaveBeenCalledOnce();
      for (const cleanup of cleanups.splice(0)) cleanup();

      // A second start, even with a scheduler that had not heard the run went, posts nothing.
      hub.due = true;
      const second = routeStart(paths.mailbox, hub);
      second.coordinator.scheduleUpdates();
      await vi.advanceTimersByTimeAsync(50);
      expect(second.box.list("chat:chat").map((row) => row.state)).toEqual(["delivered"]);
      expect(hub.delivered).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
