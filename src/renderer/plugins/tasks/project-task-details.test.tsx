import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ProjectTask } from "../../../bridge/index.js";
import { closesDetails, DetailsCloseButton, ProjectTaskDetails } from "./project-task-details.js";

const task = (overrides: Partial<ProjectTask> = {}): ProjectTask => ({
  id: "01900000-0000-4000-8000-000000000001",
  name: "Write docs",
  description: "First line\n\nsecond <b>line</b>",
  status: "in-progress",
  tags: [],
  position: 0,
  revision: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
  ...overrides,
});
const details = (entry: ProjectTask) =>
  renderToStaticMarkup(
    <ProjectTaskDetails task={entry} column="In-Progress" onEdit={vi.fn()} onClose={vi.fn()} />,
  );

describe("Project task details", () => {
  it("shows the name, column, tags and full description read-only, labelled by the name", () => {
    const html = details(task());
    const label = html.match(/<aside class="project-task-details" aria-labelledby="([^"]+)"/)?.[1];
    expect(label).toBeTruthy();
    expect(html).toContain(`id="${label}"`);
    expect(html).toMatch(/<h2[^>]*tabindex="-1"[^>]*>Write docs<\/h2>/);
    expect(html).toContain("<dt>Column</dt><dd>In-Progress</dd>");
    // The column is a labelled field, not a tag; a task without tags says so.
    expect(html).not.toContain("cds--tag");
    expect(html).toContain(">No tags<");
    // The full text, line breaks and markup kept as text; the panel has no form fields.
    expect(html).toContain("First line\n\nsecond &lt;b&gt;line&lt;/b&gt;");
    expect(html).not.toMatch(/<(input|textarea|select)/);
  });

  it("shows each custom tag", () => {
    const html = details(task({ tags: ["UI", "needs review"] }));
    expect(html).toContain('<ul class="project-task-details-tags" aria-label="Tags">');
    expect(html.match(/cds--tag/g)?.length).toBeGreaterThanOrEqual(2);
    expect(html).toContain(">needs review</");
    expect(html).not.toContain(">No tags<");
  });

  it("shows No description for an empty description", () => {
    const html = details(task({ description: "" }));
    expect(html).toContain("project-task-details-empty");
    expect(html).toContain(">No description<");
  });

  it("offers Edit and a labelled Close button", () => {
    const html = details(task());
    expect(html).toContain(">Edit</button>");
    expect(html).toContain('aria-label="Close task details"');
    expect(html).toContain('data-tooltip="Close"');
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
