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
import { Modal } from "../src/renderer/modal.js";
import type { FactoryApi } from "../src/renderer/plugins/factory/factory-api.js";
import { PermissionWarning } from "../src/renderer/plugins/factory/factory-fields.js";
import {
  FACTORY_SETTING_HELP,
  FACTORY_STAGES,
  FactoryHelp,
} from "../src/renderer/plugins/factory/factory-help.js";
import type { FactoryCard } from "../src/renderer/plugins/factory/factory-model.js";
import { FactoryCardView, FactoryPage } from "../src/renderer/plugins/factory/factory-page.js";
import {
  type FactoryRead,
  FactorySettingsDialog,
  FactorySettingsForm,
} from "../src/renderer/plugins/factory/factory-settings-dialog.js";
import { FactoryWizard, WIZARD_STEPS } from "../src/renderer/plugins/factory/factory-wizard.js";
import type { ShownSnapshot } from "../src/renderer/shown-view.js";
import { elements } from "./support/hook-harness.js";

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
const click = (node: Node | undefined) => {
  if (typeof node?.props.onClick !== "function") throw new Error("No button");
  node.props.onClick();
};
const button = (tree: Node[], label: string) =>
  tree.find(
    (node) => text(node) === label && ("onClick" in node.props || node.props.type === "submit"),
  );
/** A dialog's footer buttons: the footer is a prop, so the tree does not hold it. */
const footer = (tree: Node[]) => elements(tree.find((node) => node.type === Modal)?.props.footer);

const projectId = "01900000-0000-4000-8000-000000000010";
const secondId = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
const settings = FACTORY_DEFAULT_SETTINGS;
const off: Factory = { enabled: false, revision: 0, settings, items: [] };
const on: Factory = { enabled: true, revision: 1, settings, items: [] };
const listed: AllFactories = {
  factories: [{ projectId, enabled: true, counts: [0, 0, 0, 0, 0, 2] }],
};

function setup(result: Partial<FactoryApi> = {}, open = true) {
  const api = {
    get: vi.fn(async () => on),
    listAll: vi.fn(async (): Promise<AllFactories> => listed),
    setEnabled: vi.fn(async () => on),
    saveSettings: vi.fn(async () => on),
    startSpec: vi.fn(),
    ...result,
  };
  // Each test project uses one ID for the database and the window, to keep fixtures short.
  const loaded = open
    ? [
        { id: projectId, path: "/code/app", active: true },
        { id: secondId, path: "/code/other", active: false },
      ].map(({ id, path, active }) => ({
        id,
        instanceId: id,
        path,
        openedAt: "2026-12-01T00:00:00.000Z",
        loaded: { active, chatIds: [], workerIds: [] },
      }))
    : [];
  const snapshot = {
    databaseEpoch: 3,
    knownProjects: loaded,
    pluginRevisions: { factory: 1 },
  } as unknown as ShownSnapshot;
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
  const props = <T,>(type: unknown) =>
    tree.find((node) => node.type === type)?.props as T | undefined;
  const cards = () =>
    tree
      .filter((node) => node.type === FactoryCardView)
      .map((node) => node.props.card as FactoryCard);
  const settingsDialog = () =>
    props<{
      name: string;
      read: FactoryRead;
      busy: boolean;
      error: string | undefined;
      onSave(settings: FactorySettings, enabled: boolean): void;
      onClose(): void;
    }>(FactorySettingsDialog);
  const wizard = () =>
    props<{
      candidates: { id: string }[];
      error: string | undefined;
      onCreate(projectId: string, settings: FactorySettings): void;
      onClose(): void;
    }>(FactoryWizard);
  const openSettings = async (id = projectId) => {
    const card = tree.find(
      (node) => node.type === FactoryCardView && (node.props.card as FactoryCard).id === id,
    );
    call(card?.props.onSettings, card?.props.card as FactoryCard);
    render();
    await settle();
    return render();
  };
  return { api, onOpenProject, render, load, cards, settingsDialog, wizard, openSettings };
}

