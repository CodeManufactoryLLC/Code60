import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PROMPT_TEMPLATES, renderPrompt } from "../../bridge/index.js";
import { personActionSender } from "../../core/index.js";
import type { ChatSession } from "../conversation-coordinator.js";
import { HostPlans, type HostPlansPorts } from "../host-plans.js";
import { HostReviews, type HostReviewsPorts } from "../host-reviews.js";
import type { PlanStore } from "../plans.js";
import type { ReviewStore } from "../reviews.js";
import { InterimMailbox, sessionOwner } from "./interim-plans.js";

const RUN = "01900000-0000-4000-8000-0000000000b1";
const PLAN = "01900000-0000-4000-8000-0000000000c1";
const PROJECT = "/project";
const SPEC = "01900000-0000-4000-8000-0000000000a1";

type Sent = { text: string; origin: unknown; taskId: string | null | undefined };

/**
 * A project host with one chat: the parts of the application host plans and reviews read. Each
 * `sendTask` resolves with the next result in `results` (true: dispatched), or throws an Error.
 */
function host(options: { status?: string; results?: (boolean | Error | "never")[] } = {}) {
  const run = { id: RUN, status: options.status ?? "idle", turns: 3 } as {
    id: string;
    status: string;
    turns: number;
    stopping?: boolean;
    modeChanging?: boolean;
  };
  const session = {
    chat: { runs: () => [run] },
    get run() {
      return run;
    },
    chatDirectory: "/chats/1",
    tasks: [{ id: "task-1", planIds: [PLAN], reviewId: "review-1" }],
    revoked: false,
    updatesPaused: false,
    workerScope: "scope-1",
    planScope: undefined as string | undefined,
    reviewTask: undefined as unknown,
    spec: undefined as { id?: string } | undefined,
    plans: undefined as unknown,
  };
  const state = {
    warnings: [] as string[],
    workspace: { dir: PROJECT },
    reviews: undefined as unknown,
    conversations: {
      sessions: [session],
      assertCurrent: () => undefined,
      pause: vi.fn((target: typeof session) => {
        target.updatesPaused = true;
      }),
      resume: vi.fn(),
      scheduleUpdates: vi.fn(),
    },
  };
  const owner = {};
  const projects = {
    current: { state },
    scope: owner,
    assertCurrent: () => undefined,
    callerScope: () => owner,
    run: <T>(_: unknown, operation: () => T) => operation(),
  };
  let lock = Promise.resolve();
  /** Operations queued on the lifecycle lock and not yet settled. */
  let pending = 0;
  const results = [...(options.results ?? [true])];
  const sent: Sent[] = [];
  const shared = {
    projects,
    closing: () => false,
    exclusive: <T>(operation: () => Promise<T>) => {
      pending++;
      const next = lock.then(operation);
      lock = next.then(
        () => {
          pending--;
        },
        () => {
          pending--;
        },
      );
      return next;
    },
    sendTask: vi.fn(
      async (_: ChatSession, text: string, origin?: unknown, taskId?: string | null) => {
        const result = results.shift() ?? true;
        if (result instanceof Error) throw result;
        sent.push({ text, origin, taskId });
        return {
          dispatched:
            result === "never" ? new Promise<boolean>(() => undefined) : Promise.resolve(result),
        };
      },
    ),
    activePrompts: () => DEFAULT_PROMPT_TEMPLATES,
    changed: vi.fn(),
  };
  /** Waits until no lifecycle operation is queued for several event-loop turns in a row. */
  const idle = async () => {
    for (let quiet = 0; quiet < 3; ) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      quiet = pending === 0 ? quiet + 1 : 0;
    }
  };
  return { run, session, state, shared, sent, idle };
}

/** A plan store holding one accepted-ready plan. */
function planStore() {
  const plan = {
    id: PLAN,
    state: "draft",
    project: PROJECT,
    revision: 2,
    acceptedRevision: undefined as number | undefined,
    error: undefined as string | undefined,
  };
  const store = {
    plan,
    /** The plan's state each time it was written. */
    writes: [] as string[],
    active: () => (["completed", "dismissed"].includes(plan.state) ? undefined : plan),
    get: () => plan,
    mutate: async (_: string, update: (current: typeof plan) => void) => {
      update(plan);
      store.writes.push(plan.state);
    },
    action: async (request: { type: string; revision: number }) => {
      if (request.type === "dismiss") plan.state = "dismissed";
      else {
        if (request.type === "accept") plan.acceptedRevision = request.revision;
        plan.state = "queued";
      }
    },
  };
  return store;
}

