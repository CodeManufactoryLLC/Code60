// The app's hold on the Relay view (`useRelayView`): it keeps streaming once shown, its props
// change only with what it shows, `show` asks for focus, and Open in Chats leaves for Chat History.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHookHarness } from "./support/hook-harness.js";

type Harness = ReturnType<typeof createHookHarness>;
const runtime = vi.hoisted(() => ({ current: undefined as Harness | undefined }));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  const hooks = Object.fromEntries(
    Object.keys(runtime.current.hooks).map((name) => [
      name,
      (...args: unknown[]) => {
        if (!runtime.current) throw new Error("Hook runtime missing");
        const hooks = runtime.current.hooks as unknown as Record<
          string,
          (...a: unknown[]) => unknown
        >;
        return hooks[name]?.(...args);
      },
    ]),
  );
  return { ...actual, ...hooks };
});

const { useRelayView, useRelayViewState, watchedRelay } = await import(
  "../src/renderer/relay-view-state.js"
);
type Inputs = Parameters<typeof useRelayView>[1];

const relayChat = { kind: "relay", conversationId: "relay" } as never;
const api = {} as Inputs["api"];

let harness: Harness;
beforeEach(() => {
  harness = createHookHarness();
  runtime.current = harness;
});

function inputs(overrides: Partial<Inputs> = {}): Inputs {
  return {
    api,
    state: undefined,
    page: undefined,
    sidebar: { view: "chats", shown: true, selectView: vi.fn() },
    openRelay: vi.fn(async () => {}),
    notify: vi.fn(),
    ...overrides,
  };
}

const render = (value: Inputs) =>
  harness.render(() => {
    const relay = useRelayViewState();
    return { relay, ...useRelayView(relay, value) };
  });

