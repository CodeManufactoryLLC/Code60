import { type DependencyList, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Spec, SpecContextItem, SpecStep } from "../../../bridge/index.js";
import { DropdownMenu, Modal } from "../../kit.js";
import type { TrajectoryPlace } from "../spec-trajectory.js";
import { CapabilityFiles } from "./capability-files.js";
import { ContextDialog, type SpecContextControls, SpecContextPanel } from "./specs-context.js";
import { reviseStepRequest, SpecView, writeRequest } from "./specs-page.js";

type Slot = { value?: unknown; dependencies?: DependencyList | undefined };
type Hooks = { slots: Slot[]; index: number; dirty: boolean };
const current = vi.hoisted(() => ({ hooks: undefined as Hooks | undefined }));
const next = () => {
  const hooks = current.hooks;
  if (!hooks) throw new Error("Missing hook scope");
  const index = hooks.index++;
  hooks.slots[index] ??= {};
  return { hooks, slot: hooks.slots[index] };
};

// Hooks without a DOM, so the panel's handlers can be called from the returned tree.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const { hooks, slot } = next();
    if (!Object.hasOwn(slot, "value"))
      slot.value = typeof initial === "function" ? initial() : initial;
    return [
      slot.value,
      (update: unknown) => {
        const value = typeof update === "function" ? update(slot.value) : update;
        if (!Object.is(value, slot.value)) {
          slot.value = value;
          hooks.dirty = true;
        }
      },
    ];
  },
  useRef: (value: unknown) => {
    const { slot } = next();
    slot.value ??= { current: value };
    return slot.value;
  },
  useEffectEvent: (fn: unknown) => fn,
  useCallback: (fn: unknown) => fn,
  useEffect: (run: () => void, deps?: unknown[]) => {
    const { slot } = next();
    if (deps?.length === 0 && !slot.value) {
      slot.value = true;
      run();
    }
  },
}));

afterEach(() => {
  current.hooks = undefined;
});

function mount<Props extends object>(component: (props: Props) => ReactNode, initial: Props) {
  const hooks: Hooks = { slots: [], index: 0, dirty: false };
  let props = initial;
  let tree: ReactNode;
  const render = (update: Partial<Props> = {}) => {
    props = { ...props, ...update };
    hooks.index = 0;
    hooks.dirty = false;
    current.hooks = hooks;
    tree = component(props);
    return tree;
  };
  render();
  return { render, tree: () => render() };
}

type Element = ReactElement<Record<string, unknown>>;
function findAll(tree: ReactNode, match: (element: Element) => boolean): Element[] {
  const found: Element[] = [];
  const visit = (node: ReactNode) => {
    if (Array.isArray(node)) for (const child of node) visit(child);
    if (!isValidElement<Record<string, unknown>>(node)) return;
    if (match(node)) found.push(node);
    visit(node.props.children as ReactNode);
    // A dialog's footer and a stage's actions hold controls too.
    for (const slot of [node.props.footer, node.props.actions])
      if (isValidElement(slot) || Array.isArray(slot)) visit(slot as ReactNode);
  };
  visit(tree);
  return found;
}
function find(tree: ReactNode, match: (element: Element) => boolean): Element {
  const [element] = findAll(tree, match);
  if (!element) throw new Error("Missing element");
  return element;
}
const text = (node: unknown): string =>
  Array.isArray(node)
    ? node.map(text).join("")
    : isValidElement<{ children?: unknown }>(node)
      ? text(node.props.children)
      : typeof node === "string" || typeof node === "number"
        ? String(node)
        : "";
const button = (tree: ReactNode, label: string) =>
  find(tree, (element) => typeof element.props.onClick === "function" && text(element) === label);
const menu = (tree: ReactNode, label: string) =>
  find(tree, (element) => element.type === DropdownMenu && element.props.label === label);
const choose = (tree: ReactNode, label: string, item: string) => {
  const items = menu(tree, label).props.items as { label: string; run(): void }[];
  const entry = items.find((each) => each.label === item);
  if (!entry) throw new Error(`Missing ${item}`);
  entry.run();
};
const dialog = (tree: ReactNode) => find(tree, (element) => element.type === ContextDialog);
const settle = () => new Promise((resolve) => setImmediate(resolve));

