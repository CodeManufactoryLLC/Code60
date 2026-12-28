import { hostname } from "node:os";
import { isAbsolute } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WORKER_REFUSAL_MEMORY_MS } from "../bridge/index.js";
import type { RunView } from "../core/index.js";
import { ConversationCoordinator } from "./conversation-coordinator.js";
import { HostSnapshots, type HostSnapshotsPorts } from "./host-snapshots.js";
import type { KnowledgeCaller } from "./knowledge.js";
import {
  batchSlots,
  type GatheredSlotOwner,
  workerSlotsFor,
  workerSlotsForPerson,
} from "./worker-slots.js";

afterEach(() => {
  vi.useRealTimers();
});

const view = (id: string, status: RunView["status"], agent = "claude") =>
  ({ id, status, agent, turns: 0, stopping: false }) as RunView;

/** A project's chat coordinator on a mutable set of run views, as the host gives it. */
function coordinator(directory = "/Users/someone/private/shop") {
  const views = new Map<string, RunView>();
  const chats = new ConversationCoordinator({
    directory: () => directory,
    view: (id) => views.get(id),
    closing: () => false,
    changed: () => {},
    formatUpdates: JSON.stringify,
    deliver: () => Promise.resolve(true),
  });
  return { chats, views, session: chats.current };
}

const relay: KnowledgeCaller = { kind: "relay", conversationId: "relay", generation: 1 };
const chatCaller: KnowledgeCaller = {
  kind: "project",
  projectId: "p1",
  databaseEpoch: 1,
  chatId: "chat",
  generation: 1,
};

describe("ConversationCoordinator.slots (#923 R1, R3, R5)", () => {
  it("counts what assertCapacity counts, a pending reservation included", () => {
    const { chats, views, session } = coordinator();
    for (const id of ["a", "b", "c"]) {
      chats.register(id, session, "/work/shop", "claude", id === "a" ? "builder" : undefined);
      views.set(id, view(id, id === "c" ? "idle" : "running"));
    }
    // A dispatch still being prepared holds its reservation.
    session.reservations = 1;
    const slots = chats.slots(session, (id) => (id === "b" ? "amber-otter" : undefined));
    expect(slots.used).toBe(4);
    // The count at which the chat's own check refuses is the same figure.
    expect(() => chats.assertCapacity(session, slots.used)).toThrow("slots are in use");
    expect(() => chats.assertCapacity(session, slots.used + 1)).not.toThrow();
    expect(
      slots.holders.map(({ handle, label, status, holdsSlot }) => [
        handle,
        label,
        status,
        holdsSlot,
      ]),
    ).toEqual([
      [null, null, "preparing", true],
      [null, "builder", "running", true],
      ["amber-otter", null, "running", true],
      [null, null, "idle", true],
    ]);
    expect(slots.holders.slice(1).every((holder) => holder.heldSince !== null)).toBe(true);
    expect(slots.holders.slice(1).every((holder) => holder.provider === "claude")).toBe(true);
  });

  it("lists a paused worker with its reason but outside the count, and drops ended ones", () => {
    const { chats, views, session } = coordinator();
    chats.register("p", session, "/work/shop", "codex");
    chats.register("f", session, "/work/shop", "codex");
    views.set("p", view("p", "paused", "codex"));
    views.set("f", view("f", "finished", "codex"));
    const slots = chats.slots(session, () => undefined);
    expect(slots.used).toBe(chats.liveWorkerCount(session));
    expect(slots.used).toBe(0);
    expect(slots.holders).toEqual([
      expect.objectContaining({
        status: "paused",
        holdsSlot: false,
        waiting: "paused_by_user",
        provider: "codex",
      }),
    ]);
  });

  it("keeps the last refusal for ten minutes, then drops it", () => {
    vi.useFakeTimers({ now: new Date("2026-12-28T10:00:00.000Z") });
    const { chats, views, session } = coordinator();
    chats.register("a", session, "/work/shop", "claude");
    views.set("a", view("a", "running"));
    expect(() => chats.assertCapacity(session, 1)).toThrow("slots are in use");
    expect(chats.slots(session, () => undefined).lastRefusal).toEqual({
      at: Date.parse("2026-12-28T10:00:00.000Z"),
      reason: "owner_slots_full",
    });
    vi.advanceTimersByTime(WORKER_REFUSAL_MEMORY_MS - 1);
    expect(chats.slots(session, () => undefined).lastRefusal).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(chats.slots(session, () => undefined).lastRefusal).toBeNull();
    // Another chat's refusal is its own.
    const other = chats.create();
    expect(chats.slots(other, () => undefined).lastRefusal).toBeNull();
  });
});

