import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AllProjectTasks,
  FACTORY_DEFAULT_SETTINGS,
  type Factory,
  type ProjectTask,
  type ProjectTaskStatus,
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
    // The line keeps its re-render counter in a reducer.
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
import { FactoryLineStage } from "../src/renderer/plugins/factory/factory-line-view.js";
import { FactoryLineWork } from "../src/renderer/plugins/factory/factory-line-work.js";
import { FactoryPage } from "../src/renderer/plugins/factory/factory-page.js";
import { useFactorySpecSelection } from "../src/renderer/plugins/factory/factory-spec-dialog.js";
import {
  FactoryStream,
  hasStream,
  REVIEW_STREAM_REFRESH_MS,
  ReviewStreamText,
  streamWorkflow,
} from "../src/renderer/plugins/factory/factory-stream.js";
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

afterEach(() => {
  harness().unmount();
});

/** Calls a handler prop, failing the test when it is missing. */
const call = (handler: unknown, ...args: unknown[]) => {
  if (typeof handler !== "function") throw new Error("No handler");
  return handler(...args);
};

const projectId = "01900000-0000-4000-8000-000000000010";
const taskId = "01900000-0000-4000-8000-000000000020";
const workflowId = "01900000-0000-4000-8000-000000000030";
const task = {
  id: taskId,
  specId: "login-spec",
  name: "Login",
  status: "factory-review",
  updatedAt: "2026-12-15T00:00:00.000Z",
} as unknown as ProjectTask;
const row: LineRow = {
  projectId,
  project: "app",
  specId: "login-spec",
  title: "Login",
  updatedAt: task.updatedAt,
  task,
};
const factory = (items: Factory["items"]): Factory => ({
  enabled: true,
  revision: 1,
  settings: FACTORY_DEFAULT_SETTINGS,
  items,
});
const built = factory([{ taskId, specId: "01900000-0000-4000-8000-000000000040", workflowId }]);
const watch = (tree: Node[]) =>
  tree.find((node) => node.props["aria-label"] === "Watch Login" && "onClick" in node.props);