function plans(options: Parameters<typeof host>[0] = {}) {
  const fixture = host(options);
  const store = planStore();
  fixture.session.plans = store;
  const ports = {
    ...fixture.shared,
    relay: { owns: () => false },
    chatOwner: () => fixture.shared.projects.scope,
    openPlanStore: async () => store as unknown as PlanStore,
    scheduleFeedback: vi.fn(),
  } as unknown as HostPlansPorts;
  const planning = new HostPlans(ports);
  const accept = () =>
    planning.planAction({ type: "accept", chatId: RUN, planId: PLAN, revision: 2 });
  return { ...fixture, store, planning, accept };
}

describe("accepted plans through postAutomatic", () => {
  it("posts the accepted plan and sends it with today's text, sender and task", async () => {
    const { accept, sent, store, idle } = plans();
    await accept();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const template = DEFAULT_PROMPT_TEMPLATES["plan.accepted.project"];
    expect(sent[0]).toEqual({
      text: renderPrompt("plan.accepted.project", template, { planId: PLAN }),
      origin: personActionSender("plan.accepted.project", template),
      taskId: "task-1",
    });
    await idle();
    // Persisted running before dispatch, so a crash cannot replay the message on reopening.
    expect(store.writes[0]).toBe("running");
    expect(store.plan.state).toBe("running");
  });

  it("waits for a busy chat, sends once when it is idle, and posts an acceptance once", async () => {
    const { accept, planning, run, sent, idle } = plans({ status: "running" });
    await accept();
    await accept();
    await idle();
    expect(sent).toHaveLength(0);
    run.status = "idle";
    planning.schedulePlans();
    planning.schedulePlans();
    await idle();
    expect(sent).toHaveLength(1);
  });

  it("drops a dismissed acceptance and sends only the plan accepted after it", async () => {
    const { accept, planning, run, sent, store, idle } = plans({ status: "running" });
    await accept();
    await planning.planAction({ type: "dismiss", chatId: RUN, planId: PLAN, revision: 2 });
    run.status = "idle";
    planning.schedulePlans();
    await idle();
    expect(sent).toHaveLength(0);
    // Queued again at a new revision: the old acceptance's message is stale and dropped.
    store.plan.state = "queued";
    store.plan.acceptedRevision = 3;
    planning.schedulePlans();
    await idle();
    planning.schedulePlans();
    await idle();
    expect(sent).toHaveLength(1);
    expect(store.plan.state).toBe("running");
  });

  it("fails the plan and pauses the chat when memory preparation refuses the turn", async () => {
    const { accept, session, state, store, sent } = plans({ results: [false] });
    await accept();
    await vi.waitFor(() => expect(store.plan.state).toBe("failed"));
    expect(sent).toHaveLength(1);
    expect(store.plan.error).toMatch(/memory preparation or a context handoff failed/);
    expect(state.conversations.pause).toHaveBeenCalledWith(session);
    expect(session.planScope).toBeUndefined();
  });

  it("fails the plan with today's warning when the send throws", async () => {
    const { accept, store } = plans({ results: [new Error("socket closed")] });
    await accept();
    await vi.waitFor(() => expect(store.plan.state).toBe("failed"));
    expect(store.plan.error).toBe(
      "Delivery may have completed. Inspect the conversation before resuming. socket closed",
    );
  });

  it("fails the plan, with a warning, when it cannot be marked running before its turn", async () => {
    const { accept, state, store, sent } = plans();
    const mutate = store.mutate;
    store.mutate = async () => {
      store.mutate = mutate;
      throw new Error("disk full");
    };
    await accept();
    await vi.waitFor(() => expect(store.plan.state).toBe("failed"));
    expect(store.plan.error).toBe("Before the turn: disk full");
    expect(state.warnings).toEqual(["Could not deliver a message: Before the turn: disk full"]);
    expect(sent).toHaveLength(0);
  });

  it("fails the plan when its chat stopped", async () => {
    const { accept, planning, run, store, sent } = plans({ status: "running" });
    await accept();
    run.status = "failed";
    planning.schedulePlans();
    await vi.waitFor(() => expect(store.plan.state).toBe("failed"));
    expect(store.plan.error).toBe("The plan conversation is unavailable");
    expect(sent).toHaveLength(0);
  });

  it("pauses a queued plan whose project changed instead of sending it", async () => {
    const { accept, planning, run, session, store, sent, idle } = plans({ status: "running" });
    await accept();
    session.planScope = "another-scope";
    run.status = "idle";
    planning.schedulePlans();
    await idle();
    expect(store.plan.state).toBe("paused");
    expect(sent).toHaveLength(0);
  });

  it("delivers a plan accepted before a New spec chat learned its spec id", async () => {
    const { accept, planning, run, session, sent, idle } = plans({ status: "running" });
    session.spec = {};
    await accept();
    await idle();
    session.spec = { id: SPEC }; // code60_create_spec, later in the same turn.
    run.status = "idle";
    planning.schedulePlans();
    await idle();
    expect(sent).toHaveLength(1);
  });

  it("fails a queued plan whose chat has no run to address", async () => {
    const { accept, planning, session, store, sent, idle } = plans({ status: "running" });
    await accept();
    await idle();
    (session as { chat: unknown }).chat = undefined;
    planning.schedulePlans();
    await vi.waitFor(() => expect(store.plan.state).toBe("failed"));
    expect(store.plan.error).toBe("The plan conversation is unavailable");
    expect(sent).toHaveLength(0);
  });

  it("sends a resumed plan again after a turn that never reported back", async () => {
    const { accept, planning, store, sent, idle } = plans({ results: ["never", true] });
    await accept();
    await idle();
    expect(sent).toHaveLength(1);
    // The project closed before the turn was dispatched; reopening paused the plan.
    store.plan.state = "paused";
    await planning.planAction({ type: "resume", chatId: RUN, planId: PLAN, revision: 2 });
    await idle();
    expect(sent).toHaveLength(2);
    expect(store.plan.state).toBe("running");
  });

  it("posts a Work Owner's plan to its spec mailbox", async () => {
    const { session } = plans();
    session.spec = { id: SPEC };
    expect(sessionOwner(session as unknown as ChatSession)).toBe(`spec:${SPEC}`);
    session.spec = undefined;
    expect(sessionOwner(session as unknown as ChatSession)).toBe(`chat:${RUN}`);
  });
});