const at = "2026-12-04T09:30:00.000Z";
const note: SpecContextItem = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "note",
  title: "Call notes",
  text: "Alerts are missed.",
  addedAt: at,
  updatedAt: at,
};
const file: SpecContextItem = {
  id: "22222222-2222-4222-8222-222222222222",
  kind: "file",
  path: "docs/alerts.md",
  text: "Alerts",
  copiedAt: at,
  addedAt: at,
};
const link: SpecContextItem = {
  id: "44444444-4444-4444-8444-444444444444",
  kind: "link",
  url: "https://example.com/alerts",
  addedAt: at,
};

function panel(context: SpecContextItem[] = [note, file, link]) {
  const controls = {
    add: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
    refresh: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
  } satisfies SpecContextControls;
  const openLink = vi.fn(async () => true);
  const view = mount(SpecContextPanel, { context, controls, openLink, active: true });
  return { view, controls, openLink };
}

describe("Context panel", () => {
  it("opens a file-only note from Intent without offering an empty inline edit", () => {
    const { controls, openLink } = panel();
    const openFile = vi.fn();
    const shown = mount(SpecContextPanel, {
      context: [
        { ...note, fileName: "Full.md", fileOnly: true, text: "", fileDigest: "a".repeat(64) },
      ],
      controls,
      openLink,
      openFile,
      active: true,
    });
    expect(text(shown.tree())).toContain("Open in Files");
    const menuItems = menu(shown.tree(), "Actions for Call notes").props.items as {
      label: string;
    }[];
    expect(menuItems.map((item) => item.label)).toEqual(["Remove"]);
    (button(shown.tree(), note.title).props.onClick as (event: unknown) => void)({
      preventDefault: () => {},
    });
    expect(openFile).toHaveBeenCalledExactlyOnceWith("Full.md");
  });

  it("opens the attachment path, saves silently and sends only an explicit notification", async () => {
    const openFile = vi.fn();
    const path = "Reference.md";
    const { controls, openLink } = panel();
    const context = mount(SpecContextPanel, {
      context: [{ ...note, fileName: path }],
      controls,
      openLink,
      openFile,
      active: true,
    });
    const click = (tree: ReactNode, label: string) =>
      (button(tree, label).props.onClick as (event: unknown) => void)({ preventDefault: () => {} });
    click(context.tree(), note.title);
    expect(openFile).toHaveBeenCalledWith(path);
    const project = { databaseEpoch: 1, projectId: "Project" };
    const notify = vi.fn(async () => {});
    const reveal = vi.fn(async () => true);
    const files = vi.fn(async () => ({
      entries: [],
      label: "Open in Finder",
      file: { text: "Body", digest: "digest", modified: at },
    }));
    const viewer = mount(CapabilityFiles, {
      project,
      id: "owner",
      title: "Receipts",
      api: { files, reveal, openWebLink: openLink },
      initialPath: path,
      drafts: new Map(),
      notify,
    });
    await settle();
    expect(files).toHaveBeenCalledWith({
      ...project,
      operation: { action: "read", specId: "owner", path },
    });
    click(viewer.tree(), "Open in Finder");
    await settle();
    expect(reveal).toHaveBeenCalledWith({ ...project, id: "owner", path, file: true });
    click(viewer.tree(), "Edit");
    const submit = () =>
      (
        find(viewer.tree(), (element) => element.type === "form").props.onSubmit as (
          event: unknown,
        ) => void
      )({ preventDefault: () => {} });
    submit();
    await settle();
    expect(files).toHaveBeenCalledWith({
      ...project,
      operation: { action: "write", specId: "owner", path, text: "Body", expected: "digest" },
    });
    expect(notify).not.toHaveBeenCalled();
    click(viewer.tree(), "Notify Work Owner");
    expect(notify).not.toHaveBeenCalled();
    submit();
    await settle();
    expect(notify).toHaveBeenCalledExactlyOnceWith(
      "Receipts / Reference.md\nCapability owner",
      "owner",
    );
  });
  it("adds a note, a file and a link through the Add menu", async () => {
    const { view, controls } = panel([]);
    choose(view.tree(), "Add", "Note");
    const opened = dialog(view.tree());
    expect(opened.props.canSave).toBe(false);
    (opened.props.onChange as (draft: unknown) => void)({
      kind: "note",
      title: "Notes",
      text: "Body",
    });
    expect(dialog(view.tree()).props.canSave).toBe(true);
    (dialog(view.tree()).props.onSave as () => void)();
    await settle();
    expect(controls.add).toHaveBeenCalledWith({ kind: "note", title: "Notes", text: "Body" });
    expect(findAll(view.tree(), (element) => element.type === ContextDialog)).toHaveLength(0);

    choose(view.tree(), "Add", "File");
    (dialog(view.tree()).props.onChange as (draft: unknown) => void)({
      kind: "file",
      path: "docs/a.md",
    });
    (dialog(view.tree()).props.onSave as () => void)();
    await settle();
    expect(controls.add).toHaveBeenLastCalledWith({ kind: "file", path: "docs/a.md" });

    choose(view.tree(), "Add", "Link");
    (dialog(view.tree()).props.onChange as (draft: unknown) => void)({
      kind: "link",
      url: "https://a.example",
      label: "A",
    });
    (dialog(view.tree()).props.onSave as () => void)();
    await settle();
    expect(controls.add).toHaveBeenLastCalledWith({
      kind: "link",
      url: "https://a.example",
      label: "A",
    });
  });

  it("keeps the dialog open with the host's words when it refuses", async () => {
    const { view, controls } = panel([]);
    controls.add.mockRejectedValueOnce(new Error("Only text files can be attached"));
    choose(view.tree(), "Add", "File");
    (dialog(view.tree()).props.onChange as (draft: unknown) => void)({
      kind: "file",
      path: "logo.png",
    });
    (dialog(view.tree()).props.onSave as () => void)();
    await settle();
    expect(dialog(view.tree()).props.error).toBe("Only text files can be attached.");
    (dialog(view.tree()).props.onClose as () => void)();
    expect(findAll(view.tree(), (element) => element.type === ContextDialog)).toHaveLength(0);
  });

  it("edits, refreshes, opens and removes rows from their menus", async () => {
    const digest = "a".repeat(64);
    const { view, controls, openLink } = panel([
      { ...note, fileDigest: digest },
      { ...file, fileDigest: digest },
      link,
    ]);
    choose(view.tree(), "Actions for Call notes", "Edit");
    view.render({
      context: [{ ...note, fileDigest: "b".repeat(64) }, { ...file, fileDigest: digest }, link],
    });
    expect(dialog(view.tree()).props.editing).toBe(true);
    (dialog(view.tree()).props.onChange as (draft: unknown) => void)({
      kind: "note",
      itemId: note.id,
      title: "Call notes",
      text: "Changed",
    });
    (dialog(view.tree()).props.onSave as () => void)();
    await settle();
    expect(controls.update).toHaveBeenCalledWith(
      note.id,
      { kind: "note", text: "Changed" },
      digest,
    );

    choose(view.tree(), "Actions for docs/alerts.md", "Refresh");
    await settle();
    expect(controls.refresh).toHaveBeenCalledWith(file.id, digest);
    controls.refresh.mockRejectedValueOnce(new Error("The file is no longer in the project"));
    choose(view.tree(), "Actions for docs/alerts.md", "Refresh");
    await settle();
    expect(text(view.tree())).not.toContain("No context yet.");
    expect(find(view.tree(), (element) => element.props.message !== undefined).props.message).toBe(
      "The file is no longer in the project.",
    );

    choose(view.tree(), `Actions for ${link.url}`, "Open");
    expect(openLink).toHaveBeenCalledWith({ url: link.url });

    // Remove asks first; Cancel keeps the item.
    choose(view.tree(), `Actions for ${link.url}`, "Remove");
    const confirm = find(view.tree(), (element) => element.type === Modal);
    expect(confirm.props.title).toBe(`Remove ${link.url}?`);
    (button(view.tree(), "Cancel").props.onClick as () => void)();
    expect(controls.remove).not.toHaveBeenCalled();
    choose(view.tree(), `Actions for ${link.url}`, "Remove");
    (button(view.tree(), "Remove").props.onClick as () => void)();
    await settle();
    expect(controls.remove).toHaveBeenCalledWith(link.id);
    expect(findAll(view.tree(), (element) => element.type === Modal)).toHaveLength(0);
  });
});

