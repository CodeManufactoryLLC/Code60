import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AllSpecs,
  FACTORY_DEFAULT_SETTINGS,
  renderSpecNew,
  renderSpecResync,
  renderSpecReviseStep,
  renderSpecWriteStep,
  type Spec,
  type SpecList,
  type WorkflowRecord,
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

import { SelectItemGroup } from "@carbon/react";
import { DropdownMenu } from "../src/renderer/carbon/dropdown-menu.js";
import { ErrorNotice } from "../src/renderer/error-notice.js";
import { ProjectFilter } from "../src/renderer/plugins/projects.js";
import {
  SpecBuild,
  SpecPullRequest,
  SpecStanding,
  SpecTabs,
} from "../src/renderer/plugins/specs/spec-overview.js";
import { type SpecsApi, specsApi } from "../src/renderer/plugins/specs/specs-api.js";
import {
  NewSpec,
  type SpecChatStatus,
  type SpecRunControls,
  SpecsPage,
  SpecView,
  type SpecWork,
  type SpecWorkflows,
} from "../src/renderer/plugins/specs/specs-page.js";
import type { ShownSnapshot } from "../src/renderer/shown-view.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
type Node = ReturnType<typeof elements>[number];
const invoke = (handler: unknown, ...args: unknown[]) => {
  if (typeof handler !== "function") throw new Error("No handler");
  return handler(...args);
};
/** The step request a node offers; fails the test when it has none. */
const sendOf = (props: Record<string, unknown> | undefined) => {
  const request = props?.request as { send(text: string): void } | undefined;
  if (!request) throw new Error("No step request");
  return request.send;
};
/** A page's elements, with what the open spec's tabs hold, which sits in a prop. */
const withPanels = (node: unknown): Node[] =>
  elements(node).flatMap((each) =>
    each.type === SpecTabs
      ? [each, ...Object.values(each.props.panels as object).flatMap(withPanels)]
      : [each],
  );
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

const projectId = "01900000-0000-4000-8000-000000000020";
const identity = { projectId, databaseEpoch: 3 };
const spec = (id: string, title: string): Spec => ({
  id,
  title,
  intent: "Show every run that needs me in one inbox.",
  requirements: [
    {
      id: "REQ-1.1",
      title: "List waiting runs",
      section: "Inbox",
      text: "When a run waits, the app shall list it.",
    },
  ],
  design: null,
  plan: null,
  steps: {
    intent: { status: "approved", approvedAt: "2026-12-06T10:00:00.000Z" },
    requirements: { status: "draft" },
    design: { status: "empty" },
    plan: { status: "empty" },
  },
  revision: 4,
  createdAt: "2026-12-06T09:00:00.000Z",
  updatedAt: "2026-12-06T11:00:00.000Z",
});
const first = spec("8f1d1d52-5a4c-4c35-9d9b-1b6f5b8f2a10", "Inbox alerts");
const second = spec("8f1d1d52-5a4c-4c35-9d9b-1b6f5b8f2a11", "Desktop alerts");
const other = "01900000-0000-4000-8000-000000000021";
/** A spec as the list of every project's specs names it: in `project`, by default the app. */
const summary = ({ id, title, steps, revision, updatedAt }: Spec, project = projectId) => ({
  id,
  title,
  steps,
  revision,
  updatedAt,
  projectId: project,
});
/** A loaded test project. It runs under a runtime ID equal to its stored one, for short fixtures. */
const loadedProject = (id: string, path: string, active = false) => ({
  id,
  instanceId: id,
  path,
  openedAt: "2026-12-01T00:00:00.000Z",
  loaded: { active, chatIds: [], workerIds: [] },
});
/** Two loaded projects: app (active) and other. */
const twoProjects = {
  knownProjects: [loadedProject(projectId, "/code/app", true), loadedProject(other, "/code/other")],
};
/** First in app, second in other. */
const bothProjects = () => ({
  listAll: vi.fn(
    async (): Promise<AllSpecs> => ({
      specs: [summary(first), summary(second, other)],
    }),
  ),
});

afterEach(() => {
  harness().unmount();
});

/** A fake of the application's spec chats; `state` changes what the next render sees. */
function chatPort(status: SpecChatStatus = "ready") {
  const state = { status, current: null as string | null };
  return {
    state,
    current: vi.fn(() => state.current),
    bar: vi.fn(() => "chat bar"),
    status: vi.fn(() => state.status),
    start: vi.fn(async () => {}),
    send: vi.fn(async () => {}),
  };
}

