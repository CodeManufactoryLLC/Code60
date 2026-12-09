import { afterEach, describe, expect, it, vi } from "vitest";
import type { Factory, Snapshot } from "../src/bridge/index.js";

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
import type { FactoryApi } from "../src/renderer/plugins/factory/factory-api.js";
import { FactoryPage, FactoryView } from "../src/renderer/plugins/factory/factory-page.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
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

afterEach(() => {
  harness().unmount();
});

const click = (node: Node | undefined) => {
  if (typeof node?.props.onClick !== "function") throw new Error("No button");
  node.props.onClick();
};

const projectId = "01900000-0000-4000-8000-000000000010";
const off: Factory = { enabled: false, revision: 0, items: [] };
const on: Factory = { enabled: true, revision: 1, items: [] };

function setup(result: Partial<FactoryApi> = {}, open = true) {
  const api = {
    get: vi.fn(async () => off),
    setEnabled: vi.fn(async () => on),
    startSpec: vi.fn(),
    ...result,
  };
  const snapshot = {
    databaseEpoch: 3,
    openProjects: open
      ? [{ id: projectId, path: "/code/app", active: true, chatIds: [], workerIds: [] }]
      : [],
    projects: [],
    pluginRevisions: { factory: 1 },
  } as unknown as Snapshot;
  const onOpenProject = vi.fn();
  let tree: Node[] = [];
  const render = () => {
    tree = elements(
      harness().render(() => FactoryPage({ api: api as FactoryApi, snapshot, onOpenProject })),
    );
    return tree;
  };
  const load = async () => {
    render();
    await settle();
    return render();
  };
  const view = () =>
    tree.find((node) => node.type === FactoryView)?.props as
      | { factory: Factory; busy: boolean; onToggle(enable: boolean): void }
      | undefined;
  const error = () => tree.find((node) => node.type === ErrorNotice)?.props.message;
  return { api, onOpenProject, render, load, view, error };
}

describe("Factory page", () => {
  it("asks for a project when none is open", () => {
    const page = setup({}, false);
    const tree = page.render();
    const open = tree.find((node) => text(node) === "Open Project" && "onClick" in node.props);
    click(open);
    expect(page.onOpenProject).toHaveBeenCalledOnce();
    expect(page.api.get).not.toHaveBeenCalled();
  });

  it("reads the project's Factory and turns it on at the revision it read", async () => {
    const page = setup();
    await page.load();
    expect(page.api.get).toHaveBeenCalledWith({ projectId, databaseEpoch: 3 });
    expect(page.view()?.factory).toEqual(off);
    page.view()?.onToggle(true);
    expect(page.api.setEnabled).toHaveBeenCalledWith({
      projectId,
      databaseEpoch: 3,
      enabled: true,
      revision: 0,
    });
    page.render();
    expect(page.view()?.busy).toBe(true);
    await settle();
    page.render();
    expect(page.view()).toMatchObject({ factory: on, busy: false });
  });

  it("says why the Factory could not be read", async () => {
    const page = setup({ get: vi.fn(async () => Promise.reject(new Error("No database."))) });
    await page.load();
    expect(page.error()).toBe("Could not read the Factory. No database.");
    expect(page.view()).toBeUndefined();
  });

  it("says why the Factory could not be switched and keeps what it read", async () => {
    const page = setup({
      setEnabled: vi.fn(async () => Promise.reject(new Error("Delete 2 columns first."))),
    });
    await page.load();
    page.view()?.onToggle(true);
    await settle();
    page.render();
    expect(page.error()).toBe("Could not turn the Factory on. Delete 2 columns first.");
    expect(page.view()?.factory).toEqual(off);
  });
});

describe("Factory view", () => {
  it("shows the state, one switch and the guide", () => {
    const onToggle = vi.fn();
    const tree = elements(FactoryView({ factory: on, busy: false, onToggle }));
    const button = tree.find((node) => text(node) === "Turn off" && "onClick" in node.props);
    click(button);
    expect(onToggle).toHaveBeenCalledWith(false);
    expect(tree.some((node) => text(node) === "The Factory is on for this project.")).toBe(true);
    expect(tree.filter((node) => node.type === "li")).toHaveLength(4);
  });
});