describe("Step requests", () => {
  const spec: Spec = {
    id: "8f1d1d52-5a4c-4c35-9d9b-1b6f5b8f2a10",
    title: "Alerts",
    intent: "Show me alerts.",
    requirements: [],
    design: null,
    plan: null,
    context: [],
    steps: {
      intent: { status: "approved", approvedAt: at },
      requirements: { status: "empty" },
      design: { status: "empty" },
      plan: { status: "empty" },
    },
    revision: 3,
    createdAt: at,
    updatedAt: at,
  };
  const NOTE = "The spec has context attached; read it in code60_read_spec's reply.";
  const place = (stage: TrajectoryPlace["stage"]): TrajectoryPlace => ({
    stage,
    stalled: false,
    byHand: false,
  });
  const view = (value: Spec, step: SpecStep = "intent", at = place("intent")) => {
    const generate = vi.fn();
    const send = vi.fn();
    const mounted = mount(SpecView, {
      spec: value,
      step,
      place: at,
      busy: false,
      openLink: async () => false,
      changes: { status: "ready" as const, send, generate, open: vi.fn() },
    });
    return { mounted, generate, send };
  };
  const labels = (tree: ReactNode) =>
    findAll(tree, (element) => typeof element.props.onClick === "function").map(text);

  it("asks for a fresh read of the selected spec without copying attachments into chat", () => {
    const attached = { ...spec, context: [note, file, link] };
    for (const step of ["intent", "requirements", "design", "plan"] as const) {
      for (const request of [
        writeRequest(attached, step),
        reviseStepRequest(attached, step, "Shorter"),
      ]) {
        expect(request).toContain(`spec ${spec.id}`);
        expect(request).toContain(`the ${step} `);
        expect(request).toContain("Read the spec first");
        expect(request).toContain(NOTE);
        expect(request).not.toContain(note.text);
        expect(request).not.toContain(file.path);
        expect(request).not.toContain(link.url);
      }
    }
    const full = writeRequest(attached, "rest");
    expect(full).toContain(`Write the rest of spec ${spec.id}`);
    expect(full).toContain("Read the spec first");
    expect(full).toContain(NOTE);
  });

  it("adds the context sentence to Generate and Edit requests only when there is context", () => {
    expect(writeRequest(spec, "requirements")).not.toContain(NOTE);
    expect(reviseStepRequest(spec, "intent", "Shorter")).not.toContain(NOTE);
    const withContext: Spec = { ...spec, context: [note] };
    expect(writeRequest(withContext, "requirements")).toContain(NOTE);
    expect(writeRequest(spec, "rest")).not.toContain(NOTE);
    expect(writeRequest(withContext, "rest")).toContain(NOTE);
    const revise = reviseStepRequest(withContext, "intent", "Shorter");
    expect(revise).toContain("Shorter");
    expect(revise).toContain(NOTE);

    // A step's tab hands Generate full spec and Edit to the page, which builds the requests above.
    // The written intent offers both; writing the next step alone is the page's play button.
    const shown = view(withContext);
    expect(labels(shown.mounted.tree())).toEqual(["Edit", "Generate full spec"]);
    (button(shown.mounted.tree(), "Generate full spec").props.onClick as () => void)();
    expect(shown.generate).toHaveBeenLastCalledWith("rest");
    (button(shown.mounted.tree(), "Edit").props.onClick as () => void)();
    const field = find(
      shown.mounted.tree(),
      (element) => element.props.labelText === "Changes to intent",
    );
    (field.props.onChange as (event: unknown) => void)({ target: { value: "Shorter" } });
    (button(shown.mounted.tree(), "Submit").props.onClick as () => void)();
    expect(shown.send).toHaveBeenCalledWith("intent", "Shorter");
    // An unwritten step offers the rest of the spec in one turn, and nothing to edit.
    const unwritten = view(withContext, "requirements");
    expect(labels(unwritten.mounted.tree())).toEqual(["Generate full spec"]);
    (button(unwritten.mounted.tree(), "Generate full spec").props.onClick as () => void)();
    expect(unwritten.generate).toHaveBeenCalledWith("rest");
  });

  it("keeps the step in view when context changes, with the context on its own tab", () => {
    const { mounted } = view(spec, "requirements");
    const stage = () => find(mounted.tree(), (element) => element.props.stage !== undefined);
    expect(stage().props.stage).toBe("requirements");
    // The step's tab holds no Context control: the page shows the context on its own tab.
    expect(labels(mounted.tree()).join(" ")).not.toContain("Context");
    expect(findAll(mounted.tree(), (element) => element.type === SpecContextPanel)).toHaveLength(0);
    mounted.render({ spec: { ...spec, revision: 4, context: [note] } });
    expect(stage().props.stage).toBe("requirements");
    expect(findAll(mounted.tree(), (element) => element.type === SpecContextPanel)).toHaveLength(0);
  });

  it("only reads a step once the spec has left the draft", () => {
    const building = view(spec, "intent", place("factory-building"));
    expect(labels(building.mounted.tree())).toEqual([]);
    const stalled = view(spec, "intent", { stage: "factory-review", stalled: true, byHand: false });
    expect(labels(stalled.mounted.tree())).toEqual([]);
  });
});
