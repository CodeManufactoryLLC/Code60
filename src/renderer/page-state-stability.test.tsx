import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TableOptions } from "./data-table.js";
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
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  useEffect: (effect: () => unknown, dependencies?: readonly unknown[]) => {
    const slot = hooks.slot();
    if (changed(slot.dependencies, dependencies)) hooks.effects.push(effect);
    slot.dependencies = dependencies;
  },
}));

vi.mock("./use-document-visible.js", () => ({ useDocumentVisible: () => true }));

const { LogsPage } = await import("./logs.js");
const { McpServersPage } = await import("./mcp-servers.js");
const { DataTable } = await import("./data-table.js");
const { UsagePage } = await import("./usage-page.js");
const { VectorSearchPage } = await import("./vector-search-page.js");

type Props = {
  busy?: boolean;
  onRefresh?: () => void;
  rows?: unknown[];
  emptyMessage?: string;
  pagePrimaryAction?: { disabled?: boolean };
};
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

/** The first element whose props satisfy `match`. */
function findWhere(
  node: ReactNode,
  match: (props: Record<string, unknown>) => boolean,
): ReactElement<Record<string, unknown>> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findWhere(child, match);
      if (found) return found;
    }
    return undefined;
  }
  if (!isValidElement<Record<string, unknown>>(node)) return undefined;
  if (match(node.props)) return node;
  for (const value of Object.values(node.props)) {
    const found = findWhere(value as ReactNode, match);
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

describe("Usage By Turn when a scoped session's usage changes", () => {
  const session = (totalTokens: number) => ({
    key: "session:chat::codex:s-1",
    surface: "chat",
    helperKind: null,
    provider: "codex",
    model: null,
    sessionId: "s-1",
    runId: null,
    conversationId: null,
    workflowId: null,
    scheduleId: null,
    projectId: null,
    firstAt: "2026-12-25T10:00:00.000Z",
    lastAt: "2026-12-25T10:00:00.000Z",
    turns: 1,
    totalTokens,
    newInputTokens: 0,
    cachedOrRereadInputTokens: 0,
    outputTokens: 0,
    netContextDelta: 0,
    peakContextUsed: null,
    contextWindowSize: null,
    peakContextPercent: null,
    maxToolWaves: 0,
    totalToolCalls: 0,
    compactions: 0,
    exactTurns: 1,
    derivedTurns: 0,
    lowerBoundTurns: 0,
  });
  const reportWith = (sessions: unknown[]) => ({
    window: { range: "7d", since: null, until: null },
    filters: { provider: null, surface: null, model: null },
    status: { totalStoredTurns: 1, dropped: 0, persistenceFailures: 0, unavailable: false },
    providers: [],
    surfaces: [],
    hotspots: [],
    sessions,
    timeline: [],
  });
  const turnPage = {
    turns: [
      {
        id: "t-1",
        at: "2026-12-25T10:00:00.000Z",
        provider: "codex",
        model: null,
        turn: 1,
        attribution: { surface: "chat" },
        estimate: {
          confidence: "exact",
          totalTokens: 0,
          newInputTokens: 0,
          cachedOrRereadInputTokens: 0,
          outputTokens: 0,
          netContextDelta: null,
        },
        observed: { toolCallCount: 0, toolWaves: 0 },
        context: { compacted: false },
      },
    ],
    total: 1,
    offset: 0,
    limit: 50,
    hasMore: false,
  };
  const totalTokensShown = (tree: ReactNode) => {
    const row = findWhere(tree, (props) => props.className === "usage-total-row");
    const cells = row?.props.children as ReactElement<{ children: ReactNode }>[] | undefined;
    return cells?.[6]?.props.children;
  };

  async function scopeSession(sessionsAfter: unknown[]) {
    let changedUsage: (() => void) | undefined;
    let current = reportWith([session(100)]);
    const usageReport = vi.fn(async () => current);
    const api = {
      usageReport,
      usageTurns: vi.fn(async () => turnPage),
      onUsageChanged: (listener: () => void) => {
        changedUsage = listener;
        return () => {};
      },
    } as unknown as Parameters<typeof UsagePage>[0]["api"];
    const render = mount(() => UsagePage({ api, active: true }));
    render();
    const inspect = await vi.waitFor(() => {
      const button = findWhere(render(), (props) => props.children === "Inspect turns");
      expect(button).toBeDefined();
      return button as ReactElement<{ onClick: () => void }>;
    });
    inspect.props.onClick();
    await vi.waitFor(() => expect(totalTokensShown(render())).toBe("100"));
    current = reportWith(sessionsAfter);
    const readsBefore = usageReport.mock.calls.length;
    changedUsage?.();
    return { render, reads: usageReport, readsBefore };
  }

  it("follows the scoped session's totals in a newer report", async () => {
    const { render, reads, readsBefore } = await scopeSession([session(900)]);
    await vi.waitFor(() => expect(totalTokensShown(render())).toBe("900"));
    // Following the totals is not a new query: the newer report is read once.
    // Let any late read start and finish: each round renders (running effects) and then lets
    // pending reads settle, so a refetch loop would add reads here.
    for (let round = 0; round < 5; round += 1) {
      render();
      await new Promise((settle) => setImmediate(settle));
    }
    expect(reads.mock.calls.length - readsBefore).toBe(1);
  });

  it("keeps the last known totals when the session drops out of a newer report", async () => {
    const { render } = await scopeSession([]);
    // The newer report has arrived once the session list no longer offers the session.
    await vi.waitFor(() =>
      expect(findWhere(render(), (props) => props.children === "Inspect turns")).toBeUndefined(),
    );
    expect(totalTokensShown(render())).toBe("100");
    expect(findWhere(render(), (props) => props.className === "usage-scope-banner")).toBeDefined();
  });
});

describe("MCP servers when the scope changes", () => {
  const user = { scope: "user" as const, targetId: "a".repeat(64) };
  const project = { scope: "project" as const, targetId: "b".repeat(64) };
  const readOf = (target: typeof user | typeof project, label: string) => ({
    target,
    exists: true,
    revision: "c".repeat(64),
    document: { version: 1, servers: {} },
    issues: [],
    pendingRecovery: [],
    inheritanceComplete: true,
    rows: [{ id: label, label, enabled: true, source: target, shadowedSources: [] }],
  });

  it("keeps the last rows on show, unusable, until the new scope's read arrives", async () => {
    const projectRead = deferredReads(readOf(project, "Project docs"));
    const api = {
      mcpTargets: async () => ({
        targets: [
          { address: user, label: "User" },
          { address: project, label: "alpha" },
        ],
        templates: [],
        unavailableProjects: 0,
      }),
      mcpRead: vi.fn(async (address: { scope: string }) =>
        address.scope === "user" ? readOf(user, "User docs") : projectRead.read(),
      ),
      onMcpChanged: () => () => {},
    } as unknown as Parameters<typeof McpServersPage>[0]["api"];
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    let scope = "user";
    const render = mount(() =>
      McpServersPage({
        api,
        active: true,
        contextKey: "db",
        configuration: { scope, select: () => {}, reload: () => {} },
        ...({} as Pick<TableOptions, "lines" | "density" | "fit" | "textStyles">),
      }),
    );
    const table = () => find(render(), DataTable);
    render();
    await vi.waitFor(() => expect(table()?.props.rows).toHaveLength(1));
    expect(table()?.props.pagePrimaryAction?.disabled).toBe(false);
    scope = project.targetId;
    // The user rows stay, so the page does not flash "Loading servers…", but take no changes.
    expect(table()?.props.rows).toHaveLength(1);
    expect(table()?.props.emptyMessage).toBe("No servers.");
    expect(table()?.props.pagePrimaryAction?.disabled).toBe(true);
    await vi.waitFor(() => expect(projectRead.pending).toHaveLength(1));
    projectRead.pending[0]?.();
    await vi.waitFor(() =>
      expect(table()?.props.rows).toEqual([expect.objectContaining({ label: "Project docs" })]),
    );
    expect(table()?.props.pagePrimaryAction?.disabled).toBe(false);
    vi.unstubAllGlobals();
  });
});

describe("MCP servers when a save outlives its scope", () => {
  const user = { scope: "user" as const, targetId: "a".repeat(64) };
  const project = { scope: "project" as const, targetId: "b".repeat(64) };
  const readOf = (target: typeof user | typeof project, label: string) => ({
    target,
    exists: true,
    revision: "c".repeat(64),
    document: { version: 1, servers: {} },
    issues: [],
    pendingRecovery: [],
    inheritanceComplete: true,
    rows: [{ id: label, label, enabled: true, source: target, shadowedSources: [] }],
  });

  it("shows the new scope's rows when a save started in the old scope finishes", async () => {
    const projectRead = deferredReads(readOf(project, "Project docs"));
    const saved = deferredReads({ status: "saved", transactionId: "t", revisions: {} });
    const api = {
      mcpTargets: async () => ({
        targets: [
          { address: user, label: "User" },
          { address: project, label: "alpha" },
        ],
        templates: [],
        unavailableProjects: 0,
      }),
      mcpRead: vi.fn(async (address: { scope: string }) =>
        address.scope === "user" ? readOf(user, "User docs") : projectRead.read(),
      ),
      mcpSave: saved.read,
      onMcpChanged: () => () => {},
    } as unknown as Parameters<typeof McpServersPage>[0]["api"];
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    try {
      let scope = "user";
      const render = mount(() =>
        McpServersPage({
          api,
          active: true,
          contextKey: "db",
          configuration: { scope, select: () => {}, reload: () => {} },
          ...({} as Pick<TableOptions, "lines" | "density" | "fit" | "textStyles">),
        }),
      );
      const table = () => find(render(), DataTable);
      render();
      await vi.waitFor(() => expect(table()?.props.rows).toHaveLength(1));
      // Add a server in User scope and save it; the save stays in flight.
      const add = table()?.props as { pagePrimaryAction?: { run(): void } } | undefined;
      add?.pagePrimaryAction?.run();
      const onSave = findWhere(render(), (props) => typeof props.onSave === "function")?.props
        .onSave as ((document: unknown) => void) | undefined;
      expect(onSave).toBeDefined();
      onSave?.({ version: 1, servers: {} });
      await vi.waitFor(() => expect(saved.pending).toHaveLength(1));
      // Switch to the project while the save runs, then let the save finish first.
      scope = project.targetId;
      render();
      await vi.waitFor(() => expect(projectRead.pending).toHaveLength(1));
      saved.pending[0]?.();
      await vi.waitFor(() => expect(api.mcpRead).toHaveBeenCalledTimes(2));
      for (let pass = 0; pass < 10; pass++) await Promise.resolve();
      projectRead.pending[0]?.();
      await vi.waitFor(() =>
        expect(table()?.props.rows).toEqual([expect.objectContaining({ label: "Project docs" })]),
      );
      for (let pass = 0; pass < 10; pass++) {
        render();
        await Promise.resolve();
      }
      expect(table()?.props.rows).toEqual([expect.objectContaining({ label: "Project docs" })]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("MCP servers when a save started in the old scope finishes after the switch", () => {
  const user = { scope: "user" as const, targetId: "a".repeat(64) };
  const project = { scope: "project" as const, targetId: "b".repeat(64) };
  const row = (target: typeof user | typeof project, label: string) => ({
    id: label,
    label,
    enabled: true,
    source: target,
    shadowedSources: [],
  });
  const readOf = (target: typeof user | typeof project, ...labels: string[]) => ({
    target,
    exists: true,
    revision: "c".repeat(64),
    document: { version: 1, servers: {} },
    issues: [],
    pendingRecovery: [],
    inheritanceComplete: true,
    rows: labels.map((label) => row(target, label)),
  });

  const outcomes = [
    ["succeeds", () => ({ status: "saved", transactionId: "t", revisions: {} })],
    ["fails with a conflict", () => Promise.reject(new Error("revision conflict"))],
    ["fails with another error", () => Promise.reject(new Error("disk full"))],
  ] as const;
  // Either the scope moves to the project, or the database behind the page changes while the
  // scope stays "user".
  const switches = ["scope", "context"] as const;
  it.each(
    switches.flatMap((change) =>
      outcomes.map(([name, outcome]) => [change, name, outcome] as const),
    ),
  )(
    "leaves the page unchanged after a %s switch when the save %s",
    async (change, _name, outcome) => {
      const nextRead = deferredReads(
        readOf(change === "scope" ? project : user, "Project docs", "Other"),
      );
      const finishSave: (() => void)[] = [];
      const mcpSave = vi.fn(
        () =>
          new Promise((resolve, reject) => {
            finishSave.push(() => {
              try {
                resolve(outcome());
              } catch (cause) {
                reject(cause);
              }
            });
          }),
      );
      // The first User read is the page before the switch; every later read is the new page's.
      const mcpRead = vi.fn(async (address: { scope: string }) =>
        address.scope === "user" && mcpRead.mock.calls.length === 1
          ? readOf(user, "User docs")
          : nextRead.read(),
      );
      const api = {
        mcpTargets: async () => ({
          targets: [
            { address: user, label: "User" },
            { address: project, label: "alpha" },
          ],
          templates: [],
          unavailableProjects: 0,
        }),
        mcpRead,
        mcpSave,
        onMcpChanged: () => () => {},
      } as unknown as Parameters<typeof McpServersPage>[0]["api"];
      vi.stubGlobal("document", {
        visibilityState: "visible",
        addEventListener: () => {},
        removeEventListener: () => {},
      });
      try {
        let scope = "user";
        let contextKey = "db";
        const render = mount(() =>
          McpServersPage({
            api,
            active: true,
            contextKey,
            configuration: { scope, select: () => {}, reload: () => {} },
            ...({} as Pick<TableOptions, "lines" | "density" | "fit" | "textStyles">),
          }),
        );
        const table = () =>
          find(render(), DataTable) as
            | ReactElement<Props & { selected?: string; onSelect(id: string): void }>
            | undefined;
        render();
        await vi.waitFor(() => expect(table()?.props.rows).toHaveLength(1));
        // Add a server in User scope and save it; the save stays in flight.
        const add = (table()?.props as { pagePrimaryAction?: { run(): void } } | undefined)
          ?.pagePrimaryAction;
        if (!add) throw new Error("The Add server action is missing.");
        add.run();
        const onSave = findWhere(render(), (props) => typeof props.onSave === "function")?.props
          .onSave as ((document: unknown) => void) | undefined;
        if (!onSave) throw new Error("The server editor is not open.");
        onSave({ version: 1, servers: { added: { command: "x" } } });
        await vi.waitFor(() => expect(mcpSave).toHaveBeenCalledOnce());
        // Switch, let the new rows arrive and pick a row there.
        if (change === "scope") scope = project.targetId;
        else contextKey = "other-db";
        render();
        await vi.waitFor(() => expect(nextRead.pending).toHaveLength(1));
        nextRead.pending[0]?.();
        await vi.waitFor(() => expect(table()?.props.rows).toHaveLength(2));
        table()?.props.onSelect("Other");
        expect(table()?.props.selected).toBe("Other");
        // Now the save started before the switch finishes.
        finishSave[0]?.();
        await vi.waitFor(() =>
          expect(findWhere(render(), (props) => props.busy === true)).toBe(undefined),
        );
        for (let pass = 0; pass < 10; pass++) {
          render();
          await Promise.resolve();
        }
        expect(table()?.props.rows).toEqual([
          expect.objectContaining({ label: "Project docs" }),
          expect.objectContaining({ label: "Other" }),
        ]);
        expect(table()?.props.selected).toBe("Other");
        expect(findWhere(render(), (props) => typeof props.message === "string")).toBeUndefined();
        expect(api.mcpRead).toHaveBeenCalledTimes(2);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );
});

describe("Logs on first open", () => {
  it("reads the logs once, though the first page names the app launch", async () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    const page = {
      records: [],
      cursor: null,
      state: "ready",
      appLaunchId: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b",
      status: { unavailable: false, malformed: 0, dropped: 0, persistenceFailures: 0 },
    };
    const queryLogs = vi.fn(async () => page);
    const api = { queryLogs, onLogsChanged: () => () => {} } as unknown as Parameters<
      typeof LogsPage
    >[0]["api"];
    const render = mount(() =>
      LogsPage({
        api,
        active: true,
        projects: [],
        ...({} as Pick<TableOptions, "lines" | "density" | "fit" | "textStyles">),
      }),
    );
    render();
    await vi.waitFor(() => expect(queryLogs).toHaveBeenCalledOnce());
    // Renders after the page lands pick up its launch, which the filter does not use yet.
    for (let pass = 0; pass < 10; pass++) {
      render();
      await Promise.resolve();
    }
    expect(queryLogs).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });
});
