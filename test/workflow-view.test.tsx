import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApplicationClient, WorkflowEvent, WorkflowRecord } from "../src/bridge/index.js";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
  poll: undefined as undefined | (() => Promise<void>),
  delay: undefined as undefined | (() => number),
  stop: vi.fn(),
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  return { ...actual, ...runtime.current.hooks };
});
vi.mock("../src/renderer/service-status-polling.js", () => ({
  observeServiceStatusPolling: (poll: () => Promise<void>, delay: () => number) => {
    runtime.poll = poll;
    runtime.delay = delay;
    return runtime.stop;
  },
}));

import { ErrorNotice } from "../src/renderer/error-notice.js";
import { ReviewRoundDecision } from "../src/renderer/workflow-choices.js";
import { WorkflowPlayer } from "../src/renderer/workflow-player.js";
import { WorkflowView } from "../src/renderer/workflow-view.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("The hook harness is not installed.");
  return runtime.current;
};
const settle = async () => {
  for (let turn = 0; turn < 12; turn++) await Promise.resolve();
};

const record = (id: string, eventCursor: number) =>
  ({
    id,
    name: "Build",
    definition: { name: "Build", tasks: [{ name: "T" }], provider: "claude" },
    snapshot: { status: "running", eventCursor, provider: "claude", tasks: [] },
  }) as unknown as WorkflowRecord;
const event = (sequence: number, kind = "started"): WorkflowEvent =>
  ({
    sequence,
    kind,
    time: `2026-12-15T12:00:0${sequence}.000Z`,
    detail: {},
  }) as unknown as WorkflowEvent;

function setup(workflow: (request: { action: string; id?: string; after?: number }) => unknown) {
  const api = { workflow: vi.fn(async (request) => workflow(request)) };
  let props = { workflowId: "wf-1", active: true, paused: false, ownerOnly: false };
  const render = () =>
    harness().render(() => WorkflowView({ api: api as unknown as ApplicationClient, ...props }));
  const tree = () => elements(render());
  const find = (type: unknown) => tree().find((node) => node.type === type)?.props;
  return {
    api,
    render,
    tree,
    find,
    player: () => find(WorkflowPlayer) as Record<string, unknown> | undefined,
    /** Runs the player's action as a click would, with the props of a fresh render. */
    act(request: { action: string }) {
      const props = find(WorkflowPlayer) as
        | { act(request: { action: string }): Promise<boolean> }
        | undefined;
      if (!props) throw new Error("The player is not shown.");
      return props.act(request);
    },
    set(next: Partial<typeof props>) {
      props = { ...props, ...next };
    },
  };
}

const reads = (eventCursor = 2, events = [event(1), event(2)]) =>
  vi.fn((request: { action: string; id?: string; after?: number }) => {
    if (request.action === "list")
      return { entries: [], providers: [{ id: "claude", name: "Claude" }] };
    if (request.action === "read") return { record: record(request.id ?? "", eventCursor) };
    if (request.action === "events")
      return { events: events.filter((item) => item.sequence > (request.after ?? 0)) };
    return {};
  });

beforeEach(() => {
  vi.stubGlobal("document", { hidden: false });
  runtime.poll = undefined;
  runtime.stop.mockClear();
});
afterEach(() => {
  harness().unmount();
  vi.unstubAllGlobals();
});

