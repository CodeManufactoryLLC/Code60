import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AllProjectTasks,
  FactorySpecTokens,
  FactoryTokens as FactoryTokensRead,
  ProjectTask,
} from "../src/bridge/index.js";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  const hooks = runtime.current.hooks;
  return {
    ...actual,
    ...hooks,
    useReducer<S, A>(reducer: (state: S, action: A) => S, initial: S) {
      const [state, set] = hooks.useState(initial);
      return [state, (action: A) => set((current: S) => reducer(current, action))] as const;
    },
  };
});

import { ErrorNotice } from "../src/renderer/error-notice.js";
import { Modal } from "../src/renderer/modal.js";
import type { FactoryApi } from "../src/renderer/plugins/factory/factory-api.js";
import type { LineGroup, LineRow } from "../src/renderer/plugins/factory/factory-line.js";
import {
  FactoryLineStage,
  type LineTokens,
} from "../src/renderer/plugins/factory/factory-line-view.js";
import { FactoryLineWork } from "../src/renderer/plugins/factory/factory-line-work.js";
import { FactoryPage } from "../src/renderer/plugins/factory/factory-page.js";
import { useFactorySpecSelection } from "../src/renderer/plugins/factory/factory-spec-dialog.js";
import {
  compactTokens,
  exactTokens,
  LINE_TOKENS_REFRESH_MS,
  lineTokens,
  SPEC_TOKENS_REFRESH_MS,
  sameLineTokens,
  sameSpecTokens,
  stageRows,
  tokenButton,
} from "../src/renderer/plugins/factory/factory-tokens.js";
import {
  FactoryTokens,
  TokenTable,
  useLineTokens,
} from "../src/renderer/plugins/factory/factory-tokens-view.js";
import type { ProjectTasksApi } from "../src/renderer/plugins/tasks/project-tasks-session.js";
import type { ShownSnapshot } from "../src/renderer/shown-view.js";
import { elements } from "./support/hook-harness.js";

/** Opens no web link: these tests do not follow a pull request to GitHub. */
const noLink = async () => true;

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
type Node = ReturnType<typeof elements>[number];
const settle = async () => {
  for (let turn = 0; turn < 12; turn++) await Promise.resolve();
};
const text = (node: unknown): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
      ? node.map(text).join("")
      : node && typeof node === "object" && "props" in node
        ? text((node as Node).props.children)
        : "";
const call = (handler: unknown, ...args: unknown[]) => {
  if (typeof handler !== "function") throw new Error("No handler");
  return handler(...args);
};

afterEach(() => {
  harness().unmount();
});

const projectId = "01900000-0000-4000-8000-000000000010";
const taskId = "01900000-0000-4000-8000-000000000020";
const specId = "01900000-0000-4000-8000-000000000040";
const task = {
  id: taskId,
  specId,
  name: "Login",
  status: "factory-review",
  updatedAt: "2026-12-15T00:00:00.000Z",
} as unknown as ProjectTask;
const row: LineRow = {
  projectId,
  project: "app",
  specId,
  title: "Login",
  updatedAt: task.updatedAt,
  task,
};
const spent: FactorySpecTokens = {
  totalTokens: 152_340,
  stages: [
    { status: "factory-building", totalTokens: 120_000 },
    { status: "factory-review", totalTokens: 32_340 },
  ],
};
const tokenButtonOf = (tree: Node[]) =>
  tree.find((node) => node.props.className === "factory-line-tokens");