function setup(
  result: Partial<SpecsApi> = {},
  open = true,
  snapshotFields: Partial<ShownSnapshot> = {},
  chat?: ReturnType<typeof chatPort>,
  focus?: { project: string; specId: string },
  workflows?: SpecWorkflows,
  work?: SpecWork,
) {
  const api = {
    listAll: vi.fn(async (): Promise<AllSpecs> => ({ specs: [summary(first), summary(second)] })),
    get: vi.fn(async (request: { id: string }) => (request.id === second.id ? second : first)),
    approve: vi.fn(async () => first),
    delete: vi.fn(async (): Promise<{ deleted: true } | null> => ({ deleted: true })),
    openWebLink: vi.fn(async () => true),
    task: vi.fn(async (request: { id: string }) => ({
      id: "00000000-0000-4000-8000-0000000000aa",
      specId: request.id,
      status: "spec" as const,
      revision: 1,
      factoryOn: false,
    })),
    ...result,
  };
  const snapshot = {
    databaseEpoch: 3,
    knownProjects: open ? [loadedProject(projectId, "/code/app", true)] : [],
    pluginRevisions: { specs: 2 },
    ...snapshotFields,
  } as unknown as ShownSnapshot;
  const onOpenProject = vi.fn();
  let tree: Node[] = [];
  const render = () => {
    tree = withPanels(
      harness().render(() =>
        SpecsPage({
          api: api as SpecsApi,
          snapshot,
          active: true,
          focus,
          onOpenProject,
          chat,
          workflows,
          work,
        }),
      ),
    );
    return tree;
  };
  /** Renders until the list and the opened spec have both arrived. */
  const load = async () => {
    for (let pass = 0; pass < 3; pass++) {
      render();
      await settle();
    }
    return render();
  };
  const find = (type: unknown) => tree.find((node) => node.type === type)?.props;
  /** The page title's action bar: the project and spec pickers, Resync, New and Delete. */
  const actions = () =>
    elements(tree.find((node) => "actionBarItems" in node.props)?.props.actionBarItems);
  const picker = () => actions().find((node) => node.props.id === "specs-picker")?.props;
  /** The project filter, inside the selectors beside the spec picker. */
  const filter = () =>
    elements(
      actions().find((node) => String(node.props.className).startsWith("specs-selectors"))?.props
        .children,
    ).find((node) => node.type === ProjectFilter)?.props;
  const button = (label: string) =>
    [...actions(), ...tree].find((node) => text(node) === label && "onClick" in node.props)?.props;
  const action = (label: string) =>
    actions().find((node) => text(node) === label && "onClick" in node.props)?.props;
  const menu = () => actions().find((node) => node.type === DropdownMenu)?.props;
  return { api, onOpenProject, render, load, find, picker, filter, menu, button, action };
}

