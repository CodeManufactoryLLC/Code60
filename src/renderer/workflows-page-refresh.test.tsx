import { type DependencyList, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ApplicationClient, WorkflowEvent, WorkflowRecord } from "../bridge/index.js";
import { ErrorNotice } from "./error-notice.js";
import { RefreshAction } from "./refresh-action.js";
import { WorkflowPlayer } from "./workflow-player.js";
import { WorkflowsPage } from "./workflows.js";

type Slot = { value?: unknown; dependencies?: DependencyList | undefined };
type Hooks = { slots: Slot[]; index: number; dirty: boolean; effects: (() => unknown)[] };
const current = vi.hoisted(() => ({ hooks: undefined as Hooks | undefined }));
const next = () => {
  const hooks = current.hooks;
  if (!hooks) throw new Error("Missing hook scope");
  const index = hooks.index++;
  hooks.slots[index] ??= {};
  return { hooks, slot: hooks.slots[index] };
};
const changed = (before: DependencyList | undefined, after: DependencyList | undefined) =>
  !before ||
  !after ||
  before.length !== after.length ||
  after.some((value, index) => !Object.is(value, before[index]));

// Only the page's own hooks run here; its children are inspected as elements, not rendered.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const { hooks, slot } = next();
    if (!Object.hasOwn(slot, "value"))
      slot.value = typeof initial === "function" ? initial() : initial;
    return [
      slot.value,
      (update: unknown) => {
        const value = typeof update === "function" ? update(slot.value) : update;
        if (!Object.is(value, slot.value)) {
          slot.value = value;
          hooks.dirty = true;
        }
      },
    ];
  },
  useRef: (value: unknown) => {
    const { slot } = next();
    slot.value ??= { current: value };
    return slot.value;
  },
  useEffect: (effect: () => unknown, dependencies?: DependencyList) => {
    const { hooks, slot } = next();
    if (changed(slot.dependencies, dependencies)) hooks.effects.push(effect);
    slot.dependencies = dependencies;
  },
}));

type Props = Parameters<typeof WorkflowsPage>[0];
/** Renders until state settles, running effects and letting the page's reads finish between passes. */
async function mount(props: Props) {
  const hooks: Hooks = { slots: [], index: 0, dirty: true, effects: [] };
  let tree: ReactNode;
  const settle = async () => {
    for (let pass = 0; pass < 40; pass++) {
      hooks.index = 0;
      hooks.dirty = false;
      hooks.effects = [];
      current.hooks = hooks;
      tree = WorkflowsPage(props);
      for (const effect of hooks.effects) effect();
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      await Promise.resolve();
      if (!hooks.dirty && !hooks.effects.length) return tree;
    }
    throw new Error("Unsettled Workflows page");
  };
  await settle();
  return { settle, tree: () => tree };
}

type Element = ReactElement<Record<string, unknown>>;
function all(tree: ReactNode, match: (element: Element) => boolean): Element[] {
  const found: Element[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) for (const child of node) visit(child);
    if (!isValidElement<Record<string, unknown>>(node)) return;
    if (match(node)) found.push(node);
    for (const value of Object.values(node.props)) visit(value);
  };
  visit(tree);
  return found;
}

const event = (sequence: number): WorkflowEvent =>
  ({
    sequence,
    time: `2026-12-12T12:00:0${sequence}.000Z`,
    kind: "status",
    detail: { status: "running" },
  }) as unknown as WorkflowEvent;

const record = {
  id: "workflow-1",
  name: "Release",
  repository: "/repo",
  worktree: "/repo-worktree",
  branch: "code60/release",
  baseline: "a".repeat(40),
  definition: { name: "Release", tasks: [] },
  state: "submitted",
  createdAt: "2026-12-12T12:00:00.000Z",
  snapshot: { status: "cancelled", eventCursor: 2, tasks: [], accepted: [], attempts: [] },
} as unknown as WorkflowRecord;

const later = {
  ...record,
  snapshot: { ...record.snapshot, eventCursor: 3 },
} as WorkflowRecord;

beforeEach(() => {
  vi.stubGlobal("document", { hidden: false });
});
afterEach(() => {
  current.hooks = undefined;
  vi.unstubAllGlobals();
});

it("keeps a damaged workflow's history on the page and reports it on the workflow alone", async () => {
  let damaged = false;
  const workflow = vi.fn(async (request: { action: string; after?: number }) => {
    switch (request.action) {
      case "list":
        return { entries: [record], providers: [], defaultProvider: null };
      case "templates":
        return { templates: [] };
      case "read":
        return damaged
          ? {
              // The worktree is gone, and the run has one more event than the page has read.
              record: later,
              health: { state: "damaged", reason: "The workflow's worktree folder was removed." },
            }
          : { record, health: { state: "ok" } };
      case "events":
        if (damaged) throw new Error("A folder or file this workflow uses is missing.");
        return { events: [event(1), event(2)].filter((e) => e.sequence > (request.after ?? 0)) };
      default:
        throw new Error(`Unexpected ${request.action}`);
    }
  });
  const page = await mount({
    api: { workflow } as unknown as ApplicationClient,
    active: true,
    paused: true,
    providerReady: true,
    requestedWorkflow: { id: record.id, nonce: 1 },
    onProvider: () => {},
  });
  const player = () => all(page.tree(), (element) => element.type === WorkflowPlayer)[0];
  expect(player()?.props).toMatchObject({ damage: "", failure: "", connected: true });

  // The worktree is removed outside Code60, then the page refreshes again with the old history.
  damaged = true;
  const [refresh] = all(page.tree(), (element) => element.type === RefreshAction);
  if (!refresh) throw new Error("Missing Refresh");
  (refresh.props.onRefresh as () => void)();
  await vi.waitFor(async () => {
    await page.settle();
    expect(player()?.props.failure).toBe("A folder or file this workflow uses is missing.");
  });

  const props = player()?.props ?? {};
  expect(props.record).toBe(later);
  expect(props.damage).toBe("The workflow's worktree folder was removed.");
  expect(props.connected).toBe(false);
  const history = props.activity as { events: WorkflowEvent[] };
  expect(history.events.map((entry) => entry.sequence)).toEqual([1, 2]);
  const notices = all(page.tree(), (element) => element.type === ErrorNotice);
  expect(notices.map((notice) => notice.props.title)).not.toContain(
    "Could not refresh. The last verified state is kept.",
  );
  expect(notices).toEqual([]);
});

it("still reports a failed list on the page", async () => {
  const workflow = vi.fn(async () => {
    throw new Error("Could not reach Code60.");
  });
  const page = await mount({
    api: { workflow } as unknown as ApplicationClient,
    active: true,
    paused: true,
    providerReady: true,
    onProvider: () => {},
  });
  const notices = all(page.tree(), (element) => element.type === ErrorNotice);
  expect(notices.map((notice) => notice.props.title)).toContain(
    "Could not refresh. The last verified state is kept.",
  );
});