describe("Factory page", () => {
  it("asks for a project when none is open", () => {
    const page = setup({}, false);
    click(button(page.render(), "Open Project"));
    expect(page.onOpenProject).toHaveBeenCalledOnce();
  });

  it("shows a card for every project with a Factory", async () => {
    const page = setup();
    expect(page.render().some((node) => text(node) === "Reading every project's Factory…")).toBe(
      true,
    );
    expect(button(page.render(), "New Factory")?.props.disabled).toBe(true);
    await page.load();
    expect(page.api.listAll).toHaveBeenCalledWith({ databaseEpoch: 3 });
    expect(page.cards()).toEqual([
      { id: projectId, name: "app", path: "/code/app", enabled: true, attention: 2 },
    ]);
  });

  it("says when there are no Factories, and why they could not be read", async () => {
    const empty = setup({ listAll: vi.fn(async () => ({ factories: [] })) });
    expect((await empty.load()).some((node) => text(node) === "No Factories yet.")).toBe(true);
    harness().unmount();
    const failing = setup({
      listAll: vi.fn(async () => Promise.reject(new Error("No database."))),
    });
    const tree = await failing.load();
    expect(tree.find((node) => node.type === ErrorNotice)?.props.message).toBe(
      "Could not read every project's Factory. No database.",
    );
  });

  it("reads a Factory when its gear opens the settings, and saves at that revision", async () => {
    const saved: Factory = { ...on, revision: 2 };
    const page = setup({ saveSettings: vi.fn(async () => saved) });
    await page.load();
    page.cards();
    const card = page.cards()[0];
    if (!card) throw new Error("No card");
    call(page.render().find((node) => node.type === FactoryCardView)?.props.onSettings, card);
    expect(page.render() && page.settingsDialog()?.read).toEqual({ state: "loading" });
    await settle();
    page.render();
    expect(page.api.get).toHaveBeenCalledWith({ projectId, databaseEpoch: 3 });
    expect(page.settingsDialog()).toMatchObject({
      name: "app",
      read: { state: "ready", factory: on },
    });
    page.settingsDialog()?.onSave({ ...settings, everyMinutes: 30 }, true);
    page.render();
    expect(page.settingsDialog()?.busy).toBe(true);
    await settle();
    page.render();
    expect(page.api.saveSettings).toHaveBeenCalledWith({
      projectId,
      databaseEpoch: 3,
      settings: { ...settings, everyMinutes: 30 },
      revision: 1,
    });
    // The switch did not change, so the page sends nothing else. The cards read again.
    expect(page.api.setEnabled).not.toHaveBeenCalled();
    expect(page.settingsDialog()).toBeUndefined();
    expect(page.api.listAll).toHaveBeenCalledTimes(2);
  });

  it("turns a Factory off after saving its settings, and keeps what it saved if that fails", async () => {
    const saved: Factory = { ...on, revision: 2 };
    const page = setup({
      saveSettings: vi.fn(async () => saved),
      setEnabled: vi.fn(async () => Promise.reject(new Error("A build is running."))),
    });
    await page.load();
    await page.openSettings();
    page.settingsDialog()?.onSave(settings, false);
    await settle();
    page.render();
    expect(page.api.setEnabled).toHaveBeenCalledWith({
      projectId,
      databaseEpoch: 3,
      enabled: false,
      revision: 2,
    });
    expect(page.settingsDialog()).toMatchObject({
      error: "Could not turn the Factory off. A build is running.",
      read: { state: "ready", factory: saved },
      busy: false,
    });
    page.settingsDialog()?.onClose();
    page.render();
    expect(page.settingsDialog()).toBeUndefined();
  });

  it("turns a Factory on after saving, and closes the dialog", async () => {
    const page = setup({ get: vi.fn(async () => off), saveSettings: vi.fn(async () => off) });
    await page.load();
    await page.openSettings();
    page.settingsDialog()?.onSave(settings, true);
    await settle();
    page.render();
    expect(page.api.setEnabled).toHaveBeenCalledWith({
      projectId,
      databaseEpoch: 3,
      enabled: true,
      revision: 0,
    });
    expect(page.settingsDialog()).toBeUndefined();
  });

  it("says why a Factory could not be read or saved", async () => {
    const unread = setup({ get: vi.fn(async () => Promise.reject(new Error("No database."))) });
    await unread.load();
    await unread.openSettings();
    expect(unread.settingsDialog()?.read).toEqual({
      state: "failed",
      error: "Could not read the Factory. No database.",
    });
    // Saving needs a Factory that the dialog read.
    unread.settingsDialog()?.onSave(settings, true);
    expect(unread.api.saveSettings).not.toHaveBeenCalled();
    harness().unmount();

    const unsaved = setup({
      saveSettings: vi.fn(async () => Promise.reject(new Error("The Factory changed."))),
    });
    await unsaved.load();
    await unsaved.openSettings();
    unsaved.settingsDialog()?.onSave(settings, true);
    await settle();
    unsaved.render();
    expect(unsaved.settingsDialog()?.error).toBe(
      "Could not save the settings. The Factory changed.",
    );
  });

  it("creates a Factory with New Factory: settings first, then on", async () => {
    const saved: Factory = { ...off, revision: 4 };
    const page = setup({ get: vi.fn(async () => off), saveSettings: vi.fn(async () => saved) });
    await page.load();
    click(button(page.render(), "New Factory"));
    page.render();
    expect(page.wizard()?.candidates.map((project) => project.id)).toEqual([secondId]);
    page.wizard()?.onCreate(secondId, { ...settings, autoApprove: true });
    await settle();
    page.render();
    expect(page.api.get).toHaveBeenCalledWith({ projectId: secondId, databaseEpoch: 3 });
    expect(page.api.saveSettings).toHaveBeenCalledWith({
      projectId: secondId,
      databaseEpoch: 3,
      settings: { ...settings, autoApprove: true },
      revision: 0,
    });
    expect(page.api.setEnabled).toHaveBeenCalledWith({
      projectId: secondId,
      databaseEpoch: 3,
      enabled: true,
      revision: 4,
    });
    expect(page.wizard()).toBeUndefined();
    expect(page.api.listAll).toHaveBeenCalledTimes(2);
  });

  it("says why New Factory could not create the Factory", async () => {
    const page = setup({
      setEnabled: vi.fn(async () => Promise.reject(new Error("Delete 2 columns first."))),
    });
    await page.load();
    click(button(page.render(), "New Factory"));
    page.render();
    page.wizard()?.onCreate(secondId, settings);
    await settle();
    page.render();
    expect(page.wizard()?.error).toBe("Could not create the Factory. Delete 2 columns first.");
    page.wizard()?.onClose();
    page.render();
    expect(page.wizard()).toBeUndefined();
  });
});