describe("batchSlots (#923 R2, R4)", () => {
  it("counts started runs and gives queued ones batch_slots_full once the batch is full", () => {
    const runs = [
      view("r1", "running"),
      view("r2", "idle"),
      view("r3", "paused"),
      view("q1", "queued"),
      view("done", "finished"),
    ];
    const slots = batchSlots(runs, 3, Date.parse("2026-12-28T09:00:00.000Z"), (id) =>
      id === "r1" ? "teal-heron" : undefined,
    );
    expect(slots.used).toBe(3);
    expect(
      slots.holders.map(({ status, holdsSlot, waiting }) => [status, holdsSlot, waiting]),
    ).toEqual([
      ["running", true, null],
      ["idle", true, null],
      ["paused", true, "paused_by_user"],
      ["queued", false, "batch_slots_full"],
    ]);
    expect(slots.holders[0]).toMatchObject({
      handle: "teal-heron",
      heldSince: "2026-12-28T09:00:00.000Z",
    });
    expect(slots.holders[3]?.heldSince).toBeNull();
  });

  it("gives a queued run no reason while the batch still has room", () => {
    const slots = batchSlots([view("r1", "running"), view("q1", "queued")], 2, undefined, () => {
      return undefined;
    });
    expect(slots.holders[1]).toMatchObject({ status: "queued", waiting: null });
  });
});

const owner = (patch: Partial<GatheredSlotOwner>): GatheredSlotOwner => ({
  kind: "project_chat",
  name: "Fix login",
  campaign: null,
  project: { id: "p1", name: "shop" },
  conversationId: null,
  used: 1,
  limit: 4,
  holders: [
    {
      handle: "amber-otter",
      label: null,
      provider: "claude",
      status: "running",
      holdsSlot: true,
      heldSince: null,
      waiting: null,
    },
  ],
  lastRefusal: null,
  ...patch,
});

describe("workerSlotsFor (#923 R2, R6)", () => {
  const owners = [
    owner({}),
    owner({ project: { id: "p2", name: "secret-project" }, name: "Other chat" }),
    owner({
      kind: "assistant",
      name: "Researcher",
      campaign: "Launch",
      project: null,
      conversationId: "asst",
    }),
    owner({ kind: "relay", name: "Relay", project: null, conversationId: "relay" }),
    owner({ name: "Idle chat", holders: [], used: 0 }),
    owner({
      name: "Refused chat",
      holders: [],
      used: 0,
      lastRefusal: { at: Date.parse("2026-12-28T10:00:00.000Z"), reason: "owner_slots_full" },
    }),
  ];

  it("shows Relay every owner by name, with a total that is not a limit", () => {
    const view = workerSlotsFor(
      relay,
      owners,
      new Set(["p1"]),
      { liveWorkers: 7, lowDisk: true },
      0,
    );
    expect(view.totalLiveWorkers).toBe(7);
    expect(view.note).toContain("not a machine-wide limit");
    expect(view.scheduledJobs).toEqual({ waiting: "low_disk" });
    // Owners without workers are left out, unless they were just refused.
    expect(view.owners.map((entry) => entry.name)).toEqual([
      "Fix login",
      "Other chat",
      "Researcher",
      "Relay",
      "Refused chat",
    ]);
    expect(view.owners[2]).toMatchObject({ kind: "assistant", campaign: "Launch", project: null });
    expect(view.owners[4]?.lastRefusal).toEqual({
      at: "2026-12-28T10:00:00.000Z",
      reason: "owner_slots_full",
    });
  });

  it("gives other callers every count, but names only in projects they can see", () => {
    const view = workerSlotsFor(
      chatCaller,
      owners,
      new Set(["p1"]),
      { liveWorkers: 7, lowDisk: false },
      0,
    );
    expect(view.scheduledJobs.waiting).toBeNull();
    expect(view.owners.map(({ name, project, used }) => [name, project, used])).toEqual([
      ["Fix login", "shop", 1],
      [null, null, 1],
      [null, null, 1],
      ["Relay", null, 1],
      ["Refused chat", "shop", 0],
    ]);
    expect(view.owners[2]?.campaign).toBeNull();
    // Holders stay listed for every owner.
    expect(view.owners.every((entry, index) => index === 4 || entry.holders.length === 1)).toBe(
      true,
    );
    // An assistant sees its own name.
    const own = workerSlotsFor(
      { kind: "relay", conversationId: "asst", generation: 1, assistant: "campaign-assistant" },
      owners,
      new Set(),
      { liveWorkers: 7, lowDisk: false },
      0,
    );
    expect(own.owners.map((entry) => entry.name)).toEqual([
      null,
      null,
      "Researcher",
      "Relay",
      null,
    ]);
  });

  it("names a hidden owner's workers by handle only, never by the label it gave them", () => {
    const label = "rotate-billing-secrets-for-acme";
    const holder = (handle: string | null) => ({
      handle,
      label,
      provider: "claude",
      status: "running" as const,
      holdsSlot: true,
      heldSince: null,
      waiting: null,
    });
    const labelled = [
      owner({ holders: [holder(null)] }),
      owner({
        project: { id: "p2", name: "secret-project" },
        name: "Other chat",
        holders: [holder("amber-otter"), holder(null)],
      }),
      owner({
        kind: "assistant",
        name: "Researcher",
        project: null,
        conversationId: "asst",
        holders: [holder(null)],
      }),
    ];
    const totals = { liveWorkers: 4, lowDisk: false };
    const hidden = workerSlotsFor(chatCaller, labelled, new Set(["p1"]), totals, 0);
    // The caller's own project still shows the label; hidden owners show handles or nothing.
    expect(hidden.owners.map((entry) => entry.holders.map((item) => item.name))).toEqual([
      [label],
      ["amber-otter", null],
      [null],
    ]);
    const others = JSON.stringify(hidden.owners.slice(1));
    expect(others).not.toContain(label);
    expect(others).not.toContain("secret-project");
    // Relay sees the labels.
    const all = workerSlotsFor(relay, labelled, new Set(), totals, 0);
    expect(all.owners[1]?.holders.map((item) => item.name)).toEqual(["amber-otter", label]);
  });

  it("shows the person at the desktop what Relay sees (#923 R7)", () => {
    const totals = { liveWorkers: 7, lowDisk: false };
    const person = workerSlotsForPerson(owners, totals, 0);
    expect(person).toEqual(workerSlotsFor(relay, owners, new Set(), totals, 0));
    expect(person.owners.map((entry) => entry.name)).toContain("Other chat");
  });
});

