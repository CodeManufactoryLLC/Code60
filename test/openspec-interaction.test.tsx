import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  OpenSpecChange,
  OpenSpecOverview,
  OpenSpecSpec,
  Snapshot,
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
  return { ...actual, ...runtime.current.hooks };
});

import { ErrorNotice } from "../src/renderer/error-notice.js";
import { PageTitle } from "../src/renderer/page-title.js";
import {
  NewChangeDialog,
  ValidationResults,
} from "../src/renderer/plugins/openspec/openspec-actions.js";
import type { OpenSpecApi } from "../src/renderer/plugins/openspec/openspec-api.js";
import {
  ChangeDetails,
  OpenSpecPage,
  SpecDetails,
} from "../src/renderer/plugins/openspec/openspec-page.js";
import { ProjectFilter } from "../src/renderer/plugins/projects.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
type Props = Record<string, unknown>;
type Node = ReturnType<typeof elements>[number];
const settle = async () => {
  for (let turn = 0; turn < 8; turn++) await Promise.resolve();
};
const text = (node: unknown): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
      ? node.map(text).join("")
      : node && typeof node === "object" && "props" in node
        ? text((node as Node).props.children)
        : "";

const projectId = "01900000-0000-4000-8000-000000000010";
const otherId = (index: number) =>
  `01900000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`;
const overview: OpenSpecOverview = {
  found: true,
  changes: [
    { name: "add-two-factor", done: 2, total: 4, modified: "2026-12-01", capabilities: ["auth"] },
    { name: "rename-plans", done: 0, total: 0, modified: "2026-11-30", capabilities: [] },
  ],
  archived: [{ name: "2026-11-02-add-sign-in", modified: "2026-11-02" }],
  specs: [{ name: "auth", title: "auth Specification", requirements: 2 }],
  truncated: false,
};
const change = (name: string): OpenSpecChange => ({
  name,
  archived: false,
  proposal: "## Why",
  design: null,
  tasks: null,
  deltas: [],
  skipped: [],
});
const spec: OpenSpecSpec = {
  name: "auth",
  markdown: "# auth",
  document: { title: "auth Specification", preamble: "", requirements: [], deltas: [] },
};

afterEach(() => {
  harness().unmount();
});

/** `others` adds projects named /code/<name> after the active one, each with a fixed ID. */
function setup(result: Partial<OpenSpecApi> = {}, others: readonly string[] = []) {
  const api = {
    overview: vi.fn(async () => overview),
    change: vi.fn(async (request: { name: string }) => change(request.name)),
    spec: vi.fn(async () => spec),
    openWebLink: vi.fn(async () => true),
    cli: vi.fn(async () => ({ installed: true, version: "1.14.2", tested: "1.14.2" as const })),
    validate: vi.fn(async () => ({ items: [] })),
    archive: vi.fn(
      async (): Promise<{ archivedAs: string } | null> => ({
        archivedAs: "2026-12-05-add-two-factor",
      }),
    ),
    create: vi.fn(async (request: { name: string }) => ({ name: request.name })),
    ...result,
  };
  const known = [
    { id: projectId, path: "/code/app" },
    ...others.map((name, index) => ({ id: otherId(index), path: `/code/${name}` })),
  ];
  const snapshot = {
    databaseEpoch: 3,
    // app is loaded, under a runtime ID equal to its stored one; the others are not.
    knownProjects: known.map((entry) => ({
      ...entry,
      openedAt: "2026-12-01T00:00:00.000Z",
      ...(entry.id === projectId
        ? {
            instanceId: projectId,
            loaded: { active: true, chatIds: [], workerIds: [] },
          }
        : {}),
    })),
  } as unknown as Snapshot;
  let tree: Node[] = [];
  const render = (active = true) => {
    tree = elements(
      harness().render(() =>
        OpenSpecPage({ api: api as OpenSpecApi, snapshot, active, onOpenProject() {} }),
      ),
    );
    return tree;
  };
  const find = (type: unknown) => tree.find((node) => node.type === type)?.props as Props;
  const items = () => tree.filter((node) => node.props.className === "openspec-item");
  /** Runs `action` from the More actions menu on the row for change `name`. */
  const rowAction = (name: string, action: string) => {
    const menu = tree.find((node) => node.props.label === `More actions for ${name}`);
    const groups = (menu?.props.groups ?? []) as { label: string; run(): void }[][];
    const item = groups.flat().find((entry) => entry.label === action);
    if (!item) throw new Error(`No ${action} for ${name}`);
    return item.run;
  };
  return { api, render, find, items, rowAction };
}