describe("Factory card", () => {
  const card: FactoryCard = {
    id: projectId,
    name: "app",
    path: "/code/app",
    enabled: true,
    attention: 0,
  };

  it("shows the name, the state and a gear that opens the settings", () => {
    const onSettings = vi.fn();
    const tree = elements(FactoryCardView({ card, onSettings }));
    expect(tree.find((node) => node.type === "h2")?.props).toMatchObject({
      title: "/code/app",
      children: "app",
    });
    const gear = tree.find((node) => node.props.label === "app settings");
    click(gear);
    expect(onSettings).toHaveBeenCalledWith(card);
    expect(tree.filter((node) => node.props.type).map(text)).toEqual(["On"]);
    const busy = elements(
      FactoryCardView({ card: { ...card, enabled: false, attention: 3 }, onSettings }),
    );
    expect(busy.filter((node) => node.props.type && node.props.size === "sm").map(text)).toEqual([
      "Off",
      "3 Needs attention",
    ]);
  });
});

describe("Factory settings dialog", () => {
  const form = (factory: Factory, onSave = vi.fn()) =>
    elements(harness().render(() => FactorySettingsForm({ factory, onSave })));
  const submit = (tree: Node[]) => {
    const node = tree.find((entry) => entry.type === "form");
    if (typeof node?.props.onSubmit !== "function") throw new Error("No form");
    node.props.onSubmit({ preventDefault: () => undefined });
  };

  it("shows what the Factory last did, its switch and every settings group", () => {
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
    const tree = form(noted);
    expect(tree.filter((node) => node.type === "li").map(text)).toEqual([
      "Inbox alerts: The build failed.",
    ]);
    expect(tree.find((node) => node.props.id === "factory-enabled")?.props).toMatchObject({
      labelText: "Factory",
      checked: true,
    });
    // The Factory is on and its agents must ask, so most builds fail.
    expect(tree.some((node) => node.type === PermissionWarning)).toBe(true);
    expect(tree.filter((node) => node.props.group).map((node) => node.props.group)).toEqual([
      "build",
      "review",
      "merge",
    ]);
  });

  it("keeps a draft, marks a wrong field and saves a right one with the switch", () => {
    const onSave = vi.fn();
    let tree = form(off, onSave);
    expect(tree.some((node) => node.type === PermissionWarning)).toBe(false);
    const switchTo = (checked: boolean) =>
      call(tree.find((node) => node.props.id === "factory-enabled")?.props.onChange, checked);
    switchTo(true);
    tree = form(off, onSave);
    expect(tree.some((node) => node.type === PermissionWarning)).toBe(true);
    const groups = () => tree.filter((node) => node.props.group);
    const build = groups()[0]?.props.onChange as (patch: object) => void;
    build({ everyMinutes: "0" });
    tree = form(off, onSave);
    submit(tree);
    tree = form(off, onSave);
    expect(groups()[0]?.props.problem).toEqual({
      field: "everyMinutes",
      message: "Enter a whole number from 1 to 1440.",
    });
    expect(onSave).not.toHaveBeenCalled();
    build({ everyMinutes: "30", autoApprove: true });
    tree = form(off, onSave);
    expect(tree.some((node) => node.type === PermissionWarning)).toBe(false);
    submit(tree);
    expect(onSave).toHaveBeenCalledWith({ ...settings, everyMinutes: 30, autoApprove: true }, true);
    tree = form(off, onSave);
    expect(groups()[0]?.props.problem).toBeUndefined();
  });

  it("shows reading, failure and the form, with Save only for a read Factory", () => {
    const onClose = vi.fn();
    const dialog = (read: FactoryRead, error?: string, busy = false) =>
      elements(FactorySettingsDialog({ name: "app", read, busy, error, onSave: vi.fn(), onClose }));
    const loading = dialog({ state: "loading" });
    expect(loading.find((node) => node.type === Modal)?.props.title).toBe("app settings");
    expect(loading.some((node) => text(node) === "Reading the Factory…")).toBe(true);
    expect(button(footer(loading), "Save")?.props.disabled).toBe(true);
    click(button(footer(loading), "Cancel"));
    expect(onClose).toHaveBeenCalledOnce();
    const failed = dialog({ state: "failed", error: "Could not read the Factory." });
    expect(failed.find((node) => node.type === ErrorNotice)?.props.message).toBe(
      "Could not read the Factory.",
    );
    const ready = dialog({ state: "ready", factory: on }, "Could not save the settings.");
    expect(ready.find((node) => node.type === FactorySettingsForm)?.props.factory).toBe(on);
    expect(ready.find((node) => node.type === ErrorNotice)?.props.message).toBe(
      "Could not save the settings.",
    );
    const save = button(footer(ready), "Save");
    expect(save?.props).toMatchObject({
      type: "submit",
      form: "factory-settings-form",
      disabled: false,
    });
    expect(
      button(footer(dialog({ state: "ready", factory: on }, undefined, true)), "Save")?.props
        .disabled,
    ).toBe(true);
  });
});