describe("HostSnapshots.workerSlots (#923 R1, R2, R6)", () => {
  it("gathers Relay, an assistant, a project chat and a direct batch without paths", () => {
    const { chats, views, session } = coordinator();
    session.title = "Fix login";
    chats.register("chat-worker", session, "/Users/someone/private/shop", "codex");
    views.set("chat-worker", view("chat-worker", "running", "codex"));
    const batchRuns = [view("b1", "running"), view("b2", "queued")];
    const relaySlots = (name: string, kind: "relay" | "assistant", provider: string) => ({
      kind,
      name,
      conversationId: name,
      campaign: kind === "assistant" ? "Launch" : null,
      limit: 4,
      slots: {
        used: 1,
        holders: [
          {
            handle: `${name}-worker`,
            label: null,
            provider,
            status: "idle" as const,
            holdsSlot: true,
            heldSince: "2026-12-28T09:00:00.000Z",
            waiting: null,
          },
        ],
        lastRefusal: null,
      },
    });
    const snapshots = new HostSnapshots({
      projects: {
        all: () => [
          {
            id: "p1",
            state: {
              workspace: { dir: "/Users/someone/private/shop" },
              history: [{ record: { id: "b1", handle: { name: "teal-heron" } } }],
              batches: new Map([
                [{ runs: () => [views.get("chat-worker")] }, { active: true }],
                [{ runs: () => batchRuns }, { active: true, limit: 1, startedAt: 0 }],
              ]),
              worktrees: { worktrees: [] },
              conversations: chats,
            },
          },
        ],
      },
      relay: {
        workerSlots: () => [
          relaySlots("Relay", "relay", "claude"),
          relaySlots("Researcher", "assistant", "gemini"),
        ],
        workerSnapshot: () => ({ liveIds: ["r1", "r2"] }),
        busiestWorkerCount: () => 1,
      },
      config: () => ({ maxParallel: 4 }),
    } as unknown as HostSnapshotsPorts);
    const slots = snapshots.workerSlots(relay, false);
    expect(
      slots.owners.map(({ kind, name, project, used, limit }) => [
        kind,
        name,
        project,
        used,
        limit,
      ]),
    ).toEqual([
      ["relay", "Relay", null, 1, 4],
      ["assistant", "Researcher", null, 1, 4],
      ["project_chat", "Fix login", "shop", 1, 4],
      ["batch", "Batch", "shop", 1, 1],
    ]);
    // The total is the machine-wide sum of live workers, the same one workload() reports.
    expect(slots.totalLiveWorkers).toBe(snapshots.workload().liveWorkers);
    expect(slots.totalLiveWorkers).toBe(5);
    expect(slots.owners[2]?.holders[0]).toMatchObject({ provider: "codex", status: "running" });
    expect(slots.owners[3]?.holders.map(({ name, waiting }) => [name, waiting])).toEqual([
      ["teal-heron", null],
      [null, "batch_slots_full"],
    ]);
    // No absolute path or hostname reaches an agent: every string is checked.
    const strings: string[] = [];
    const walk = (value: unknown): void => {
      if (typeof value === "string") strings.push(value);
      else if (value && typeof value === "object")
        for (const item of Object.values(value)) walk(item);
    };
    walk(slots);
    expect(strings.filter((text) => isAbsolute(text) || /^[A-Za-z]:\\/.test(text))).toEqual([]);
    expect(JSON.stringify(slots)).not.toContain("/Users");
    expect(strings).not.toContain(hostname());
    // The Sessions page reads the person's view of the same owners: what Relay sees (#923 R7).
    const now = Date.parse(slots.at);
    expect(snapshots.workerSlotsForPerson(false, now)).toEqual(
      snapshots.workerSlots(relay, false, now),
    );
  });
});