/** A review store with one review holding one pending feedback batch. */
function reviewStore() {
  const review = {
    id: "review-1",
    chatId: RUN,
    title: "Review",
    turn: 2,
    comments: [{ id: "c1", state: "draft" }],
    submissions: [
      {
        id: "batch-1",
        commentIds: ["c1"],
        state: "pending",
        error: undefined as string | undefined,
        deliveredTurn: undefined as number | undefined,
        deliveredChatId: undefined as string | undefined,
      },
    ],
  };
  const store = {
    review,
    batch: review.submissions[0] as (typeof review.submissions)[number],
    /** The batch's state each time it was written. */
    writes: [] as string[],
    list: () => [review],
    feedback: vi.fn(async () => "Review feedback: Review"),
    mutate: async (_: string, update: (current: typeof review) => void) => {
      update(review);
      store.writes.push(store.batch.state);
    },
  };
  return store;
}

function reviews(options: Parameters<typeof host>[0] & { session?: boolean } = {}) {
  const fixture = host(options);
  const store = reviewStore();
  fixture.state.reviews = store as unknown as ReviewStore;
  if (options.session === false) fixture.state.conversations.sessions = [];
  const reviewing = new HostReviews(fixture.shared as unknown as HostReviewsPorts);
  return { ...fixture, store, reviewing };
}