describe("Factory fields", () => {
  it("names each field and disables merge choices until merging is on", async () => {
    const { FactoryFields } = await import("../src/renderer/plugins/factory/factory-fields.js");
    const { settingsDraft } = await import("../src/renderer/plugins/factory/factory-model.js");
    const draft = settingsDraft(settings);
    const onChange = vi.fn();
    const labels = (
      group: "build" | "review" | "merge",
      problem?: { field: "baseBranch"; message: string },
    ) => elements(FactoryFields({ group, draft, problem, onChange }));
    const build = labels("build", { field: "baseBranch", message: "Enter a branch name." });
    expect(build.find((node) => node.type === "h3")?.props.children).toBe("Build");
    const base = build.find((node) => node.props.labelText === "Base branch");
    expect(base?.props).toMatchObject({ invalid: true, invalidText: "Enter a branch name." });
    for (const node of build.filter((entry) => typeof entry.props.onChange === "function"))
      call(node.props.onChange, { target: { value: "x" } }, { value: "7", checked: true });
    expect(onChange).toHaveBeenCalledWith({ baseBranch: "x" });
    expect(onChange).toHaveBeenCalledWith({ maxAttempts: "7" });
    expect(onChange).toHaveBeenCalledWith({ autoApprove: true });
    const review = labels("review");
    for (const node of review.filter((entry) => typeof entry.props.onChange === "function"))
      call(node.props.onChange, { target: { value: "notes" } }, { value: "2" });
    expect(onChange).toHaveBeenCalledWith({ maxReviews: "2" });
    expect(onChange).toHaveBeenCalledWith({ reviewNotes: "notes" });
    const merge = labels("merge");
    expect(merge.find((node) => node.props.labelText === "Merge method")?.props.disabled).toBe(
      true,
    );
    expect(
      merge.find((node) => node.props.labelText === "Paths a person must merge")?.props.disabled,
    ).toBe(true);
    for (const node of merge.filter((entry) => typeof entry.props.onChange === "function"))
      call(node.props.onChange, { target: { value: "rebase" } }, { checked: false });
    expect(onChange).toHaveBeenCalledWith({ autoMerge: false });
    expect(onChange).toHaveBeenCalledWith({ mergeMethod: "rebase" });
    expect(onChange).toHaveBeenCalledWith({ protectedPaths: "rebase" });
    expect(onChange).toHaveBeenCalledWith({ requireChecks: false });
    // The wizard names the group in its steps, so the heading stays out.
    expect(
      elements(
        FactoryFields({ group: "merge", draft, problem: undefined, heading: false, onChange }),
      ).some((node) => node.type === "h3"),
    ).toBe(false);
  });
});