describe("Specs page", () => {
  it("asks for a project when none is open", () => {
    const page = setup({}, false);
    const tree = page.render();
    expect(text(tree.find((node) => node.type === "p"))).toBe("Open a project to see its specs.");
    const open = tree.find((node) => text(node) === "Open Project");
    invoke(open?.props.onClick);
    expect(page.onOpenProject).toHaveBeenCalled();
  });

  it("lists the project's specs and opens the first one", async () => {
    const page = setup();
    await page.load();
    expect(page.api.listAll).toHaveBeenCalledWith({ databaseEpoch: 3 });
    expect(page.picker()?.value).toBe(first.id);
    expect(page.api.get).toHaveBeenCalledWith({ ...identity, id: first.id });
    expect(page.find(SpecView)).toMatchObject({ spec: first, busy: false });
  });

  it("opens the spec the person selects", async () => {
    const page = setup();
    await page.load();
    invoke(page.picker()?.onChange, { target: { value: second.id } });
    await page.load();
    expect(page.api.get).toHaveBeenLastCalledWith({ ...identity, id: second.id });
    expect(page.find(SpecView)).toMatchObject({ spec: second });
  });

  it("opens the project and spec another page asks for", async () => {
    const page = setup(bothProjects(), true, twoProjects, undefined, {
      project: other,
      specId: second.id,
    });
    await page.load();
    expect(page.filter()?.value).toBe(other);
    expect(page.picker()?.value).toBe(second.id);
    expect(page.api.get).toHaveBeenLastCalledWith({
      projectId: other,
      databaseEpoch: 3,
      id: second.id,
    });
    expect(page.find(SpecView)).toMatchObject({ spec: second });
  });

  it("starts on a spec of the project shown in the app, where the chat writes its specs", async () => {
    const page = setup(bothProjects(), true, { ...twoProjects, projectId: other });
    await page.load();
    expect(page.filter()?.value).toBe("");
    expect(page.picker()?.value).toBe(second.id);
    expect(page.api.get).toHaveBeenCalledWith({
      projectId: other,
      databaseEpoch: 3,
      id: second.id,
    });
    expect(page.api.get).not.toHaveBeenCalledWith({ ...identity, id: first.id });
  });

  it("lists every project's specs grouped by project, and filters to one project", async () => {
    const page = setup(bothProjects(), true, twoProjects);
    await page.load();
    // One read lists both projects' specs, each under its project.
    expect(page.api.listAll).toHaveBeenCalledTimes(1);
    const groups = elements(page.picker()?.children).filter(
      (node) => node.type === SelectItemGroup,
    );
    expect(groups.map((group) => group.props.label)).toEqual(["app", "other"]);
    expect(page.filter()?.value).toBe("");
    expect(
      ((page.filter()?.projects ?? []) as { path: string }[]).map((entry) => entry.path),
    ).toEqual(["/code/app", "/code/other"]);
    // Opening other's spec works in other's project.
    invoke(page.picker()?.onChange, { target: { value: second.id } });
    await page.load();
    expect(page.api.get).toHaveBeenLastCalledWith({
      projectId: other,
      databaseEpoch: 3,
      id: second.id,
    });
    // Filtered to app, only app's spec is listed, ungrouped.
    invoke(page.filter()?.onChoose, projectId);
    await page.load();
    expect(elements(page.picker()?.children).map((node) => node.props.value)).toEqual([first.id]);
    expect(page.find(SpecView)).toMatchObject({ spec: first });
  });

  it("runs an approved plan in the spec's own project, whichever project is loaded (#613)", async () => {
    const at = "2026-12-06T12:00:00.000Z";
    const runnable: Spec = {
      ...first,
      plan: {
        stages: [
          {
            name: "Build",
            tasks: [
              {
                id: "T1",
                title: "List waiting runs",
                lane: "Lane A",
                requirementIds: ["REQ-1.1"],
                needs: [],
                details: "",
              },
            ],
          },
        ],
      },
      steps: {
        intent: { status: "approved", approvedAt: at },
        requirements: { status: "approved", approvedAt: at },
        design: { status: "approved", approvedAt: at },
        plan: { status: "approved", approvedAt: at },
      },
    };
    const workflows = {
      open: vi.fn(),
      start: vi.fn<SpecWorkflows["start"]>(),
    };
    const page = setup(
      {
        listAll: vi.fn(async (): Promise<AllSpecs> => ({ specs: [summary(runnable)] })),
        get: vi.fn(async () => runnable),
        linkRun: vi.fn(async () => runnable),
      },
      true,
      twoProjects,
      undefined,
      { project: projectId, specId: runnable.id },
      workflows,
    );
    await page.load();
    const run = page.find(SpecView)?.run as SpecRunControls | undefined;
    expect(run).toBeDefined();
    invoke(run?.start);
    expect(workflows.start).toHaveBeenCalledWith(
      expect.objectContaining({ name: runnable.title }),
      expect.any(Function),
      identity,
    );
    // The spec records the workflow that started, in its own project.
    const workflowId = "33333333-3333-4333-8333-333333333333";
    await workflows.start.mock.calls[0]?.[1]({ id: workflowId } as WorkflowRecord);
    expect(page.api.linkRun).toHaveBeenCalledWith({
      ...identity,
      id: runnable.id,
      revision: runnable.revision,
      workflowId,
    });
  });

  it("approves the open step at the revision the person saw", async () => {
    const page = setup();
    await page.load();
    invoke(page.find(SpecView)?.onApprove, "requirements");
    await settle();
    expect(page.api.approve).toHaveBeenCalledWith({
      ...identity,
      id: first.id,
      revision: 4,
      step: "requirements",
    });
  });

  it("names the step when approval fails", async () => {
    const page = setup({
      approve: vi.fn(async () => {
        throw new Error("The chat changed this spec.");
      }),
    });
    await page.load();
    invoke(page.find(SpecView)?.onApprove, "requirements");
    await settle();
    page.render();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not approve requirements. The chat changed this spec.",
    });
  });

  it("deletes the open spec with Delete beside New", async () => {
    const page = setup();
    await page.load();
    invoke(page.picker()?.onChange, { target: { value: first.id } });
    await page.load();
    const remove = page.action("Delete");
    expect(remove?.["aria-label"]).toBe("Delete Inbox alerts");
    invoke(remove?.onClick);
    await settle();
    expect(page.api.delete).toHaveBeenCalledWith({ ...identity, id: first.id });
  });

  it("says what to do when the project has no specs", async () => {
    const page = setup({ listAll: vi.fn(async () => ({ specs: [] })) });
    const tree = await page.load();
    expect(text(tree.find((node) => node.props.className === "welcome"))).toBe(
      "No specs yet. To start one, ask the chat in app to write a spec for what you want to build.",
    );
  });

  it("shows why the list could not be read", async () => {
    const page = setup({
      listAll: vi.fn(async () => {
        throw new Error("The database is closed.");
      }),
    });
    await page.load();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not read specs. The database is closed.",
    });
  });
});