describe("OpenSpec page", () => {
  it("lists changes for the active project and opens the first one", async () => {
    const page = setup();
    page.render();
    await settle();
    page.render();
    await settle();
    page.render();
    const identity = { projectId, databaseEpoch: 3 };
    expect(page.api.overview).toHaveBeenCalledWith(identity);
    expect(page.items().map((item) => text(item))).toEqual([
      "add-two-factor2 of 4 tasks done",
      "rename-plansNo tasks",
    ]);
    expect(page.items()[0]?.props["aria-current"]).toBe("true");
    expect(page.api.change).toHaveBeenCalledWith({
      ...identity,
      name: "add-two-factor",
      archived: false,
    });
    expect(page.find(ChangeDetails)).toMatchObject({ change: change("add-two-factor") });
  });

  it("reads the folder again when the page is shown again", async () => {
    const page = setup();
    page.render();
    await settle();
    page.render(true);
    expect(page.api.overview).toHaveBeenCalledTimes(1);
    page.render(false);
    page.render(true);
    page.render(true);
    expect(page.api.overview).toHaveBeenCalledTimes(2);
  });

  it("switches to specs and archived changes and refreshes on request", async () => {
    const page = setup();
    page.render();
    await settle();
    page.render();
    const bar = elements((page.find(PageTitle) as { actionBarItems: unknown }).actionBarItems);
    const switcher = bar.find((node) => node.props["aria-label"] === "OpenSpec view");
    const choose = switcher?.props.onChange as (value: { name: string }) => void;
    choose({ name: "specs" });
    page.render();
    await settle();
    page.render();
    expect(page.api.spec).toHaveBeenCalledWith({ projectId, databaseEpoch: 3, name: "auth" });
    expect(page.find(SpecDetails)).toMatchObject({ spec });
    choose({ name: "archive" });
    page.render();
    await settle();
    expect(page.api.change).toHaveBeenLastCalledWith({
      projectId,
      databaseEpoch: 3,
      name: "2026-11-02-add-sign-in",
      archived: true,
    });
    const calls = vi.mocked(page.api.overview).mock.calls.length;
    const refresh = elements(
      (page.find(PageTitle) as { actionBarItems: unknown }).actionBarItems,
    ).find((node) => node.props.ariaLabel === "Refresh OpenSpec");
    expect(refresh?.props.lastCheckedAt).toEqual(expect.any(Number));
    const onRefresh = refresh?.props.onRefresh as (() => void) | undefined;
    if (!onRefresh) throw new Error("No Refresh OpenSpec action");
    onRefresh();
    page.render();
    expect(page.api.overview).toHaveBeenCalledTimes(calls + 1);
  });

  it("opens a change the user selects and ignores an answer that arrives too late", async () => {
    let finishFirst: ((value: OpenSpecChange) => void) | undefined;
    const page = setup({
      change: vi.fn(
        (request: { name: string }) =>
          new Promise<OpenSpecChange>((resolve) => {
            if (request.name === "add-two-factor") finishFirst = resolve;
            else resolve(change(request.name));
          }),
      ),
    });
    page.render();
    await settle();
    page.render();
    const second = page.items()[1]?.props.onClick as () => void;
    second();
    page.render();
    await settle();
    page.render();
    finishFirst?.(change("add-two-factor"));
    await settle();
    page.render();
    expect(page.find(ChangeDetails)).toMatchObject({ change: { name: "rename-plans" } });
  });

  it("explains a project without an openspec folder and shows read failures", async () => {
    const empty = setup({ overview: vi.fn(async () => ({ ...overview, found: false })) });
    empty.render();
    await settle();
    expect(text(empty.render())).toContain("app has no openspec folder. Run openspec init");
    harness().unmount();
    const failing = setup({
      overview: vi.fn(async () => {
        throw new Error("Permission denied");
      }),
    });
    failing.render();
    await settle();
    failing.render();
    expect(failing.find(ErrorNotice)).toEqual({
      message: "Could not read the openspec folder. Permission denied.",
    });
  });

  it("validates, archives and creates changes, then reads the folder again", async () => {
    const page = setup();
    const load = async () => {
      page.render();
      await settle();
      page.render();
      await settle();
      return page.render();
    };
    await load();
    const title = () =>
      page.find(PageTitle) as {
        primaryAction: { disabled: boolean; run(): void };
        actions: { id: string; disabled: boolean; run(): void }[];
      };
    const rendered = async () => {
      page.render();
      await settle();
      page.render();
    };
    // Validate all.
    title()
      .actions.find((action) => action.id === "openspec-validate")
      ?.run();
    await rendered();
    expect(page.api.validate).toHaveBeenCalledWith({ projectId, databaseEpoch: 3 });
    expect(page.find(ValidationResults)).toMatchObject({ result: { items: [] } });
    // Validate and archive the selected change.
    page.rowAction("add-two-factor", "Validate")();
    await rendered();
    expect(page.api.validate).toHaveBeenLastCalledWith({
      projectId,
      databaseEpoch: 3,
      name: "add-two-factor",
    });
    const reads = vi.mocked(page.api.overview).mock.calls.length;
    page.rowAction("add-two-factor", "Archive")();
    await rendered();
    expect(page.api.archive).toHaveBeenCalledWith({
      projectId,
      databaseEpoch: 3,
      name: "add-two-factor",
    });
    expect(vi.mocked(page.api.overview).mock.calls.length).toBeGreaterThan(reads);
    // Results from before the archive no longer describe the folder.
    expect(page.find(ValidationResults)).toBeUndefined();
    // New change, after validating again.
    await load();
    page.rowAction("add-two-factor", "Validate")();
    await rendered();
    expect(page.find(ValidationResults)).toBeDefined();
    title().primaryAction.run();
    page.render();
    const dialog = page.find(NewChangeDialog) as {
      taken: string[];
      onCreate(request: { name: string }): void;
    };
    expect(dialog.taken).toEqual(["add-two-factor", "rename-plans"]);
    dialog.onCreate({ name: "add-search" });
    await rendered();
    expect(page.api.create).toHaveBeenCalledWith({
      projectId,
      databaseEpoch: 3,
      name: "add-search",
    });
    expect(page.find(NewChangeDialog)).toBeUndefined();
    expect(page.find(ValidationResults)).toBeUndefined();
  });

  it("reports a failed action and keeps commands off when openspec is missing", async () => {
    const page = setup({
      cli: vi.fn(async () => ({ installed: false, version: null, tested: "1.14.2" as const })),
    });
    page.render();
    await settle();
    page.render();
    await settle();
    const tree = page.render();
    const title = page.find(PageTitle) as {
      primaryAction: { disabled: boolean };
      actions: { id: string; disabled: boolean }[];
    };
    expect(title.primaryAction.disabled).toBe(true);
    expect(title.actions.find((action) => action.id === "openspec-validate")?.disabled).toBe(true);
    expect(text(tree)).toContain("npm install -g @fission-ai/openspec");

    harness().unmount();
    const failing = setup({
      validate: vi.fn(async () => {
        throw new Error("The openspec validate command failed: boom");
      }),
    });
    failing.render();
    await settle();
    failing.render();
    await settle();
    failing.render();
    (failing.find(PageTitle) as { actions: { id: string; run(): void }[] }).actions
      .find((action) => action.id === "openspec-validate")
      ?.run();
    failing.render();
    await settle();
    failing.render();
    expect(failing.find(ErrorNotice)).toEqual({
      message: "Could not validate. The openspec validate command failed: boom.",
    });
  });
});

