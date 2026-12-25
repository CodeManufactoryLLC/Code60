import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ApplicationClient,
  DetailFrame,
  DetailRequest,
  KnowledgeReport,
  OrchestrationChat,
  Snapshot,
} from "../bridge/index.js";
import { type ConnectionState, ConnectionStateContext } from "./connection-state.js";
import { useDesktopVisibility } from "./desktop-visibility.js";
import { emptyFileTabs } from "./file-tabs.js";
import { useKnowledgeNavigation, useKnowledgePanel } from "./knowledge-report.js";
import { useRelayFiles } from "./relay-files.js";
import { useScopedDetails } from "./scoped-details.js";
import type { ShownSnapshot } from "./shown-view.js";
import { applyUpdate } from "./snapshot-state.js";

type Slot = {
  value?: unknown;
  dependencies?: readonly unknown[] | undefined;
  cleanup?: (() => void) | undefined;
};

const harness = vi.hoisted(() => ({
  slots: [] as Slot[],
  index: 0,
  dirty: false,
  effects: [] as (() => void)[],
  connection: { connected: true, epoch: 1 } as ConnectionState,
}));

const nextSlot = () => {
  const index = harness.index++;
  harness.slots[index] ??= {};
  return harness.slots[index];
};

const depsChanged = (prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined) =>
  !prev || !next || prev.length !== next.length || next.some((v, i) => !Object.is(v, prev[i]));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useContext: (ctx: unknown) => (ctx === ConnectionStateContext ? harness.connection : undefined),
  useState: (initial: unknown) => {
    const slot = nextSlot();
    if (!Object.hasOwn(slot, "value"))
      slot.value = typeof initial === "function" ? (initial as () => unknown)() : initial;
    return [
      slot.value,
      (update: unknown) => {
        const value =
          typeof update === "function" ? (update as (v: unknown) => unknown)(slot.value) : update;
        if (!Object.is(value, slot.value)) {
          slot.value = value;
          harness.dirty = true;
        }
      },
    ];
  },
  useRef: (initial: unknown) => {
    const slot = nextSlot();
    slot.value ??= { current: initial };
    return slot.value;
  },
  useMemo: (factory: () => unknown, dependencies: readonly unknown[]) => {
    const slot = nextSlot();
    if (depsChanged(slot.dependencies, dependencies)) {
      slot.value = factory();
      slot.dependencies = dependencies;
    }
    return slot.value;
  },
  useEffect: (effect: () => (() => void) | undefined, dependencies?: readonly unknown[]) => {
    const slot = nextSlot();
    if (depsChanged(slot.dependencies, dependencies)) {
      harness.effects.push(() => {
        slot.cleanup?.();
        slot.cleanup = effect();
      });
    }
    slot.dependencies = dependencies;
  },
  useLayoutEffect: (effect: () => (() => void) | undefined, dependencies?: readonly unknown[]) => {
    const slot = nextSlot();
    if (depsChanged(slot.dependencies, dependencies)) {
      harness.effects.push(() => {
        slot.cleanup?.();
        slot.cleanup = effect();
      });
    }
    slot.dependencies = dependencies;
  },
  useSyncExternalStore: (subscribe: (cb: () => void) => () => void, getSnapshot: () => unknown) => {
    const slot = nextSlot();
    if (!slot.cleanup) {
      slot.cleanup = subscribe(() => {
        harness.dirty = true;
      });
    }
    return getSnapshot();
  },
}));

function renderHook<T>(fn: () => T): T {
  let result!: T;
  for (let pass = 0; pass < 10; pass++) {
    harness.index = 0;
    harness.dirty = false;
    harness.effects = [];
    result = fn();
    for (const run of harness.effects) run();
    if (!harness.dirty) return result;
  }
  return result;
}

function resetHarness(connection: ConnectionState = { connected: true, epoch: 1 }) {
  for (const slot of harness.slots) slot.cleanup?.();
  harness.slots = [];
  harness.index = 0;
  harness.dirty = false;
  harness.effects = [];
  harness.connection = connection;
}