describe("Spec page tabs", () => {
  const workflowId = "01900000-0000-4000-8000-000000000077";
  const record = {
    id: workflowId,
    definition: { tasks: [] },
    snapshot: { status: "running", tasks: [], accepted: [] },
  } as unknown as WorkflowRecord;
  const reviewing = () => {
    const factory = vi.fn(async () => ({
      enabled: true,
      revision: 1,
      settings: { ...FACTORY_DEFAULT_SETTINGS, maxAttempts: 3 },
      items: [
        {
          taskId: "00000000-0000-4000-8000-0000000000aa",
          specId: first.id,
          workflowId,
          attempts: 1,
          pull: 8,
          repository: "acme/app",
          stage: "review" as const,
        },
      ],
    }));
    const work: SpecWork = { factory, queue: vi.fn(async () => ({})) };
    const page = setup(
      {
        task: vi.fn(async (request: { id: string }) => ({
          id: "00000000-0000-4000-8000-0000000000aa",
          specId: request.id,
          status: "factory-review" as const,
          revision: 1,
          factoryOn: true,
        })),
        readWorkflow: vi.fn(async () => ({ record })),
      },
      true,
      {},
      undefined,
      undefined,
      undefined,
      work,
    );
    return { page, factory };
  };

  it("opens a spec in review on its pull request, with the Factory's facts above the tabs", async () => {
    const { page, factory } = reviewing();
    await page.load();
    expect(factory).toHaveBeenCalledWith(identity);
    expect(page.find(SpecStanding)).toMatchObject({
      task: { status: "factory-review" },
      item: { pull: 8 },
    });
    expect(page.find(SpecTabs)?.tab).toBe("pull-request");
    expect(page.find(SpecPullRequest)).toMatchObject({ item: { pull: 8 } });
  });

  it("follows the build's workflow on the Build tab the person chooses", async () => {
    const { page } = reviewing();
    await page.load();
    expect(page.api.readWorkflow).not.toHaveBeenCalled();
    invoke(page.find(SpecTabs)?.onTab, "build");
    await page.load();
    expect(page.find(SpecTabs)?.tab).toBe("build");
    expect(page.api.readWorkflow).toHaveBeenCalledWith(workflowId);
    expect(page.find(SpecBuild)).toMatchObject({
      workflowId,
      view: { state: "ready", value: { status: "Running" } },
    });
  });
});