describe("New Factory wizard", () => {
  const candidates = [{ id: secondId, path: "/code/other", active: false }];
  const render = (props: Partial<Parameters<typeof FactoryWizard>[0]> = {}) =>
    elements(
      harness().render(() =>
        FactoryWizard({
          candidates,
          busy: false,
          error: undefined,
          onCreate: vi.fn(),
          onOpenProject: vi.fn(),
          onClose: vi.fn(),
          ...props,
        }),
      ),
    );
  const step = (tree: Node[]) =>
    tree.find((node) => node.props.currentIndex !== undefined)?.props.currentIndex;
  const group = (tree: Node[]) => tree.find((node) => node.props.group)?.props;

  it("walks Project, Build, Review and Merge, then creates the Factory", () => {
    const onCreate = vi.fn();
    const onClose = vi.fn();
    let tree = render({ onCreate, onClose });
    expect(WIZARD_STEPS).toEqual(["Project", "Build", "Review", "Merge"]);
    expect(step(tree)).toBe(0);
    expect(tree.find((node) => node.props.labelText === "Project")?.props.value).toBe(secondId);
    click(button(footer(tree), "Cancel"));
    expect(onClose).toHaveBeenCalledOnce();
    call(tree.find((node) => node.props.labelText === "Project")?.props.onChange, {
      target: { value: secondId },
    });
    click(button(footer(tree), "Next"));
    tree = render({ onCreate, onClose });
    expect(step(tree)).toBe(1);
    expect(group(tree)).toMatchObject({ group: "build", heading: false });
    // A Factory whose agents must ask has most of its builds fail.
    expect(tree.some((node) => node.type === PermissionWarning)).toBe(true);
    // A wrong field holds the step until it is right.
    call(group(tree)?.onChange, { maxMinutes: "0", autoApprove: true });
    tree = render({ onCreate, onClose });
    click(button(footer(tree), "Next"));
    tree = render({ onCreate, onClose });
    expect(step(tree)).toBe(1);
    expect(group(tree)?.problem).toMatchObject({ field: "maxMinutes" });
    call(group(tree)?.onChange, { maxMinutes: "60" });
    tree = render({ onCreate, onClose });
    click(button(footer(tree), "Next"));
    tree = render({ onCreate, onClose });
    expect(group(tree)?.group).toBe("review");
    click(button(footer(tree), "Back"));
    tree = render({ onCreate, onClose });
    expect(step(tree)).toBe(1);
    click(button(footer(tree), "Next"));
    tree = render({ onCreate, onClose });
    // A problem in a later step waits until the person reaches it.
    click(button(footer(tree), "Next"));
    tree = render({ onCreate, onClose });
    expect(group(tree)?.group).toBe("merge");
    click(button(footer(tree), "Create Factory"));
    expect(onCreate).toHaveBeenCalledWith(secondId, {
      ...settings,
      maxMinutes: 60,
      autoApprove: true,
    });
  });

  it("holds each step until its own fields are right", () => {
    const onCreate = vi.fn();
    const change = (tree: Node[], patch: object) => call(group(tree)?.onChange, patch);
    let tree = render({ onCreate });
    click(button(footer(tree), "Next"));
    tree = render({ onCreate });
    // Wrong Review and Merge fields that the person types on Build wait for their own steps.
    change(tree, {
      autoApprove: true,
      reviewNotes: "n".repeat(2001),
      protectedPaths: "p".repeat(2001),
    });
    tree = render({ onCreate });
    click(button(footer(tree), "Next"));
    tree = render({ onCreate });
    expect(group(tree)).toMatchObject({ group: "review", problem: undefined });
    click(button(footer(tree), "Next"));
    tree = render({ onCreate });
    expect(group(tree)).toMatchObject({
      group: "review",
      problem: { field: "reviewNotes", message: "Use at most 2000 characters." },
    });
    change(tree, { reviewNotes: "" });
    tree = render({ onCreate });
    click(button(footer(tree), "Next"));
    tree = render({ onCreate });
    click(button(footer(tree), "Create Factory"));
    tree = render({ onCreate });
    expect(group(tree)).toMatchObject({ group: "merge", problem: { field: "protectedPaths" } });
    expect(onCreate).not.toHaveBeenCalled();
    change(tree, { protectedPaths: "db/migrations" });
    tree = render({ onCreate });
    click(button(footer(tree), "Create Factory"));
    expect(onCreate).toHaveBeenCalledWith(secondId, {
      ...settings,
      autoApprove: true,
      protectedPaths: "db/migrations",
    });
  });

  it("offers Add Project when every project has a Factory, and shows why creating failed", () => {
    const onOpenProject = vi.fn();
    const onClose = vi.fn();
    const tree = render({
      candidates: [],
      onOpenProject,
      onClose,
      error: "Could not create the Factory.",
    });
    expect(tree.some((node) => text(node) === "Every project has a Factory.")).toBe(true);
    expect(tree.find((node) => node.type === ErrorNotice)?.props.message).toBe(
      "Could not create the Factory.",
    );
    expect(button(footer(tree), "Next")).toBeUndefined();
    click(button(footer(tree), "Add Project"));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onOpenProject).toHaveBeenCalledOnce();
    const busy = render({ busy: true });
    expect(button(footer(busy), "Next")?.props.disabled).toBe(true);
  });
});

