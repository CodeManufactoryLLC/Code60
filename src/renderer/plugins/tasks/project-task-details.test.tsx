import type { EffectCallback, ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ProjectTask } from "../../../bridge/index.js";
import { closesDetails, DetailsCloseButton, ProjectTaskDetails } from "./project-task-details.js";

// The panel's hooks are replaced so it can be called as a function and its handlers run
// without a DOM; server rendering runs no effects either way.
const hooks = vi.hoisted(() => ({
  effect: undefined as EffectCallback | undefined,
  focus: vi.fn(),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (effect: EffectCallback) => {
    hooks.effect = effect;
  },
  useId: () => "details-heading",
  useRef: () => ({ current: { focus: hooks.focus } }),
}));

const task = (overrides: Partial<ProjectTask> = {}): ProjectTask => ({
  id: "01900000-0000-4000-8000-000000000001",
  specId: "01900000-0000-4000-8000-000000000101",
  name: "Write docs",
  status: "factory-building",
  tags: [],
  position: 0,
  revision: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
  ...overrides,
});
const details = (entry: ProjectTask, onOpenSpec?: (task: ProjectTask) => void) =>
  renderToStaticMarkup(
    <ProjectTaskDetails
      task={entry}
      status="Building"
      onEdit={vi.fn()}
      onOpenSpec={onOpenSpec}
      onClose={vi.fn()}
    />,
  );

type Node = ReactElement<{
  children?: ReactNode;
  onClick?(): void;
  onKeyDown?(event: unknown): void;
}>;
/** Elements of a tree returned by calling a component, depth first. */
function elements(node: ReactNode): Node[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as Node;
  return [element, ...elements(element.props.children)];
}
const text = (node: ReactNode): string =>
  typeof node === "string"
    ? node
    : Array.isArray(node)
      ? node.map(text).join("")
      : node && typeof node === "object" && "props" in node
        ? text((node as Node).props.children)
        : "";

describe("Project task details", () => {
  it("shows the name, status and tags read-only, labelled by the name", () => {
    const html = details(task());
    expect(html).toContain('<aside class="project-task-details" aria-labelledby="details-heading"');
    expect(html).toContain('id="details-heading"');
    expect(html).toMatch(/<h2[^>]*tabindex="-1"[^>]*>Write docs<\/h2>/);
    expect(html).toContain("<dt>Status</dt><dd>Building</dd>");
    // The status is a labelled field, not a tag; a task without tags says so.
    expect(html).not.toContain("cds--tag");
    expect(html).toContain(">No tags<");
    // A task has no description of its own: its spec holds the intent.
    expect(html).not.toContain("Description");
    expect(html).not.toMatch(/<(input|textarea|select)/);
  });

  it("shows each custom tag", () => {
    const html = details(task({ tags: ["UI", "needs review"] }));
    expect(html).toContain('<ul class="project-task-details-tags" aria-label="Tags">');
    expect(html.match(/cds--tag/g)?.length).toBeGreaterThanOrEqual(2);
    expect(html).toContain(">needs review</");
    expect(html).not.toContain(">No tags<");
  });

  it("offers Open spec while the Specs plugin is on, Edit always, and a labelled Close button", () => {
    const html = details(task(), vi.fn());
    expect(html).toContain(">Open spec</button>");
    expect(html.indexOf(">Open spec<")).toBeLessThan(html.indexOf(">Edit<"));
    expect(html).toContain(">Edit</button>");
    expect(html).toContain('aria-label="Close task details"');
    expect(html).toContain('data-tooltip="Close"');
    expect(details(task())).not.toContain("Open spec");
  });

  it("runs Open spec, Edit and Escape with the shown task", () => {
    const onEdit = vi.fn();
    const onOpenSpec = vi.fn();
    const onClose = vi.fn();
    const shown = task();
    const tree = ProjectTaskDetails({
      task: shown,
      status: "Building",
      onEdit,
      onOpenSpec,
      onClose,
    });
    const buttons = elements(tree).filter((node) => typeof node.props.onClick === "function");
    buttons.find((node) => text(node.props.children) === "Open spec")?.props.onClick?.();
    buttons.find((node) => text(node.props.children) === "Edit")?.props.onClick?.();
    expect(onOpenSpec).toHaveBeenCalledWith(shown);
    expect(onEdit).toHaveBeenCalledWith(shown);
    const event = (key: string) => ({ key, preventDefault: vi.fn(), stopPropagation: vi.fn() });
    const enter = event("Enter");
    tree.props.onKeyDown(enter);
    expect(enter.preventDefault).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    const escapeKey = event("Escape");
    tree.props.onKeyDown(escapeKey);
    expect(escapeKey.preventDefault).toHaveBeenCalled();
    expect(escapeKey.stopPropagation).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("takes focus when opened from the keyboard only", () => {
    hooks.focus.mockClear();
    ProjectTaskDetails({ task: task(), status: "Building", onEdit() {}, onClose() {} });
    hooks.effect?.();
    expect(hooks.focus).not.toHaveBeenCalled();
    ProjectTaskDetails({
      task: task(),
      status: "Building",
      focusOnOpen: true,
      onEdit() {},
      onClose() {},
    });
    hooks.effect?.();
    expect(hooks.focus).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape only", () => {
    expect(closesDetails({ key: "Escape" })).toBe(true);
    for (const key of ["Enter", " ", "Esc", "Tab"]) expect(closesDetails({ key })).toBe(false);
  });

  it("wires the Close button to onClose", () => {
    const onClose = vi.fn();
    // DetailsCloseButton has no hooks, so its element can be inspected without a DOM.
    const button = DetailsCloseButton({ onClose });
    expect(button.props).toMatchObject({ type: "button", "aria-label": "Close task details" });
    button.props.onClick();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(renderToStaticMarkup(button)).toBe(
      renderToStaticMarkup(<DetailsCloseButton onClose={() => {}} />),
    );
    // The panel renders this button.
    expect(details(task())).toContain(renderToStaticMarkup(button));
  });
});