describe("review feedback through postAutomatic", () => {
  it("sends pending feedback as the person's request and records its receipt", async () => {
    const { reviewing, sent, store, session, idle } = reviews();
    reviewing.scheduleFeedback();
    await vi.waitFor(() => expect(store.batch.state).toBe("delivered"));
    await idle();
    expect(sent).toEqual([
      { text: "Review feedback: Review", origin: undefined, taskId: "task-1" },
    ]);
    expect(store.writes[0]).toBe("delivering");
    expect(store.batch).toMatchObject({ deliveredTurn: 3, deliveredChatId: RUN });
    expect(store.review.comments[0]?.state).toBe("sent");
    expect(session.reviewTask).toEqual({ title: "Review", turn: 2, reviewId: "review-1" });
  });

  it("waits for a busy chat and coalesces requests into one more pass", async () => {
    const { reviewing, run, sent, store, idle } = reviews({ status: "running" });
    reviewing.scheduleFeedback();
    await idle();
    expect(sent).toHaveLength(0);
    run.status = "idle";
    reviewing.scheduleFeedback();
    reviewing.scheduleFeedback();
    await vi.waitFor(() => expect(store.batch.state).toBe("delivered"));
    await idle();
    expect(sent).toHaveLength(1);
  });

  it("fails feedback whose conversation is gone", async () => {
    const { reviewing, store, sent } = reviews({ session: false });
    reviewing.scheduleFeedback();
    await vi.waitFor(() => expect(store.batch.state).toBe("failed"));
    expect(store.batch.error).toBe("Reconnect or restart the conversation, then retry feedback");
    expect(sent).toHaveLength(0);
  });

  it("fails feedback the chat's memory preparation refused, and sends it again on retry", async () => {
    const { reviewing, store, sent, idle } = reviews({ results: [false, true] });
    reviewing.scheduleFeedback();
    await vi.waitFor(() => expect(store.batch.state).toBe("failed"));
    expect(store.batch.error).toMatch(/memory preparation or a context handoff failed/);
    await idle();
    store.batch.state = "pending"; // The person's Retry.
    reviewing.scheduleFeedback();
    await vi.waitFor(() => expect(store.batch.state).toBe("delivered"));
    expect(sent).toHaveLength(2);
  });

  it("fails feedback whose send throws, with the error", async () => {
    const { reviewing, session, store } = reviews({ results: [new Error("socket closed")] });
    reviewing.scheduleFeedback();
    await vi.waitFor(() => expect(store.batch.state).toBe("failed"));
    expect(store.batch.error).toBe("socket closed");
    expect(session.reviewTask).toBeUndefined();
  });

  it("fails feedback, with a warning, when it cannot be marked delivering", async () => {
    const { reviewing, state, store, sent } = reviews();
    const mutate = store.mutate;
    store.mutate = async () => {
      store.mutate = mutate;
      throw new Error("disk full");
    };
    reviewing.scheduleFeedback();
    await vi.waitFor(() => expect(store.batch.state).toBe("failed"));
    expect(store.batch.error).toBe("Before the turn: disk full");
    expect(state.warnings).toEqual(["Could not deliver a message: Before the turn: disk full"]);
    expect(sent).toHaveLength(0);
  });

  it("fails feedback that cannot be rendered", async () => {
    const { reviewing, store, sent } = reviews();
    store.feedback.mockRejectedValueOnce(new Error("Unknown review file"));
    reviewing.scheduleFeedback();
    await vi.waitFor(() => expect(store.batch.state).toBe("failed"));
    expect(store.batch.error).toBe("Unknown review file");
    expect(sent).toHaveLength(0);
  });
});

describe("InterimMailbox", () => {
  const post = {
    from: "code60" as const,
    to: `chat:${RUN}` as const,
    kind: "request" as const,
    trust: "act" as const,
    text: "x",
    key: "k",
  };

  it("gives an open message back for its key, and ends a failed one after one try", () => {
    const box = new InterimMailbox();
    const first = box.insert(post);
    expect(box.insert(post)).toBe(first);
    const batch = box.takeBatch(post.to, [first.id]);
    // A message in a turn that never reports back does not swallow a later post.
    const later = box.insert(post);
    expect(later).not.toBe(first);
    box.settle(later.id);
    const [failed] = box.returnBatch(batch?.id ?? "", "refused");
    expect(failed?.state).toBe("escalated");
    expect(failed && box.failure(failed)).toEqual({ kind: "before-turn", message: "refused" });
    expect(box.list(post.to)).toEqual([]);
    expect(box.insert(post)).not.toBe(first);
  });

  it("drops delivered and settled messages", () => {
    const box = new InterimMailbox();
    const one = box.insert({ ...post, key: "one" });
    const two = box.insert({ ...post, key: "two" });
    expect(box.takeBatch(post.to, ["missing"])).toBeUndefined();
    const batch = box.takeBatch(post.to, [one.id]);
    expect(box.markDelivered(batch?.id ?? "").map((row) => row.state)).toEqual(["delivered"]);
    expect(box.settle({ from: "code60", key: "two" })).toEqual([two]);
    expect(box.settle(two.id)).toEqual([]);
    expect(box.list(post.to)).toEqual([]);
  });
});
