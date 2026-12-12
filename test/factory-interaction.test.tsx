import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AllFactories,
  FACTORY_DEFAULT_SETTINGS,
  type Factory,
  type FactorySettings,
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
import { DataTable } from "../src/renderer/kit.js";
import type { FactoryApi } from "../src/renderer/plugins/factory/factory-api.js";
import { FACTORY_STEPS } from "../src/renderer/plugins/factory/factory-model.js";
import {
  FactoryPage,
  FactorySettingsForm,
  FactoryView,
} from "../src/renderer/plugins/factory/factory-page.js";
import type { ShownSnapshot } from "../src/renderer/shown-view.js";
import { defaultTextStyles } from "../src/renderer/typography.js";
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
const settings = FACTORY_DEFAULT_SETTINGS;
const off: Factory = { enabled: false, revision: 0, settings, items: [] };
const on: Factory = { enabled: true, revision: 1, settings, items: [] };

const secondId = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";

function setup(result: Partial<FactoryApi> = {}, open = true, second = false) {
  const api = {
    get: vi.fn(async () => off),
    listAll: vi.fn(async (): Promise<AllFactories> => ({ factories: [] })),
    setEnabled: vi.fn(async () => on),
    saveSettings: vi.fn(async () => on),
    startSpec: vi.fn(),
    ...result,
  };
  // Each test project is loaded under a runtime ID equal to its stored one, for short fixtures.
  const loaded = open
    ? [
        { id: projectId, knownId: projectId, path: "/code/app", active: true },
        ...(second
          ? [{ id: secondId, knownId: secondId, path: "/code/other", active: false }]
          : []),
      ].map((project) => ({ ...project, chatIds: [], workerIds: [] }))
    : [];
  const snapshot = {
    databaseEpoch: 3,
    openProjects: loaded,
    projects: loaded.map(({ id, path }) => ({ id, path, openedAt: "2026-12-01T00:00:00.000Z" })),
    pluginRevisions: { factory: 1 },
  } as unknown as ShownSnapshot;
  const onOpenProject = vi.fn();
  let tree: Node[] = [];
  const render = () => {
    tree = elements(
      harness().render(() =>
        FactoryPage({
          api: api as FactoryApi,
          snapshot,
          onOpenProject,
          lines: { horizontal: true, vertical: false, heading: true },
          density: "medium",
          fit: true,
          textStyles: defaultTextStyles,
        }),
      ),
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
      | {
          factory: Factory;
          busy: boolean;
          onToggle(enable: boolean): void;
          onSave(settings: FactorySettings): void;
        }
      | undefined;
  const error = () => tree.find((node) => node.type === ErrorNotice)?.props.message;
  const table = () =>
    tree.find((node) => node.type === DataTable)?.props as
      | {
          rows: { id: string; project: string; factory: string; spec: number; attention: number }[];
          selected: string;
          emptyMessage: string;
          onSelect(id: string): void;
        }
      | undefined;
  return { api, onOpenProject, render, load, view, error, table };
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

  it("never shows one project's Factory for another, even at the same revision", async () => {
    const page = setup({}, true, true);
    await page.load();
    expect(page.view()?.factory).toEqual(off);
    page.table()?.onSelect(secondId);
    page.render();
    expect(page.table()?.selected).toBe(secondId);
    expect(page.view()).toBeUndefined();
    await settle();
    page.render();
    expect(page.api.get).toHaveBeenLastCalledWith({ projectId: secondId, databaseEpoch: 3 });
    expect(page.view()?.factory).toEqual(off);
  });

  it("lists every project's Factory and shows the chosen one below the table", async () => {
    const page = setup(
      {
        listAll: vi.fn(
          async (): Promise<AllFactories> => ({
            factories: [
              {
                projectId: secondId,
                enabled: true,
                lastStartedAt: "2026-12-10T08:00:00.000Z",
                counts: [1, 2, 0, 0, 0, 1],
              },
            ],
          }),
        ),
      },
      true,
      true,
    );
    page.render();
    expect(page.table()?.emptyMessage).toBe("Reading every project's Factory…");
    await page.load();
    expect(page.api.listAll).toHaveBeenCalledWith({ databaseEpoch: 3 });
    expect(page.table()?.rows).toMatchObject([
      { id: projectId, project: "app", factory: "Off", spec: 0, attention: 0 },
      { id: secondId, project: "other", factory: "On", spec: 1, attention: 1 },
    ]);
    // The active project's Factory shows until another row is chosen.
    expect(page.table()?.selected).toBe(projectId);
    expect(page.api.get).toHaveBeenCalledWith({ projectId, databaseEpoch: 3 });
  });

  it("says why every project's Factory could not be listed", async () => {
    const page = setup({ listAll: vi.fn(async () => Promise.reject(new Error("No database."))) });
    await page.load();
    expect(page.error()).toBe("Could not read every project's Factory. No database.");
    expect(page.table()?.rows).toEqual([]);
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

describe("Factory settings on the page", () => {
  it("saves the settings at the revision it read, and says why it could not", async () => {
    const saved: Factory = { ...on, revision: 2, settings: { ...settings, autoApprove: true } };
    const page = setup({ get: vi.fn(async () => on), saveSettings: vi.fn(async () => saved) });
    await page.load();
    page.view()?.onSave(saved.settings);
    expect(page.api.saveSettings).toHaveBeenCalledWith({
      projectId,
      databaseEpoch: 3,
      settings: saved.settings,
      revision: 1,
    });
    await settle();
    page.render();
    expect(page.view()?.factory).toEqual(saved);

    const failing = setup({
      get: vi.fn(async () => on),
      saveSettings: vi.fn(async () => Promise.reject(new Error("The Factory changed."))),
    });
    await failing.load();
    failing.view()?.onSave(settings);
    await settle();
    failing.render();
    expect(failing.error()).toBe("Could not save the settings. The Factory changed.");
  });

  it("keeps a draft, refuses a wrong value and saves a right one", () => {
    const onSave = vi.fn();
    const form = () =>
      elements(harness().render(() => FactorySettingsForm({ settings, busy: false, onSave })));
    const change = (node: Node | undefined, target: object) => {
      if (typeof node?.props.onChange !== "function") throw new Error("No field");
      node.props.onChange({ target });
    };
    const field = (tree: Node[], label: string) =>
      tree.find((entry) => entry.props.labelText === label);
    const submit = (tree: Node[]) => {
      const node = tree.find((entry) => entry.type === "form");
      if (typeof node?.props.onSubmit !== "function") throw new Error("No form");
      node.props.onSubmit({ preventDefault: () => undefined });
    };
    let tree = form();
    expect(field(tree, "Minutes between builds")?.props.value).toBe("15");
    change(field(tree, "Minutes between builds"), { value: "soon" });
    tree = form();
    submit(tree);
    tree = form();
    expect(tree.find((entry) => entry.type === ErrorNotice)?.props.message).toBe(
      "Minutes between builds must be a whole number from 1 to 1440.",
    );
    expect(onSave).not.toHaveBeenCalled();

    change(field(tree, "Minutes between builds"), { value: "30" });
    tree = form();
    const box = tree.find((entry) => entry.props.id === "factory-auto-approve");
    expect(box?.props).toMatchObject({
      checked: false,
      labelText: "Let build agents edit files and run commands without asking",
    });
    if (!box) throw new Error("No checkbox");
    (box.props.onChange as (event: unknown, state: { checked: boolean }) => void)(undefined, {
      checked: true,
    });
    tree = form();
    submit(tree);
    expect(onSave).toHaveBeenCalledWith({ ...settings, everyMinutes: 30, autoApprove: true });
    expect(form().some((entry) => entry.type === ErrorNotice)).toBe(false);
  });
});

describe("Factory view", () => {
  it("shows the state, one switch and the guide", () => {
    const onToggle = vi.fn();
    const noted: Factory = {
      ...on,
      items: [
        {
          taskId: projectId,
          specId: projectId,
          taskName: "Inbox alerts",
          note: "The build failed.",
        },
      ],
    };
    const tree = elements(FactoryView({ factory: noted, busy: false, onToggle, onSave: vi.fn() }));
    const button = tree.find((node) => text(node) === "Turn off" && "onClick" in node.props);
    click(button);
    expect(onToggle).toHaveBeenCalledWith(false);
    expect(tree.some((node) => text(node) === "The Factory is on for this project.")).toBe(true);
    expect(tree.filter((node) => node.type === "li").map(text)).toEqual([
      "Inbox alerts: The build failed.",
      ...FACTORY_STEPS,
    ]);
    expect(tree.find((node) => node.type === FactorySettingsForm)?.props.settings).toBe(settings);
  });
});
