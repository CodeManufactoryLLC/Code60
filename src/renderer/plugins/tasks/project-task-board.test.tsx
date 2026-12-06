import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ProjectTask } from "../../../bridge/index.js";
import { ProjectTaskBoard } from "./project-task-board.js";
import { taskActions } from "./project-tasks-model.js";

const uuid = (n: number) => `01900000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const task = (overrides: Partial<ProjectTask> = {}): ProjectTask => ({
  id: uuid(1),
  name: "Write docs",
  description: "First line\n\nsecond <b>line</b>",
  status: "backlog",
  position: 0,
  revision: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
  ...overrides,
});
const board = (tasks: ProjectTask[], busy = false) =>
  renderToStaticMarkup(
    <ProjectTaskBoard
      tasks={tasks}
      active
      busy={busy}
      actions={(entry, column) =>
        taskActions(entry, busy, { close() {}, edit() {}, place() {}, remove() {} }, column)
      }
      onPlace={vi.fn()}
      onOpen={vi.fn()}
    />,
  );

describe("Project task board", () => {
  it("renders four labelled columns with counts, cards and keyboard actions", () => {
    const html = board([
      task(),
      task({ id: uuid(2), name: "Ship", status: "done", description: "" }),
    ]);
    for (const heading of ["Backlog", "Ready", "In-Progress", "Done"])
      expect(html).toContain(`${heading} <span class="project-task-count">`);
    expect(html).toContain("(1)</span>");
    expect(html).toContain("(0)</span>");
    expect(html.match(/No tasks/g)).toHaveLength(2);
    expect(html).toContain('aria-label="More actions for Write docs"');
    // The name is plain text: a click opens details and editing goes through More actions.
    expect(html).toContain('<h3 class="project-task-card-name">Write docs</h3>');
    expect(html).not.toMatch(/<button[^>]*project-task-card-name/);
    expect(html).toContain('draggable="true"');
    expect(html).toContain("second &lt;b&gt;line&lt;/b&gt;");
    expect(html).not.toContain("cds--tag");
    // No drag is in progress, so no column shows a drop placeholder.
    expect(html).not.toContain("project-task-card-placeholder");
  });

  it("makes each card a named keyboard stop that the board can find again after a move", () => {
    const html = board([task(), task({ id: uuid(2), name: "Ship", position: 1 })]);
    expect(html).toContain(
      `data-task-id="${uuid(1)}" tabindex="0" aria-label="Write docs, Backlog"`,
    );
    expect(html).toContain(`data-task-id="${uuid(2)}" tabindex="0" aria-label="Ship, Backlog"`);
    // Cards render in column order.
    expect(html.indexOf("Write docs")).toBeLessThan(html.indexOf(">Ship<"));
  });

  it("disables dragging and the menu while a write is pending", () => {
    const html = board([task()], true);
    expect(html).toContain('draggable="false"');
    expect(html).toMatch(/aria-label="More actions for Write docs"[^>]*disabled=""/);
  });
});