beforeEach(() => {
  resetHarness();
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), { hidden: false, visibilityState: "visible" }),
  );
});

afterEach(() => {
  resetHarness();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const projectId = "ecbf4965-efc3-48ea-bd30-02738cc2d2dc";
const relayChat = {
  kind: "relay",
  projectId,
  conversationId: "relay-1",
  generation: 1,
  run: { id: "relay-run" },
  events: [],
  directory: "/repo",
  updates: { paused: false, pending: 0 },
  error: null,
} as unknown as OrchestrationChat;

const baseSnapshot = {
  revision: 10,
  database: "/db",
  databaseEpoch: 1,
  projectId,
  directory: "/repo",
  runs: [],
  events: [],
  chat: relayChat,
  chats: [relayChat],
  knownProjects: [
    {
      id: projectId,
      instanceId: projectId,
      unsaved: true,
      path: "/repo",
      openedAt: "",
      loaded: { active: false, chatIds: [], workerIds: [] },
    },
  ],
  summaryOnly: true,
} as unknown as Snapshot;

describe("renderer SSE reconnect recovery (#374)", () => {
  it("re-subscribes scoped detail streams and delivers fresh frames after disconnect and reconnect", async () => {
    const detailListeners = new Set<(frame: DetailFrame) => void>();
    let readCount = 0;
    const subscribedRequests: DetailRequest[] = [];
    const unsubscribedIds: string[] = [];
    const api = {
      onDetails: (listener: (frame: DetailFrame) => void) => {
        detailListeners.add(listener);
        return () => detailListeners.delete(listener);
      },
      subscribeDetails: vi.fn(async (request: DetailRequest) => {
        subscribedRequests.push(request);
      }),
      readDetails: vi.fn(async (request: DetailRequest): Promise<DetailFrame> => {
        readCount += 1;
        if (request.scope.kind === "conversation") {
          return {
            subscriptionId: request.subscriptionId,
            scope: request.scope,
            revision: readCount,
            previousRevision: null,
            closed: false,
            payload: {
              kind: "conversation",
              chat: {
                ...relayChat,
                events: [
                  {
                    revision: readCount,
                    event: {
                      type: "message",
                      runId: "relay-run",
                      at: "",
                      text: `msg-${readCount}`,
                    },
                  },
                ],
              },
            },
          };
        }
        return {
          subscriptionId: request.subscriptionId,
          scope: request.scope,
          revision: readCount,
          previousRevision: null,
          closed: false,
          payload: {
            kind: "project",
            projectId,
            databaseEpoch: 1,
            directory: "/repo",
            runs: [],
            liveIds: [],
            events: [],
            files: null,
            worktrees: null,
            reviews: [],
          },
        };
      }),
      unsubscribeDetails: vi.fn(async ({ subscriptionId }: { subscriptionId: string }) => {
        unsubscribedIds.push(subscriptionId);
      }),
    } as unknown as ApplicationClient;

    const state = applyUpdate(undefined, baseSnapshot);
    const fail = vi.fn();
    const render = () => renderHook(() => useScopedDetails(api, state, fail, undefined, true));

    render();
    await vi.waitFor(() => expect(subscribedRequests).toHaveLength(2));
    const initialIds = subscribedRequests.map((req) => req.subscriptionId);

    // Disconnect tears down stale detail subscriptions.
    harness.connection = { connected: false, epoch: 1 };
    render();
    await vi.waitFor(() => expect(unsubscribedIds).toEqual(initialIds));

    // Reconnect increments epoch and opens fresh subscriptions with new IDs.
    harness.connection = { connected: true, epoch: 2 };
    render();
    await vi.waitFor(() => expect(subscribedRequests).toHaveLength(4));
    const reconnectedIds = subscribedRequests.slice(2).map((req) => req.subscriptionId);
    expect(reconnectedIds[0]).not.toBe(initialIds[0]);
    expect(reconnectedIds[1]).not.toBe(initialIds[1]);

    // Post-recovery liveness: new detail frames from the reconnected stream update state.
    await vi.waitFor(() => {
      const latest = render();
      expect(latest?.chatEventsByRun["relay-run"]?.at(-1)).toMatchObject({
        text: expect.stringMatching(/^msg-/),
      });
    });
    expect(fail).not.toHaveBeenCalled();
  });

  it("re-registers Relay file context and detail stream after reconnect", async () => {
    const subscribed: DetailRequest[] = [];
    const setRelayFileContext = vi.fn(async () => {});
    const api = {
      onDetails: () => () => {},
      subscribeDetails: vi.fn(async (req: DetailRequest) => {
        subscribed.push(req);
      }),
      readDetails: vi.fn(
        async (req: DetailRequest): Promise<DetailFrame> => ({
          subscriptionId: req.subscriptionId,
          scope: req.scope,
          revision: 1,
          previousRevision: null,
          closed: false,
          payload: {
            kind: "conversation",
            chat: relayChat,
          },
        }),
      ),
      unsubscribeDetails: vi.fn(async () => {}),
      setRelayFileContext,
      readFile: vi.fn(),
    } as unknown as ApplicationClient;

    const setRoot = vi.fn();
    const render = () =>
      renderHook(() =>
        useRelayFiles(
          api,
          baseSnapshot as unknown as ShownSnapshot,
          "workspace",
          true,
          true,
          null,
          setRoot,
        ),
      );

    render();
    await vi.waitFor(() => {
      render();
      expect(subscribed).toHaveLength(1);
      expect(setRelayFileContext).toHaveBeenCalledTimes(1);
    });

    // Disconnect then reconnect with incremented epoch.
    harness.connection = { connected: false, epoch: 1 };
    render();
    harness.connection = { connected: true, epoch: 2 };
    render();

    await vi.waitFor(() => {
      render();
      expect(subscribed).toHaveLength(2);
      expect(setRelayFileContext).toHaveBeenCalledTimes(2);
    });
    expect(subscribed[1]?.subscriptionId).not.toBe(subscribed[0]?.subscriptionId);
  });

  it("keeps the Relay file tree's rows across a tab or panel switch", async () => {
    const listing = {
      path: "",
      entries: [{ name: "a.ts", path: "a.ts", kind: "file" }],
      error: null,
      truncated: false,
    };
    const api = {
      onDetails: () => () => {},
      subscribeDetails: vi.fn(async () => {}),
      readDetails: vi.fn(
        async (req: DetailRequest): Promise<DetailFrame> =>
          ({
            subscriptionId: req.subscriptionId,
            scope: req.scope,
            revision: 1,
            previousRevision: null,
            closed: false,
            payload: {
              kind: "conversation",
              chat: relayChat,
              files: {
                context: {
                  subscriptionId: req.subscriptionId,
                  sequence: 1,
                  active: true,
                  directories: [""],
                  preview: null,
                },
                directories: [listing],
                preview: null,
              },
            },
          }) as unknown as DetailFrame,
      ),
      unsubscribeDetails: vi.fn(async () => {}),
      setRelayFileContext: vi.fn(async () => {}),
      readFile: vi.fn(),
    } as unknown as ApplicationClient;
    const render = (active: boolean) =>
      renderHook(() =>
        useRelayFiles(
          api,
          baseSnapshot as unknown as ShownSnapshot,
          "workspace",
          true,
          active,
          null,
          vi.fn(),
        ),
      );
    await vi.waitFor(() => expect(render(true).directories).toEqual([listing]));
    expect(render(false).directories).toEqual([listing]);
    expect(render(true).directories).toEqual([listing]);
  });

  it("re-sends desktop visibility on reconnect after disconnect", async () => {
    const setVisibility = vi.fn(async () => {});
    const api = { setVisibility } as unknown as ApplicationClient;
    const fail = vi.fn();
    const render = () =>
      renderHook(() => useDesktopVisibility(api, "worktrees", false, true, fail));

    render();
    expect(setVisibility).toHaveBeenCalledTimes(1);
    expect(setVisibility).toHaveBeenLastCalledWith({
      visible: true,
      worktrees: true,
      files: true,
    });

    // Disconnect must not re-send visibility.
    harness.connection = { connected: false, epoch: 1 };
    render();
    expect(setVisibility).toHaveBeenCalledTimes(1);

    // Reconnect immediately restores server-side polling visibility.
    harness.connection = { connected: true, epoch: 2 };
    render();
    expect(setVisibility).toHaveBeenCalledTimes(2);
    expect(setVisibility).toHaveBeenLastCalledWith({
      visible: true,
      worktrees: true,
      files: true,
    });
    expect(fail).not.toHaveBeenCalled();
  });

  it("keeps knowledge sequence monotonic across reconnects whether or not the renderer UUID rotates", async () => {
    const reports: KnowledgeReport[] = [];
    let currentRenderer = "11111111-1111-4111-8111-111111111111";
    const sequences = new Map<string, number>();
    const rotateRenderer = (next: string) => {
      currentRenderer = next;
      sequences.clear();
    };
    const knowledgeRenderer = vi.fn(async () => currentRenderer);
    const reportKnowledge = vi.fn(async (payload: KnowledgeReport) => {
      if (payload.renderer !== currentRenderer) throw new Error("Stale renderer generation");
      const key = payload.view.kind === "navigation" ? "navigation" : payload.view.id;
      if (payload.sequence <= (sequences.get(key) ?? -1)) throw new Error("Stale UI sequence");
      sequences.set(key, payload.sequence);
      reports.push(payload);
    });
    const api = {
      knowledgeRenderer,
      reportKnowledge,
    } as unknown as ApplicationClient;

    const owner = { kind: "relay" as const, conversationId: "relay-1", generation: 1 };
    const panel = { tabs: emptyFileTabs(), open: true, active: true };
    const render = (page: "chat" | "worktrees" = "chat") =>
      renderHook(() => {
        useKnowledgeNavigation(api, {
          page,
          settingsSection: null,
          splash: false,
          workerId: undefined,
          theme: "dark",
        });
        useKnowledgePanel(api, owner, panel);
      });

    harness.connection = { connected: true, epoch: 10 };
    render("chat");
    await vi.waitFor(() => expect(reports).toHaveLength(2));
    expect(reports.map((r) => r.renderer)).toEqual([currentRenderer, currentRenderer]);
    expect(knowledgeRenderer).toHaveBeenCalledTimes(1);

    // Reconnect within the detach grace window keeps the same backend renderer UUID and its
    // sequence high-water marks; monotonic sequences continue to be accepted without 400s.
    harness.connection = { connected: false, epoch: 10 };
    render("chat");
    harness.connection = { connected: true, epoch: 11 };
    render("chat");
    await vi.waitFor(() => expect(reports).toHaveLength(4));
    expect(knowledgeRenderer).toHaveBeenCalledTimes(2);
    expect(reports[2]?.sequence).toBeGreaterThan(reports[0]?.sequence ?? 0);
    expect(reports[3]?.sequence).toBeGreaterThan(reports[1]?.sequence ?? 0);

    // Simulate Gateway session reconnect rotating the server-side renderer UUID.
    rotateRenderer("22222222-2222-4222-8222-222222222222");
    harness.connection = { connected: false, epoch: 11 };
    render("chat");
    harness.connection = { connected: true, epoch: 12 };
    render("chat");
    await vi.waitFor(() => expect(reports).toHaveLength(6));
    expect(knowledgeRenderer).toHaveBeenCalledTimes(3);
    expect(reports.slice(4).map((r) => r.renderer)).toEqual([currentRenderer, currentRenderer]);
    expect(reports[5]?.sequence).toBeGreaterThan(reports[4]?.sequence ?? 0);

    // Even without an epoch bump, a rejected stale renderer self-heals on the next report.
    rotateRenderer("33333333-3333-4333-8333-333333333333");
    render("worktrees");
    await vi.waitFor(() => expect(reportKnowledge).toHaveBeenCalledTimes(7));
    render("chat");
    await vi.waitFor(() =>
      expect(
        reports.some((r) => r.renderer === currentRenderer && r.view.kind === "navigation"),
      ).toBe(true),
    );
  });
});