describe("WorkflowView", () => {
  it("shows only the waiting review choice in the Work Owner panel and refreshes after continuing", async () => {
    const decision = {
      id: "q",
      text: "Another round?",
      ownerReview: { status: "person" },
      findings: "[medium] Wrong order",
      choices: [{ id: "extend_reviews", label: "Continue reviews" }],
    };
    let waiting = true;
    const page = setup((request) => {
      if (request.action === "answer") waiting = false;
      return {
        record: {
          id: "wf-1",
          snapshot: {
            status: waiting ? "needs_input" : "running",
            decisions: waiting ? [decision] : [],
          },
        },
      };
    });
    page.set({ ownerOnly: true });
    page.render();
    await settle();
    const props = page.find(ReviewRoundDecision) as Parameters<typeof ReviewRoundDecision>[0];
    expect(props).toMatchObject({ workflowId: "wf-1", decision, disabled: false });
    const button = elements(ReviewRoundDecision(props)).find(
      (node) => node.props.children === "Continue reviews",
    );
    if (!button) throw new Error("Missing continue button");
    (button.props.onClick as () => void)();
    await settle();
    expect(page.api.workflow.mock.calls.map(([request]) => request)).toEqual([
      { action: "read", id: "wf-1" },
      {
        action: "answer",
        id: "wf-1",
        questionId: "q",
        choice: "extend_reviews",
        answer: "Continue reviews",
      },
      { action: "read", id: "wf-1" },
    ]);
    expect(page.find(ReviewRoundDecision)).toBeUndefined();
  });

  it("reads the workflow and its activity, then shows the player with provider names", async () => {
    const page = setup(reads());
    const first = page.tree();
    expect(first.some((node) => node.type === "p" && node.props.role === "status")).toBe(true);
    await settle();
    const player = page.player();
    expect(player).toMatchObject({ providerLabel: "Claude", active: true, polling: true });
    expect(player?.activity).toMatchObject({ events: [event(1), event(2)] });
    expect(page.api.workflow).toHaveBeenCalledWith({ action: "events", id: "wf-1", after: 0 });
    // Polling reads again while shown and not paused.
    expect(runtime.delay?.()).toBe(2000);
    await runtime.poll?.();
    expect(page.api.workflow).toHaveBeenCalledWith({ action: "read", id: "wf-1" });
  });

  it("stops paging when a page brings no events, and names an unknown provider by id", async () => {
    const page = setup((request) => {
      if (request.action === "list") return { entries: [], providers: [] };
      if (request.action === "read") return { record: record("wf-1", 5) };
      return { events: [] };
    });
    page.render();
    await settle();
    expect(page.player()).toMatchObject({ providerLabel: "claude" });
    expect(
      page.api.workflow.mock.calls.filter(([request]) => request.action === "events"),
    ).toHaveLength(1);
  });

  it("acts on the workflow, then reads it again, and refuses a second action while busy", async () => {
    const page = setup(reads());
    page.render();
    await settle();
    const done = page.act({ action: "pause" });
    // The next render sees the action under way.
    expect(page.player()?.busy).toBe("pause");
    expect(await page.act({ action: "resume" })).toBe(false);
    expect(await done).toBe(true);
    expect(page.api.workflow).toHaveBeenCalledWith({ action: "pause" });
    expect(page.api.workflow).not.toHaveBeenCalledWith({ action: "resume" });
  });

  it("shows why an action failed and keeps the last verified state", async () => {
    const workflow = reads();
    const page = setup((request) => {
      if (request.action === "stop") throw new Error("The workflow already ended.");
      return workflow(request);
    });
    page.render();
    await settle();
    expect(await page.act({ action: "stop" })).toBe(false);
    await settle();
    expect(page.player()).toMatchObject({ actionError: "The workflow already ended." });
  });

  it("shows why the workflow could not be read, and backs off its polling", async () => {
    const page = setup(() => {
      throw new Error("The backend is offline.");
    });
    page.render();
    await settle();
    expect(page.find(ErrorNotice)).toMatchObject({
      title: "Could not read.",
      message: "The backend is offline.",
    });
    expect(runtime.delay?.()).toBe(4000);
  });

  it("keeps the last state when a later read fails", async () => {
    let fail = false;
    const workflow = reads();
    const page = setup((request) => {
      if (fail) throw new Error("Timed out.");
      return workflow(request);
    });
    page.render();
    await settle();
    fail = true;
    await runtime.poll?.();
    await settle();
    expect(page.find(ErrorNotice)).toMatchObject({
      title: "Could not refresh. The last verified state is kept.",
    });
    expect(page.player()).toMatchObject({ connected: false });
  });

  it("reads nothing while hidden or not shown, and starts over for another workflow", async () => {
    vi.stubGlobal("document", { hidden: true });
    const page = setup(reads());
    page.render();
    await settle();
    expect(page.api.workflow).not.toHaveBeenCalled();
    vi.stubGlobal("document", { hidden: false });
    page.set({ active: false });
    page.render();
    await settle();
    expect(page.api.workflow).not.toHaveBeenCalled();
    page.set({ active: true, workflowId: "wf-2", paused: true });
    page.render();
    await settle();
    expect(page.api.workflow).toHaveBeenCalledWith({ action: "read", id: "wf-2" });
    expect(page.player()).toMatchObject({ polling: false });
  });
});
