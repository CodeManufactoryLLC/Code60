import { afterEach, describe, expect, it, vi } from "vitest";
import type { Snapshot, Spec, SpecList } from "../src/bridge/index.js";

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
import { type SpecsApi, specsApi } from "../src/renderer/plugins/specs/specs-api.js";
import { SpecsPage, SpecView } from "../src/renderer/plugins/specs/specs-page.js";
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
const summary = ({ id, title, steps, revision, updatedAt }: Spec) => ({
  id,
  title,
  steps,
  revision,
  updatedAt,
});

afterEach(() => {
  harness().unmount();
});

function setup(
  result: Partial<SpecsApi> = {},
  open = true,
  snapshotFields: Partial<Snapshot> = {},
) {
  const api = {
    list: vi.fn(async (): Promise<SpecList> => ({ specs: [summary(first), summary(second)] })),
    get: vi.fn(async (request: { id: string }) => (request.id === second.id ? second : first)),
    approve: vi.fn(async () => first),
    delete: vi.fn(async (): Promise<{ deleted: true } | null> => ({ deleted: true })),
    openWebLink: vi.fn(async () => true),
    ...result,
  };
  const snapshot = {
    databaseEpoch: 3,
    openProjects: open
      ? [{ id: projectId, path: "/code/app", active: true, chatIds: [], workerIds: [] }]
      : [],
    projects: [],
    pluginRevisions: { specs: 2 },
    ...snapshotFields,
  } as unknown as Snapshot;
  const onOpenProject = vi.fn();
  let tree: Node[] = [];
  const render = () => {
    tree = elements(
      harness().render(() =>
        SpecsPage({ api: api as SpecsApi, snapshot, active: true, onOpenProject }),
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
  const items = () => tree.filter((node) => node.props.className === "specs-item");
  const rowAction = (title: string, action: string) => {
    const menu = tree.find((node) => node.props.label === `More actions for ${title}`);
    const groups = (menu?.props.groups ?? []) as { label: string; run(): void }[][];
    const item = groups.flat().find((entry) => entry.label === action);
    if (!item) throw new Error(`No ${action} for ${title}`);
    return item.run;
  };
  return { api, onOpenProject, render, load, find, items, rowAction };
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
    expect(page.api.list).toHaveBeenCalledWith(identity);
    expect(page.items().map((item) => text(item))).toEqual([
      "Inbox alerts1 of 4 steps approved. Requirements needs your review.",
      "Desktop alerts1 of 4 steps approved. Requirements needs your review.",
    ]);
    expect(page.items()[0]?.props["aria-current"]).toBe("true");
    expect(page.api.get).toHaveBeenCalledWith({ ...identity, id: first.id });
    expect(page.find(SpecView)).toMatchObject({ spec: first, busy: false });
  });

  it("opens the spec the person selects", async () => {
    const page = setup();
    await page.load();
    invoke(page.items()[1]?.props.onClick);
    await page.load();
    expect(page.api.get).toHaveBeenLastCalledWith({ ...identity, id: second.id });
    expect(page.find(SpecView)).toMatchObject({ spec: second });
  });

  it("starts on the project open in the app, where the chat writes its specs", async () => {
    const other = "01900000-0000-4000-8000-000000000021";
    const page = setup({}, true, {
      projectInstanceId: other,
      openProjects: [
        { id: projectId, path: "/code/app", active: true, chatIds: [], workerIds: [] },
        { id: other, path: "/code/other", active: false, chatIds: [], workerIds: [] },
      ],
    });
    await page.load();
    expect(page.api.list).toHaveBeenCalledWith({ projectId: other, databaseEpoch: 3 });
    expect(page.api.list).not.toHaveBeenCalledWith(identity);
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

  it("deletes a spec from its row menu", async () => {
    const page = setup();
    await page.load();
    invoke(page.items()[0]?.props.onClick);
    page.render();
    page.rowAction("Inbox alerts", "Delete")();
    await settle();
    expect(page.api.delete).toHaveBeenCalledWith({ ...identity, id: first.id });
  });

  it("says what to do when the project has no specs", async () => {
    const page = setup({ list: vi.fn(async () => ({ specs: [] })) });
    const tree = await page.load();
    expect(text(tree.find((node) => node.props.className === "welcome"))).toBe(
      "No specs yet. To start one, ask the chat in app to write a spec for what you want to build.",
    );
  });

  it("shows why the list could not be read", async () => {
    const page = setup({
      list: vi.fn(async () => {
        throw new Error("The database is closed.");
      }),
    });
    await page.load();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not read specs. The database is closed.",
    });
  });
});

describe("Spec view", () => {
  const view = (shown: Spec = first) =>
    elements(
      harness().render(() =>
        SpecView({
          spec: shown,
          busy: false,
          openLink: async () => true,
          onApprove() {},
        }),
      ),
    );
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
    expect(text(tree.find((node) => node.props.className === "specs-note"))).toContain("Approved");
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
    await api.get({ ...identity, id: first.id });
    await api.approve({ ...identity, id: first.id, revision: 4, step: "intent" });
    await api.delete({ ...identity, id: first.id });
    await api.openWebLink({ url: "https://example.com" } as never);
    expect(client.pluginCall.mock.calls.map((call) => (call as unknown[]).slice(0, 2))).toEqual([
      ["specs", "list"],
      ["specs", "get"],
      ["specs", "approve"],
      ["specs", "delete"],
    ]);
    expect(client.openWebLink).toHaveBeenCalled();
  });
});