describe("Factory token counts", () => {
  it("shortens a count for a spec's card and writes it in full for its dialog", () => {
    expect(compactTokens(0)).toBe("0");
    expect(compactTokens(-3)).toBe("0");
    expect(compactTokens(999)).toBe("999");
    expect(compactTokens(1_000)).toBe("1K");
    expect(compactTokens(12_430)).toBe("12.4K");
    expect(compactTokens(310_400)).toBe("310K");
    expect(compactTokens(999_950)).toBe("1M");
    expect(compactTokens(2_140_000)).toBe("2.1M");
    expect(compactTokens(999_950_000)).toBe("1B");
    expect(exactTokens(152_340.4)).toBe("152,340");
    expect(tokenButton("Login", 12_430)).toEqual({
      text: "12.4K",
      label: "12,430 tokens spent on Login. Show by stage",
    });
    expect(lineTokens({ specs: [{ specId, totalTokens: 7 }] }).get(specId)).toBe(7);
    expect(stageRows(spent)).toEqual([
      { stage: "Active", tokens: "120,000" },
      { stage: "Review", tokens: "32,340" },
    ]);
  });

  it("tells an unchanged read of tokens from one that moved", () => {
    const shown = new Map([
      [specId, 5],
      ["other", 9],
    ]);
    expect(sameLineTokens(undefined, new Map())).toBe(false);
    expect(sameLineTokens(shown, new Map([...shown].reverse()))).toBe(true);
    expect(sameLineTokens(shown, new Map([[specId, 5]]))).toBe(false);
    expect(sameLineTokens(shown, new Map([...shown, [specId, 6]]))).toBe(false);
    expect(
      sameLineTokens(
        shown,
        new Map([
          [specId, 5],
          ["another", 9],
        ]),
      ),
    ).toBe(false);
    expect(sameLineTokens(new Map(), new Map())).toBe(true);

    expect(sameSpecTokens(spent, structuredClone(spent))).toBe(true);
    expect(sameSpecTokens(spent, { ...spent, totalTokens: 152_341 })).toBe(false);
    expect(sameSpecTokens(spent, { ...spent, stages: spent.stages.slice(0, 1) })).toBe(false);
    expect(
      sameSpecTokens(spent, {
        ...spent,
        stages: [spent.stages[0], { status: "factory-review", totalTokens: 1 }],
      } as FactorySpecTokens),
    ).toBe(false);
    expect(
      sameSpecTokens(spent, {
        ...spent,
        stages: [spent.stages[0], { status: "factory-building", totalTokens: 32_340 }],
      } as FactorySpecTokens),
    ).toBe(false);
  });

  it("shows each spec's running total under its title, which opens its breakdown", () => {
    const onOpen = vi.fn();
    const other = { ...row, specId: "other", title: "Search", task: { ...task, id: "t2" } };
    const group: LineGroup = { stage: "factory-review", name: "In review", rows: [row, other] };
    const tree = elements(
      harness().render(() =>
        FactoryLineStage({
          group,
          openLink: noLink,
          onOpenSpec: vi.fn(),
          tokens: { spent: new Map([[specId, 12_430]]), onOpen },
        }),
      ),
    );
    const buttons = tree.filter((node) => node.props.className === "factory-line-tokens");
    // A spec that has spent none shows no count: "0 tokens" on every draft says nothing.
    expect(buttons.map(text)).toEqual(["12.4K"]);
    expect(buttons[0]?.props.children).toMatchObject([
      { props: { name: "business-metrics" } },
      "12.4K",
    ]);
    expect(buttons[0]?.props).toMatchObject({
      "aria-label": "12,430 tokens spent on Login. Show by stage",
      "aria-haspopup": "dialog",
    });
    call(buttons[0]?.props.onClick);
    expect(onOpen).toHaveBeenCalledWith(row);
    harness().unmount();
    // Before the first read, the line shows no totals.
    const plain = elements(
      harness().render(() => FactoryLineStage({ group, openLink: noLink, onOpenSpec: vi.fn() })),
    );
    expect(tokenButtonOf(plain)).toBeUndefined();
  });

  it("lists each stage with tokens and the total, or says none were spent", () => {
    const table = elements(TokenTable({ value: spent }));
    expect(text(table.find((node) => node.type === "thead"))).toBe("StageEstimated tokens");
    expect(text(table.find((node) => node.type === "tbody"))).toBe("Active120,000Review32,340");
    expect(text(table.find((node) => node.type === "tfoot"))).toBe("Total152,340");
    expect(text(TokenTable({ value: { totalTokens: 0, stages: [] } }))).toBe(
      "No tokens spent yet.",
    );
  });

  it("reads a spec's tokens into a dialog, again while it is open, keeping them on a failed read", async () => {
    vi.useFakeTimers();
    try {
      const specTokens = vi.fn(async () => spent);
      const onClose = vi.fn();
      // The page's api is one object for good, as the adapter keeps it.
      const reading = { specTokens };
      const show = (api: Pick<FactoryApi, "specTokens"> = reading) =>
        elements(harness().render(() => FactoryTokens({ api, databaseEpoch: 3, row, onClose })));
      let tree = show();
      const modal = tree.find((node) => node.type === Modal);
      expect(modal?.props).toMatchObject({ title: "app: Login", passive: true, size: "sm" });
      expect(text(tree)).toContain("Reading the spec's tokens");
      await settle();
      expect(specTokens).toHaveBeenCalledWith({ databaseEpoch: 3, projectId, taskId });
      tree = show();
      const shownValue = tree.find((node) => node.type === TokenTable)?.props.value;
      expect(shownValue).toEqual(spent);
      // An unchanged read keeps the numbers already shown, so the dialog does not re-render.
      specTokens.mockResolvedValueOnce(structuredClone(spent));
      await vi.advanceTimersByTimeAsync(SPEC_TOKENS_REFRESH_MS);
      await settle();
      expect(show().find((node) => node.type === TokenTable)?.props.value).toBe(shownValue);
      specTokens.mockRejectedValueOnce(new Error("No database."));
      await vi.advanceTimersByTimeAsync(SPEC_TOKENS_REFRESH_MS);
      await settle();
      expect(specTokens).toHaveBeenCalledTimes(3);
      expect(show().find((node) => node.type === TokenTable)?.props.value).toEqual(spent);
      call(modal?.props.onClose);
      expect(onClose).toHaveBeenCalledOnce();
      harness().unmount();
      // Closing stops the reads.
      await vi.advanceTimersByTimeAsync(SPEC_TOKENS_REFRESH_MS * 2);
      expect(specTokens).toHaveBeenCalledTimes(3);

      const failing = {
        specTokens: async (): Promise<FactorySpecTokens> => {
          throw new Error("No database.");
        },
      };
      show(failing);
      await settle();
      expect(show(failing).find((node) => node.type === ErrorNotice)?.props.message).toBe(
        "Could not read the spec's tokens. No database.",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads every spec's tokens for the line, and again while it is shown", async () => {
    vi.useFakeTimers();
    try {
      const tokens = vi.fn(
        async (): Promise<FactoryTokensRead> => ({ specs: [{ specId, totalTokens: 5 }] }),
      );
      const api = { tokens };
      const use = (epoch: number | undefined) =>
        harness().render(() => useLineTokens(api, epoch, "a"));
      expect(use(undefined)).toBeUndefined();
      expect(tokens).not.toHaveBeenCalled();
      harness().unmount();
      use(3);
      await settle();
      const shown = use(3);
      expect(shown?.get(specId)).toBe(5);
      // An unchanged read keeps the Map shown, so a hidden Factory page does not re-render.
      await vi.advanceTimersByTimeAsync(LINE_TOKENS_REFRESH_MS);
      await settle();
      expect(tokens).toHaveBeenCalledTimes(2);
      expect(use(3)).toBe(shown);
      // A read that moved a total shows the new totals.
      tokens.mockResolvedValueOnce({ specs: [{ specId, totalTokens: 8 }] });
      await vi.advanceTimersByTimeAsync(LINE_TOKENS_REFRESH_MS);
      await settle();
      expect(use(3)?.get(specId)).toBe(8);
      // A failed read keeps the totals shown.
      tokens.mockRejectedValueOnce(new Error("No database."));
      await vi.advanceTimersByTimeAsync(LINE_TOKENS_REFRESH_MS);
      await settle();
      expect(tokens).toHaveBeenCalledTimes(4);
      expect(use(3)?.get(specId)).toBe(8);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens a spec's tokens from the Factory page and closes them", async () => {
    const all: AllProjectTasks = { boards: [{ projectId, tasks: [task] }], omitted: 0 } as never;
    const api = {
      allTasks: vi.fn(async () => all),
      // The line reads the Factory of a project with specs from Queued on, for their provider.
      get: vi.fn(async () => ({ enabled: false, revision: 1, settings: {}, items: [] })),
      // The line draws without its gates when they cannot be read.
      line: vi.fn(async () => Promise.reject(new Error("Not read."))),
      tokens: vi.fn(async () => ({ specs: [{ specId, totalTokens: 9 }] })),
      specTokens: vi.fn(async () => spent),
    } as unknown as FactoryApi;
    const snapshot = {
      databaseEpoch: 3,
      knownProjects: [
        {
          id: projectId,
          instanceId: projectId,
          path: "/code/app",
          openedAt: "2026-12-01T00:00:00.000Z",
          loaded: { active: true, chatIds: [], workerIds: [] },
        },
      ],
      pluginRevisions: { factory: 1 },
    } as unknown as ShownSnapshot;
    const page = () =>
      elements(
        harness().render(() =>
          FactoryPage({
            specSelection: useFactorySpecSelection("db"),
            openLink: noLink,
            api,
            tasks: {} as ProjectTasksApi,
            snapshot,
            onOpenProject: vi.fn(),
          }),
        ),
      );
    page();
    await settle();
    let tree = page();
    const shown = tree.find((node) => node.type === FactoryLineWork)?.props.tokens as
      | LineTokens
      | undefined;
    expect(shown?.spent.get(specId)).toBe(9);
    expect(tree.some((node) => node.type === FactoryTokens)).toBe(false);
    call(shown?.onOpen, row);
    tree = page();
    const dialog = tree.find((node) => node.type === FactoryTokens);
    expect(dialog?.props).toMatchObject({ databaseEpoch: 3, row });
    call(dialog?.props.onClose);
    expect(page().some((node) => node.type === FactoryTokens)).toBe(false);
  });
});