describe("the Relay view's state", () => {
  it("streams Relay's chat only once its view has shown, and keeps streaming after", () => {
    expect(watchedRelay({ kept: false }, [relayChat])).toBeUndefined();
    expect(watchedRelay({ kept: true }, [relayChat])).toBe(relayChat);
    const chats = render(inputs());
    expect(chats.relay.kept).toBe(false);
    expect(chats.props.active).toBe(false);
    const sidebar = { view: "relay" as const, shown: true, selectView: vi.fn() };
    render(inputs({ sidebar }));
    const shown = render(inputs({ sidebar }));
    expect(shown.relay.kept).toBe(true);
    expect(shown.props.active).toBe(true);
    // Hidden with the sidebar, or behind another view, it stays kept but inactive.
    const hidden = render(inputs({ sidebar: { ...sidebar, shown: false } }));
    expect(hidden.relay.kept).toBe(true);
    expect(hidden.props.active).toBe(false);
    expect(render(inputs()).relay.kept).toBe(true);
  });

  it("marks Relay's view kept after the render that first shows it, never during a render", () => {
    let rendering = false;
    const calls: boolean[] = [];
    const sidebar = { view: "relay" as const, shown: true, selectView: vi.fn() };
    const renderWatched = () =>
      harness.render(() => {
        rendering = true;
        const relay = useRelayViewState();
        const watched = {
          ...relay,
          setKept: (value: Parameters<typeof relay.setKept>[0]) => {
            calls.push(rendering);
            relay.setKept(value);
          },
        };
        const view = useRelayView(watched, inputs({ sidebar }));
        rendering = false;
        return { relay, ...view };
      });
    renderWatched();
    expect(calls).toEqual([false]);
    expect(renderWatched().relay.kept).toBe(true);
  });

  it("keeps its props for a snapshot that changes nothing of Relay's", () => {
    const relay = {
      kind: "relay",
      conversationId: "relay",
      generation: 1,
      run: { id: "relay-run" },
    };
    const other = { kind: "project", conversationId: "other", projectId: "p" };
    const shownState = (otherTitle: string, events: unknown[] = []) =>
      ({
        snapshot: {
          chats: [{ ...relay }, { ...other, title: otherTitle }],
          runs: [],
          reviews: [],
          agentSetup: undefined,
          workers: [{ id: otherTitle }],
        },
        chatEventsByRun: { "relay-run": events, "p:other-run": [{ otherTitle }] },
      }) as never;
    const sidebar = { view: "relay" as const, shown: true, selectView: vi.fn() };
    const first = render(inputs({ sidebar, state: shownState("a") }));
    expect(first.props.chat?.conversationId).toBe("relay");
    expect(render(inputs({ sidebar, state: shownState("b") })).props).toBe(first.props);
    const relayEvent = { kind: "text" };
    expect(render(inputs({ sidebar, state: shownState("b", [relayEvent]) })).props).not.toBe(
      first.props,
    );
  });

  it("passes only Relay's own runs and reviews, so another chat's run leaves its props alone", () => {
    const relay = {
      kind: "relay",
      conversationId: "relay",
      generation: 2,
      run: { id: "relay-run" },
      workers: ["worker"],
    };
    const worker = { record: { id: "worker" }, view: { status: "running" } };
    const direct = {
      record: { id: "direct" },
      relay: { conversationId: "relay", generation: 2, workspaceMode: "direct" },
    };
    const state = (otherStatus: string) =>
      ({
        snapshot: {
          chats: [relay],
          runs: [worker, { record: { id: "other" }, view: { status: otherStatus } }, direct],
          reviews: [
            { id: "own", chatId: "relay-run" },
            { id: "theirs", chatId: "other", title: otherStatus },
          ],
        },
        chatEventsByRun: {},
      }) as never;
    const sidebar = { view: "relay" as const, shown: true, selectView: vi.fn() };
    const first = render(inputs({ sidebar, state: state("running") }));
    expect(first.props.runs.map((run) => run.record.id)).toEqual(["worker", "direct"]);
    expect(first.props.reviews.map((review) => review.id)).toEqual(["own"]);
    expect(render(inputs({ sidebar, state: state("idle") })).props).toBe(first.props);
  });

  it("leaves out Relay's runs from earlier generations, so one changing keeps its props", () => {
    const relay = { kind: "relay", conversationId: "relay", generation: 3, run: { id: "now" } };
    const own = { record: { id: "now-direct" }, relay: { conversationId: "relay", generation: 3 } };
    const state = (earlierStatus: string) =>
      ({
        snapshot: {
          chats: [relay],
          runs: [
            own,
            {
              record: { id: "earlier" },
              view: { status: earlierStatus },
              relay: { conversationId: "relay", generation: 2 },
            },
          ],
          reviews: [],
        },
        chatEventsByRun: {},
      }) as never;
    const sidebar = { view: "relay" as const, shown: true, selectView: vi.fn() };
    const first = render(inputs({ sidebar, state: state("completed") }));
    expect(first.props.runs.map((run) => run.record.id)).toEqual(["now-direct"]);
    // The earlier generation's finished run changes: nothing the view reads changes with it.
    expect(render(inputs({ sidebar, state: state("archived") })).props).toBe(first.props);
  });

  it("reads nothing of the snapshot until Relay's view has shown", () => {
    const relay = { kind: "relay", conversationId: "relay", run: { id: "relay-run" } };
    const state = {
      snapshot: {
        chats: [relay],
        runs: [{ record: { id: "run" }, relay: { conversationId: "relay" } }],
        reviews: [{ id: "review", chatId: "relay-run" }],
      },
      chatEventsByRun: { "relay-run": [{ kind: "text" }] },
    } as never;
    const hidden = render(inputs({ state }));
    expect(hidden.props.chat).toBeUndefined();
    expect(hidden.props.runs).toEqual([]);
    expect(hidden.props.reviews).toEqual([]);
    expect(hidden.props.events).toEqual([]);
    // The render that first shows it already holds Relay's chat and what it reads.
    const sidebar = { view: "relay" as const, shown: true, selectView: vi.fn() };
    const shown = render(inputs({ state, sidebar }));
    expect(shown.props.chat?.conversationId).toBe("relay");
    expect(shown.props.runs).toHaveLength(1);
    expect(shown.props.reviews).toHaveLength(1);
    expect(shown.props.events).toHaveLength(1);
  });

  it("keeps its props while nothing it shows changes", () => {
    const first = render(inputs());
    expect(render(inputs()).props).toBe(first.props);
    // While Relay is hidden, switching pages leaves its props alone so it does not re-render.
    expect(
      render(inputs({ page: { label: "P", page: { kind: "project", project: "/p" } } })).props,
    ).toBe(first.props);
    const sidebar = { view: "relay" as const, shown: true, selectView: vi.fn() };
    const shown = render(inputs({ sidebar }));
    expect(
      render(inputs({ sidebar, page: { label: "P", page: { kind: "project", project: "/p" } } }))
        .props,
    ).not.toBe(shown.props);
  });

  it("shows Relay in the sidebar and asks for focus each time", () => {
    const sidebar = { view: "chats" as const, shown: true, selectView: vi.fn() };
    const first = render(inputs({ sidebar }));
    expect(first.props.focusRequest).toBe(0);
    first.show();
    expect(sidebar.selectView).toHaveBeenCalledWith("relay");
    const asked = render(inputs({ sidebar }));
    expect(asked.props.focusRequest).toBe(1);
    asked.show();
    expect(render(inputs({ sidebar })).props.focusRequest).toBe(2);
  });

  it("opens Relay as a main tab from Open in Chats, leaving for Chat History, and says Copied", async () => {
    const sidebar = { view: "relay" as const, shown: true, selectView: vi.fn() };
    const openRelay = vi.fn(async () => {});
    const notify = vi.fn();
    const shown = render(inputs({ sidebar, openRelay, notify }));
    shown.props.onOpenInChats();
    expect(sidebar.selectView).toHaveBeenCalledWith("chats");
    expect(openRelay).toHaveBeenCalledOnce();
    shown.props.onCopied();
    expect(notify).toHaveBeenCalledWith("Copied.");
    const failing = vi.fn(async () => Promise.reject(new Error("Relay is unavailable.")));
    render(inputs({ sidebar, openRelay: failing, notify }));
    shown.props.onOpenInChats();
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith("Relay is unavailable.", "error"));
  });
});