describe("OpenSpec page with several projects", () => {
  const other: OpenSpecOverview = {
    ...overview,
    changes: [{ name: "add-search", done: 1, total: 3, modified: "2026-12-02", capabilities: [] }],
    specs: [],
    archived: [],
  };
  const byProject = (request: { projectId: string }) =>
    Promise.resolve(request.projectId === projectId ? overview : other);
  const load = async (page: ReturnType<typeof setup>) => {
    page.render();
    await settle();
    page.render();
    await settle();
    return page.render();
  };
  const title = (page: ReturnType<typeof setup>) =>
    page.find(PageTitle) as {
      primaryAction: { disabled: boolean; run(): void };
      actions: { id: string; disabled: boolean; reason?: string; run(): void }[];
      actionBarItems: unknown;
    };

  it("lists every project's changes under its name and acts on an item's own project", async () => {
    const page = setup({ overview: vi.fn(byProject) }, ["other"]);
    const tree = await load(page);
    expect(page.api.overview).toHaveBeenCalledWith({ projectId, databaseEpoch: 3 });
    expect(page.api.overview).toHaveBeenCalledWith({ projectId: otherId(0), databaseEpoch: 3 });
    expect(tree.filter((node) => node.props.className === "openspec-group-name").map(text)).toEqual(
      ["app", "other"],
    );
    expect(page.items().map((item) => text(item))).toEqual([
      "add-two-factor2 of 4 tasks done",
      "rename-plansNo tasks",
      "add-search1 of 3 tasks done",
    ]);
    // The view switcher counts every project's folder.
    const bar = elements(title(page).actionBarItems);
    expect(
      bar.filter((node) => node.props.name === "changes").map((node) => node.props.text),
    ).toEqual(["Changes (3)"]);
    // Validate all needs one project.
    const all = title(page).actions.find((action) => action.id === "openspec-validate");
    expect(all).toMatchObject({
      disabled: true,
      reason: "Choose a project to validate all of its changes and specs",
    });
    const third = page.items()[2];
    if (!third) throw new Error("No third item");
    (third.props.onClick as () => void)();
    page.render();
    await settle();
    page.render();
    expect(page.api.change).toHaveBeenLastCalledWith({
      projectId: otherId(0),
      databaseEpoch: 3,
      name: "add-search",
      archived: false,
    });
    page.rowAction("add-search in other", "Validate")();
    page.render();
    await settle();
    expect(page.api.validate).toHaveBeenCalledWith({
      projectId: otherId(0),
      databaseEpoch: 3,
      name: "add-search",
    });
    // Filtering to one project reads only its folder and lists it without a heading.
    const filter = bar.find((node) => node.type === ProjectFilter);
    if (!filter) throw new Error("No project filter");
    (filter.props.onChoose as (value: string) => void)(otherId(0));
    vi.mocked(page.api.overview).mockClear();
    const filtered = await load(page);
    expect(page.api.overview).toHaveBeenCalledExactlyOnceWith({
      projectId: otherId(0),
      databaseEpoch: 3,
    });
    expect(filtered.some((node) => node.props.className === "openspec-group-name")).toBe(false);
    expect(page.items().map((item) => text(item))).toEqual(["add-search1 of 3 tasks done"]);
  });

  it("asks which project a new change goes in", async () => {
    const page = setup({ overview: vi.fn(byProject) }, ["other"]);
    await load(page);
    title(page).primaryAction.run();
    page.render();
    const dialog = () =>
      page.find(NewChangeDialog) as {
        taken: string[];
        project: { value: { id: string }; projects: { id: string }[]; onChoose(id: string): void };
        onCreate(request: { name: string }): void;
      };
    // It starts on the selected item's project.
    expect(dialog().project.value.id).toBe(projectId);
    expect(dialog().project.projects.map((entry) => entry.id)).toEqual([projectId, otherId(0)]);
    expect(dialog().taken).toEqual(["add-two-factor", "rename-plans"]);
    dialog().project.onChoose(otherId(0));
    page.render();
    expect(dialog().taken).toEqual(["add-search"]);
    dialog().onCreate({ name: "add-export" });
    page.render();
    await settle();
    expect(page.api.create).toHaveBeenCalledWith({
      projectId: otherId(0),
      databaseEpoch: 3,
      name: "add-export",
    });
  });

  it("reads four folders at a time, leaves out projects without one and names each failure", async () => {
    const pending = new Map<string, (value: OpenSpecOverview) => void>();
    const page = setup(
      {
        overview: vi.fn(
          (request: { projectId: string }) =>
            new Promise<OpenSpecOverview>((resolve, reject) => {
              if (request.projectId === otherId(4)) reject(new Error("Permission denied"));
              else pending.set(request.projectId, resolve);
            }),
        ),
      },
      ["b", "c", "d", "e", "f"],
    );
    page.render();
    await settle();
    expect(page.api.overview).toHaveBeenCalledTimes(4);
    expect(text(page.render())).toContain("Reading the openspec folders of 6 more projects…");
    // The first project has a folder; every other one has none or cannot be read.
    pending.get(projectId)?.(overview);
    await settle();
    for (const index of [0, 1, 2, 3]) {
      await settle();
      pending.get(otherId(index))?.({ ...overview, found: false });
    }
    await settle();
    await settle();
    const tree = page.render();
    expect(page.api.overview).toHaveBeenCalledTimes(6);
    expect(text(tree)).not.toContain("Reading the openspec folders");
    expect(tree.filter((node) => node.props.className === "openspec-group-name").map(text)).toEqual(
      ["app"],
    );
    expect(
      tree.filter((node) => node.type === ErrorNotice).map((node) => node.props.message),
    ).toEqual(["Could not read the openspec folder of f. Permission denied."]);
  });

  it("says when no project has an openspec folder", async () => {
    const page = setup({ overview: vi.fn(async () => ({ ...overview, found: false })) }, ["other"]);
    const tree = await load(page);
    expect(text(tree)).toContain("No project has an openspec folder. Run openspec init");
    expect(title(page).primaryAction.disabled).toBe(true);
  });
});