describe("Spec view", () => {
  const view = (
    shown: Spec = first,
    request?: { status: SpecChatStatus; send(text: string): void },
  ) =>
    elements(
      harness().render(() =>
        SpecView({
          spec: shown,
          busy: false,
          openLink: async () => true,
          onApprove() {},
          request,
        }),
      ),
    );
  const labelled = (tree: Node[], label: string) =>
    tree.find((node) => text(node) === label && "onClick" in node.props)?.props;
  /** The step's overflow menu in the panel's corner. */
  const menu = (tree: Node[]) =>
    tree.find((node) => node.props.label === "More actions for requirements")?.props;
  const askForChanges = (tree: Node[]) => {
    const items = menu(tree)?.items as { label: string; run(): void }[] | undefined;
    const item = items?.find((entry) => entry.label === "Ask for changes");
    if (!item) throw new Error("No Ask for changes");
    item.run();
  };
  const notes = (tree: Node[]) =>
    tree.filter((node) => node.props.className === "specs-note").map((node) => text(node));
  const approvedIntent: Spec = {
    ...first,
    requirements: [],
    steps: { ...first.steps, requirements: { status: "empty" } },
  };

  it("asks the chat to write the next step", () => {
    const send = vi.fn();
    const tree = view(approvedIntent, { status: "ready", send });
    invoke(labelled(tree, "Write requirements")?.onClick);
    expect(send).toHaveBeenCalledWith(
      renderSpecWriteStep({ specId: first.id, title: "Inbox alerts", step: "requirements" }),
    );
    // Without a chat the step only says who writes it.
    expect(notes(view(approvedIntent))).toEqual(["Ask the chat to write this step."]);
  });

  it("sends the person's changes for a step to the chat", () => {
    const send = vi.fn();
    const request = { status: "ready" as const, send };
    let tree = view(first, request);
    askForChanges(tree);
    tree = view(first, request);
    const field = tree.find((node) => node.props.labelText === "Changes to requirements");
    expect(labelled(tree, "Send to chat")?.disabled).toBe(true);
    invoke(field?.props.onChange, { target: { value: "Add muting." } });
    tree = view(first, request);
    invoke(labelled(tree, "Send to chat")?.onClick);
    expect(send).toHaveBeenCalledWith(
      renderSpecReviseStep(
        { specId: first.id, title: "Inbox alerts", step: "requirements" },
        "Add muting.",
      ),
    );
    tree = view(first, request);
    expect(tree.some((node) => node.props.labelText === "Changes to requirements")).toBe(false);
    // Cancel closes the form without sending.
    askForChanges(tree);
    invoke(labelled(view(first, request), "Cancel")?.onClick);
    expect(view(first, request).some((node) => node.props.labelText)).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("starts an approved step's content at the top, with its menu in the corner", () => {
    const request = { status: "ready" as const, send: vi.fn() };
    const head = (tree: Node[]) => tree.some((node) => node.props.className === "specs-panel-head");
    let tree = view(first, request);
    expect(head(tree)).toBe(true);
    invoke(tree.find((node) => node.props.id === "specs-tab-intent")?.props.onClick);
    tree = view(first, request);
    expect(head(tree)).toBe(false);
    expect(
      tree.find((node) => node.props.label === "More actions for intent")?.props.disabled,
    ).toBe(false);
  });

  it("opens a step with the changes form from that step's own tab", () => {
    const request = { status: "ready" as const, send: vi.fn() };
    let tree = view(first, request);
    expect(selected(tree)).toBe("specs-tab-requirements");
    const intentMenu = tree.find((node) => node.props.label === "More actions for intent")?.props;
    const items = intentMenu?.items as { label: string; run(): void }[] | undefined;
    items?.find((entry) => entry.label === "Ask for changes")?.run();
    tree = view(first, request);
    expect(selected(tree)).toBe("specs-tab-intent");
    expect(tree.some((node) => node.props.labelText === "Changes to intent")).toBe(true);
  });

  it("holds the step controls while the chat is busy or missing", () => {
    const busy = view(first, { status: "busy", send: vi.fn() });
    expect(menu(busy)?.disabled).toBe(true);
    expect(notes(busy)).toEqual([]);
    const none = view(approvedIntent, { status: "none", send: vi.fn() });
    expect(labelled(none, "Write requirements")?.disabled).toBe(true);
    expect(notes(none)).toContain("Start the spec chat to use these controls.");
  });
  const selected = (tree: Node[]) =>
    tree.find((node) => node.props.role === "tab" && node.props["aria-selected"])?.props.id;

  it("moves between steps with the keyboard and with clicks", () => {
    let tree = view();
    expect(selected(tree)).toBe("specs-tab-requirements");
    const tab = tree.find((node) => node.props.role === "tab");
    const preventDefault = vi.fn();
    invoke(tab?.props.onKeyDown, { key: "End", preventDefault });
    tree = view();
    expect(selected(tree)).toBe("specs-tab-plan");
    expect(preventDefault).toHaveBeenCalled();
    invoke(tab?.props.onKeyDown, { key: "a", preventDefault });
    invoke(tree.find((node) => node.props.id === "specs-tab-intent")?.props.onClick);
    tree = view();
    expect(selected(tree)).toBe("specs-tab-intent");
    // An approved step shows no note: no approval time and no controls.
    expect(tree.find((node) => node.props.className === "specs-note")).toBeUndefined();
  });

  it("moves to the step that waits when the chat writes", () => {
    let tree = view();
    invoke(tree.find((node) => node.props.id === "specs-tab-intent")?.props.onClick);
    expect(selected(view())).toBe("specs-tab-intent");
    // The person approves requirements and the chat writes the design.
    const written: Spec = {
      ...first,
      steps: {
        ...first.steps,
        requirements: { status: "approved", approvedAt: "2026-12-06T12:00:00.000Z" },
        design: { status: "draft" },
      },
      design: { summary: "One inbox.", sections: [] },
      revision: 6,
    };
    tree = view(written);
    expect(selected(tree)).toBe("specs-tab-design");
    expect(
      tree.find((node) => node.props.className === "specs-tab specs-tab--current")?.props.id,
    ).toBe("specs-tab-design");
  });
});

describe("Specs api", () => {
  it("calls the Specs plugin and keeps one adapter per client", async () => {
    const client = {
      pluginCall: vi.fn(async () => ({})),
      openWebLink: vi.fn(async () => true),
    };
    const api = specsApi(client as never);
    expect(specsApi(client as never)).toBe(api);
    await api.list(identity);
    await api.listAll({ databaseEpoch: 3 });
    await api.get({ ...identity, id: first.id });
    await api.approve({ ...identity, id: first.id, revision: 4, step: "intent" });
    await api.ofWorkflow({ databaseEpoch: 3, workflowId: first.id });
    await api.delete({ ...identity, id: first.id });
    await api.openWebLink({ url: "https://example.com" } as never);
    expect(client.pluginCall.mock.calls.map((call) => (call as unknown[]).slice(0, 2))).toEqual([
      ["specs", "list"],
      ["specs", "listAll"],
      ["specs", "get"],
      ["specs", "approve"],
      ["specs", "ofWorkflow"],
      ["specs", "delete"],
    ]);
    expect(client.openWebLink).toHaveBeenCalled();
  });
});

describe("New spec", () => {
  const form = (request?: { status: SpecChatStatus; send(text: string): void }) =>
    elements(harness().render(() => NewSpec({ busy: false, request })));
  const write = (tree: Node[]) => tree.find((node) => text(node) === "Write intent")?.props;

  it("sends the idea to the chat as a new spec's Intent", () => {
    const send = vi.fn();
    const request = { status: "ready" as const, send };
    let tree = form(request);
    expect(write(tree)?.disabled).toBe(true);
    invoke(tree.find((node) => node.props.labelText)?.props.onChange, {
      target: { value: "Show waiting runs in one inbox." },
    });
    tree = form(request);
    invoke(write(tree)?.onClick);
    expect(send).toHaveBeenCalledWith(renderSpecNew("Show waiting runs in one inbox."));
    expect(write(form(request))?.disabled).toBe(true);
  });

  it("says why it waits only when the spec has no chat", () => {
    const note = (status: SpecChatStatus) =>
      form({ status, send: vi.fn() }).find((node) => node.props.className === "specs-note");
    expect(note("busy")).toBeUndefined();
    expect(text(note("none"))).toBe("Start the spec chat to use these controls.");
  });
});

describe("Specs page with the spec assistant", () => {
  it("offers the open spec's assistant to the Ask drawer, with no chat column", async () => {
    const chat = chatPort();
    const page = setup({}, true, {}, chat);
    const tree = await page.load();
    expect(chat.bar).toHaveBeenLastCalledWith(projectId, first.id);
    // The assistant shows in the Ask drawer, so the page keeps one column and one scroll.
    expect(tree.some((node) => node.props.id === "specs-chat-heading")).toBe(false);
    expect(tree.some((node) => String(node.props.className ?? "").includes("specs-chat"))).toBe(
      false,
    );
    expect(tree.find((node) => node.props["aria-label"] === "Specs")?.props.className).toBe(
      "specs-page",
    );
    expect(page.find(SpecView)?.request).toMatchObject({ status: "ready" });
  });

  it("asks to open a project that is not loaded before its specs can have a chat", async () => {
    const chat = chatPort();
    const page = setup(
      {},
      false,
      {
        knownProjects: [{ id: projectId, path: "/code/app", openedAt: "2026-12-01T00:00:00.000Z" }],
      },
      chat,
    );
    const tree = await page.load();
    expect(tree.some((node) => node.props.className === "specs-chat-note")).toBe(false);
    expect(chat.bar).not.toHaveBeenCalled();
    expect(page.find(SpecView)?.request).toBeUndefined();
  });

  it("starts a new spec chat and opens the spec it creates", async () => {
    const chat = chatPort();
    const page = setup({}, true, {}, chat);
    await page.load();
    // An older spec chat is current; it must not be mistaken for the new one.
    chat.state.current = first.id;
    invoke(page.button("New")?.onClick);
    await settle();
    expect(chat.start).toHaveBeenCalledWith(projectId, undefined);
    let tree = await page.load();
    expect(page.picker()?.value).toBe("new");
    expect(chat.bar).toHaveBeenLastCalledWith(projectId, undefined);
    expect(tree.some((node) => node.type === NewSpec)).toBe(true);
    // The new chat is current, then creates its spec.
    chat.state.current = "new";
    await page.load();
    chat.state.current = second.id;
    tree = await page.load();
    await page.load();
    expect(page.picker()?.value).toBe(second.id);
    expect(tree.some((node) => node.type === NewSpec)).toBe(false);
  });

  it("asks which project a new spec belongs to while showing every project", async () => {
    const chat = chatPort();
    const page = setup(bothProjects(), true, twoProjects, chat);
    await page.load();
    expect(page.action("New")).toBeUndefined();
    const items = (page.menu()?.items ?? []) as { label: string; run(): void }[];
    expect(items.map((item) => item.label)).toEqual(["In app", "In other"]);
    items[1]?.run();
    await settle();
    expect(chat.start).toHaveBeenCalledWith(other, undefined);
    await page.load();
    expect(page.picker()?.value).toBe("new");
    expect(chat.bar).toHaveBeenLastCalledWith(other, undefined);
    // Filtered to one project, New starts there without asking.
    invoke(page.filter()?.onChoose, projectId);
    await page.load();
    expect(page.menu()).toBeUndefined();
    expect(page.action("New")).toBeDefined();
  });

  it("resyncs every out-of-date step through the spec's chat", async () => {
    const stale: Spec = {
      ...first,
      steps: {
        ...first.steps,
        design: { status: "draft", outdated: true },
        plan: { status: "draft", outdated: true },
      },
    };
    const chat = chatPort();
    const page = setup({ get: vi.fn(async () => stale) }, true, {}, chat);
    await page.load();
    invoke(page.action("Resync")?.onClick);
    await settle();
    expect(chat.send).toHaveBeenCalledWith(
      projectId,
      first.id,
      renderSpecResync({ specId: first.id, title: first.title }, ["design", "plan"]),
    );
    // Resync waits while the chat works.
    chat.state.status = "busy";
    await page.load();
    expect(page.action("Resync")?.disabled).toBe(true);
  });

  it("offers Resync only when a step is out of date and the spec has a chat", async () => {
    const page = setup({}, true, {}, chatPort());
    await page.load();
    expect(page.action("Resync")).toBeUndefined();
    expect(page.action("New")).toBeDefined();
    const stale: Spec = {
      ...first,
      steps: { ...first.steps, requirements: { status: "draft", outdated: true } },
    };
    const without = setup({ get: vi.fn(async () => stale) });
    await without.load();
    expect(without.action("Resync")).toBeUndefined();
    expect(without.action("Delete")).toBeDefined();
  });

  it("offers New spec in place of the empty state", async () => {
    const chat = chatPort();
    const page = setup({ listAll: vi.fn(async () => ({ specs: [] })) }, true, {}, chat);
    const tree = await page.load();
    const form = tree.find((node) => node.type === NewSpec)?.props;
    expect(form).toBeDefined();
    invoke(sendOf(form), "Start a spec.");
    await settle();
    expect(chat.send).toHaveBeenCalledWith(projectId, undefined, "Start a spec.");
  });

  it("names the failure when the chat cannot take a request", async () => {
    const chat = chatPort();
    chat.send.mockRejectedValue(new Error("The spec chat is busy."));
    const page = setup({}, true, {}, chat);
    await page.load();
    invoke(sendOf(page.find(SpecView)), "Write it.");
    await settle();
    page.render();
    expect(chat.send).toHaveBeenCalledWith(projectId, first.id, "Write it.");
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not send the request to the chat. The spec chat is busy.",
    });
  });
});