describe("Factory stage streams", () => {
  it("offers a stream for every stage that runs work, and none before the build", () => {
    const shown: ProjectTaskStatus[] = [
      "factory-building",
      "factory-review",
      "factory-deploying",
      "factory-attention",
      "done",
    ];
    for (const stage of shown) expect(hasStream(stage, row)).toBe(true);
    for (const stage of ["spec", "ready", "factory-queued"] as const)
      expect(hasStream(stage, row)).toBe(false);
    // A spec run by hand has a stream only once its workflow is known.
    expect(hasStream("running", row)).toBe(false);
    const run = { id: workflowId } as NonNullable<LineRow["run"]>;
    expect(hasStream("running", { ...row, run })).toBe(true);
  });

  it("puts Watch on each spec card with a stream, one click from the line", () => {
    const onWatch = vi.fn();
    const review: LineGroup = { stage: "factory-review", name: "In review", rows: [row] };
    const stage = elements(
      harness().render(() =>
        FactoryLineStage({ group: review, openLink: noLink, onOpenSpec: vi.fn(), onWatch }),
      ),
    );
    const button = watch(stage);
    expect(button?.props).toMatchObject({ title: "Watch", "aria-haspopup": "dialog" });
    call(button?.props.onClick);
    expect(onWatch).toHaveBeenCalledWith(row);
    harness().unmount();
    // Queued runs nothing, and a line without Watch offers none.
    const queued = elements(
      harness().render(() =>
        FactoryLineStage({
          group: {
            stage: "factory-queued",
            name: "Queued",
            rows: [{ ...row, task: { ...task, status: "factory-queued" } }],
          },
          openLink: noLink,
          onOpenSpec: vi.fn(),
          onWatch,
        }),
      ),
    );
    expect(watch(queued)).toBeUndefined();
    harness().unmount();
    const plain = elements(
      harness().render(() =>
        FactoryLineStage({ group: review, openLink: noLink, onOpenSpec: vi.fn() }),
      ),
    );
    expect(watch(plain)).toBeUndefined();
  });

  it("finds the workflow that records a spec's stream", async () => {
    const get = vi.fn(async () => built);
    // The workflow the line already read comes first, without asking the Factory.
    const run = { id: "read-run" } as NonNullable<LineRow["run"]>;
    expect(await streamWorkflow({ get }, 3, { ...row, run })).toBe("read-run");
    expect(get).not.toHaveBeenCalled();
    expect(await streamWorkflow({ get }, 3, row)).toBe(workflowId);
    expect(get).toHaveBeenCalledWith({ databaseEpoch: 3, projectId });
    expect(await streamWorkflow({ get: async () => factory([]) }, 3, row)).toBeUndefined();
  });

  it("shows the workflow's live view in a dialog, or says why it cannot", async () => {
    const workflow = vi.fn((id: string, active: boolean) => `view ${id} ${active}`);
    const onClose = vi.fn();
    const show = (api: Pick<FactoryApi, "get">) =>
      elements(
        harness().render(() =>
          FactoryStream({
            api: { ...api, reviewStream: async () => null },
            databaseEpoch: 3,
            row,
            workflow,
            onClose,
          }),
        ),
      );
    let tree = show({ get: async () => built });
    const modal = tree.find((node) => node.type === Modal);
    expect(modal?.props).toMatchObject({ title: "app: Login", passive: true, size: "lg" });
    expect(text(tree)).toContain("Reading the spec's workflow");
    await settle();
    tree = show({ get: async () => built });
    expect(text(tree)).toContain(`view ${workflowId} true`);
    call(modal?.props.onClose);
    expect(onClose).toHaveBeenCalledOnce();
    harness().unmount();

    show({ get: async () => factory([]) });
    await settle();
    expect(text(show({ get: async () => factory([]) }))).toContain(
      "No workflow has run for this spec yet.",
    );
    harness().unmount();

    const failing = {
      get: async () => {
        throw new Error("No database.");
      },
    };
    show(failing);
    await settle();
    const failed = show(failing).find((node) => node.type === ErrorNotice);
    expect(failed?.props.message).toBe("Could not read the spec's workflow. No database.");
  });

  it("shows the reviewer's text above the workflow while its review runs, as plain text", async () => {
    vi.useFakeTimers();
    try {
      const written = "Reading **inbox.ts**. [Approve](https://evil.example)";
      let answer: { text: string; truncated: boolean } | null = { text: written, truncated: false };
      const reviewStream = vi.fn(async () => answer);
      const api = { get: async () => built, reviewStream };
      const workflow = vi.fn(() => "view");
      const show = (shown: LineRow = row) =>
        elements(
          harness().render(() =>
            FactoryStream({ api, databaseEpoch: 3, row: shown, workflow, onClose: vi.fn() }),
          ),
        );
      show();
      await settle();
      expect(reviewStream).toHaveBeenCalledWith({ databaseEpoch: 3, projectId, taskId });
      let tree = show();
      const shownText = tree.find((node) => node.type === ReviewStreamText);
      expect(shownText?.props.stream).toEqual({ text: written, truncated: false });
      // It comes before the workflow's view.
      const children = tree.find((node) => node.type === Modal)?.props.children as unknown[];
      expect(children.findIndex((child) => (child as Node)?.type === ReviewStreamText)).toBe(0);
      // Plain text only: no link and no markdown, just a preformatted block of the words.
      const body = elements(ReviewStreamText({ stream: { text: written, truncated: true } }));
      expect(body.some((node) => node.type === "a")).toBe(false);
      expect(body.find((node) => node.type === "pre")?.props.children).toBe(written);
      expect(text(body)).toContain("Only its latest text is shown.");
      expect(text(ReviewStreamText({ stream: { text: "", truncated: false } }))).not.toContain(
        "latest",
      );

      // It reads again on its own, and the text goes once the review ends.
      answer = null;
      await vi.advanceTimersByTimeAsync(REVIEW_STREAM_REFRESH_MS);
      await settle();
      expect(reviewStream).toHaveBeenCalledTimes(2);
      tree = show();
      expect(tree.some((node) => node.type === ReviewStreamText)).toBe(false);

      // A failed read keeps what was shown, and the next read tries again.
      reviewStream.mockRejectedValueOnce(new Error("No database."));
      await vi.advanceTimersByTimeAsync(REVIEW_STREAM_REFRESH_MS);
      await settle();
      expect(reviewStream).toHaveBeenCalledTimes(3);
      harness().unmount();

      // A spec that can no longer be in review is not read, and closing stops the reads.
      reviewStream.mockClear();
      show({ ...row, task: { ...task, status: "done" } });
      await vi.advanceTimersByTimeAsync(REVIEW_STREAM_REFRESH_MS * 2);
      expect(reviewStream).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens Watch from the Factory page and closes it", async () => {
    const all: AllProjectTasks = { boards: [{ projectId, tasks: [task] }], omitted: 0 } as never;
    const api = {
      get: vi.fn(async () => built),
      allTasks: vi.fn(async () => all),
      // The line draws without its gates when they cannot be read.
      line: vi.fn(async () => Promise.reject(new Error("Not read."))),
      tokens: vi.fn(async () => ({ specs: [] })),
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
    const workflow = vi.fn(() => "view");
    const page = (withWorkflow: boolean) =>
      elements(
        harness().render(() =>
          FactoryPage({
            specSelection: useFactorySpecSelection("db"),
            openLink: noLink,
            api,
            tasks: {} as ProjectTasksApi,
            snapshot,
            onOpenProject: vi.fn(),
            ...(withWorkflow ? { workflow } : {}),
          }),
        ),
      );
    page(true);
    await settle();
    let tree = page(true);
    const onWatch = tree.find((node) => node.type === FactoryLineWork)?.props.onWatch;
    expect(typeof onWatch).toBe("function");
    expect(tree.some((node) => node.type === FactoryStream)).toBe(false);
    call(onWatch, row);
    tree = page(true);
    const stream = tree.find((node) => node.type === FactoryStream);
    expect(stream?.props).toMatchObject({ databaseEpoch: 3, row, workflow });
    call(stream?.props.onClose);
    expect(page(true).some((node) => node.type === FactoryStream)).toBe(false);
    harness().unmount();
    // Without a workflow view the line offers no Watch.
    const plain = page(false);
    expect(plain.find((node) => node.type === FactoryLineWork)?.props.onWatch).toBeUndefined();
  });
});
