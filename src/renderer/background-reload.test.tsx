import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RefreshAction } from "./refresh-action.js";

type Slot = { value?: unknown; dependencies?: readonly unknown[] | undefined };
const hooks = vi.hoisted(() => {
  const state = {
    slots: [] as Slot[],
    index: 0,
    effects: [] as (() => unknown)[],
    slot(): Slot {
      const index = state.index++;
      state.slots[index] ??= {};
      return state.slots[index] as Slot;
    },
  };
  return state;
});
const changed = (before?: readonly unknown[], after?: readonly unknown[]) =>
  !before || !after || after.some((value, index) => !Object.is(value, before[index]));

// The pages' own state, without a DOM: each render reads the same slots in the same order, and
// an effect runs only when its dependencies change.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const slot = hooks.slot();
    if (!Object.hasOwn(slot, "value"))
      slot.value = typeof initial === "function" ? initial() : initial;
    return [
      slot.value,
      (update: unknown) => {
        slot.value = typeof update === "function" ? update(slot.value) : update;
      },
    ];
  },
  useRef: (value: unknown) => {
    const slot = hooks.slot();
    slot.value ??= { current: value };
    return slot.value;
  },
  useMemo: (compute: () => unknown, dependencies: readonly unknown[]) => {
    const slot = hooks.slot();
    if (changed(slot.dependencies, dependencies)) slot.value = compute();
    slot.dependencies = dependencies;
    return slot.value;
  },
  useCallback: (callback: unknown, dependencies: readonly unknown[]) => {
    const slot = hooks.slot();
    if (changed(slot.dependencies, dependencies)) slot.value = callback;
    slot.dependencies = dependencies;
    return slot.value;
  },
  useEffect: (effect: () => unknown, dependencies?: readonly unknown[]) => {
    const slot = hooks.slot();
    if (changed(slot.dependencies, dependencies)) hooks.effects.push(effect);
    slot.dependencies = dependencies;
  },
}));

vi.mock("./use-document-visible.js", () => ({ useDocumentVisible: () => true }));

const { UsagePage } = await import("./usage-page.js");
const { VectorSearchPage } = await import("./vector-search-page.js");

type Props = { busy?: boolean; onRefresh?: () => void };
function find(node: ReactNode, type: unknown): ReactElement<Props> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, type);
      if (found) return found;
    }
    return undefined;
  }
  if (!isValidElement<Record<string, unknown>>(node)) return undefined;
  if (node.type === type) return node as ReactElement<Props>;
  for (const value of Object.values(node.props)) {
    const found = find(value as ReactNode, type);
    if (found) return found;
  }
  return undefined;
}

function mount(render: () => ReactNode) {
  return () => {
    hooks.index = 0;
    hooks.effects = [];
    const tree = render();
    for (const effect of hooks.effects) effect();
    return tree;
  };
}

/** A read that waits until the test lets it finish. */
function deferredReads<T>(value: T) {
  const pending: (() => void)[] = [];
  const read = vi.fn(
    () =>
      new Promise<T>((resolve) => {
        pending.push(() => resolve(value));
      }),
  );
  return { read, pending };
}

beforeEach(() => {
  hooks.slots = [];
});

describe("background reloads", () => {
  it("Usage stays still while a turn's usage change is read", async () => {
    let changedUsage: (() => void) | undefined;
    const report = deferredReads({
      window: { range: "7d", since: null, until: null },
      filters: { provider: null, surface: null, model: null },
      status: { totalStoredTurns: 1, dropped: 0, persistenceFailures: 0, unavailable: false },
      providers: [],
      surfaces: [],
      hotspots: [],
      timeline: [],
    });
    const turns = deferredReads({ turns: [], total: 0, offset: 0, limit: 50, hasMore: false });
    const api = {
      usageReport: report.read,
      usageTurns: turns.read,
      onUsageChanged: (listener: () => void) => {
        changedUsage = listener;
        return () => {};
      },
    } as unknown as Parameters<typeof UsagePage>[0]["api"];
    const render = mount(() => UsagePage({ api, active: true }));
    render();
    for (const finish of [...report.pending, ...turns.pending]) finish();
    await vi.waitFor(() => expect(find(render(), RefreshAction)?.props.busy).toBe(false));
    changedUsage?.();
    expect(report.read).toHaveBeenCalledTimes(2);
    expect(find(render(), RefreshAction)?.props.busy).toBe(false);
  });

  it("Codebase Index stays still while an indexing update is read", async () => {
    let changedIndex: (() => void) | undefined;
    const overview = deferredReads({ repositories: [] });
    const api = {
      codebaseIndexOverview: overview.read,
      onCodebaseIndexChanged: (listener: () => void) => {
        changedIndex = listener;
        return () => {};
      },
    } as unknown as Parameters<typeof VectorSearchPage>[0]["api"];
    const render = mount(() => VectorSearchPage({ api, active: true }));
    render();
    for (const finish of overview.pending) finish();
    await vi.waitFor(() => expect(find(render(), RefreshAction)?.props.busy).toBe(false));
    changedIndex?.();
    expect(overview.read).toHaveBeenCalledTimes(2);
    expect(find(render(), RefreshAction)?.props.busy).toBe(false);
    // A refresh the person asks for still shows as busy.
    find(render(), RefreshAction)?.props.onRefresh?.();
    expect(find(render(), RefreshAction)?.props.busy).toBe(true);
  });
});