describe("Factory help", () => {
  const groups = ["build", "review", "merge"] as const;

  it("keeps every explanation in one Help section", () => {
    const tree = elements(FactoryHelp());
    expect(tree.find((node) => node.type === "h2")?.props.children).toBe("Help");
    expect(tree.filter((node) => node.props.title).map((node) => node.props.title)).toEqual([
      "Task stages",
      "Needs attention",
      "Build settings",
      "Review settings",
      "Merge settings",
      "Board columns",
      "Branches and clean-up",
    ]);
    const items = tree.filter((node) => node.type === "li").map(text);
    expect(items).toEqual(FACTORY_STAGES);
    expect(tree.filter((node) => node.type === "dt").map(text)).toEqual(
      groups.flatMap((group) => FACTORY_SETTING_HELP[group].map((entry) => entry.label)),
    );
    const all = tree.map(text).join(" ");
    expect(all).toContain("Spec, Queued, Building, In review, Deploying and Needs attention");
    expect(all).toContain(".github, CODEOWNERS, SECURITY.md or CONSTITUTION.md");
  });

  it("keeps sentences and paragraphs short, without semicolons or dashes", () => {
    const tree = elements(FactoryHelp());
    const paragraphs = tree
      .filter((node) => node.type === "li" || node.type === "dd" || node.type === "p")
      .map(text);
    for (const paragraph of paragraphs) {
      expect(paragraph).not.toMatch(/;|\u2014|--/);
      const sentences = paragraph.split(/(?<=\.)\s+(?=[A-Z"])/);
      expect(sentences.length, paragraph).toBeLessThanOrEqual(3);
      for (const sentence of sentences)
        expect(sentence.split(/\s+/).length, sentence).toBeLessThanOrEqual(25);
    }
  });
});
