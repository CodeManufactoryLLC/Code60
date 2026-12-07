import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PROJECT_TASK_COLUMNS,
  type ProjectTask,
  type ProjectTaskColumn,
} from "../../../bridge/index.js";
import { ProjectTaskBoard } from "./project-task-board.js";
import { columnActions, taskActions } from "./project-tasks-model.js";

const uuid = (n: number) => `01900000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const task = (overrides: Partial<ProjectTask> = {}): ProjectTask => ({
  id: uuid(1),
  name: "Write docs",
  description: "First line\n\nsecond <b>line</b>",
  status: "backlog",
  tags: [],
  position: 0,
  revision: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
  ...overrides,
});
const handlers = { rename() {}, place() {}, remove() {} };
const board = (
  tasks: ProjectTask[],
  busy = false,
  columns: readonly ProjectTaskColumn[] = DEFAULT_PROJECT_TASK_COLUMNS,
  addColumnDisabled = false,
) =>
  renderToStaticMarkup(
    <ProjectTaskBoard
      columns={columns}
      tasks={tasks}
      active
      busy={busy}
      actions={(entry, column) =>
        taskActions(
          entry,
          busy,
          { close() {}, edit() {}, place() {}, remove() {} },
          columns,
          column,
        )
      }
      columnActions={(column) => columnActions(column, columns, busy, handlers)}
      addColumnDisabled={addColumnDisabled}
      onAddColumn={vi.fn()}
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
    expect(html).toMatch(/aria-label="More actions for column Backlog"[^>]*disabled=""/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*New column<\/button>/);
  });

  it("renders custom columns with their own menus, then New column", () => {
    const columns = [
      { id: uuid(70), name: "Todo" },
      { id: "done", name: "Shipped" },
    ];
    const html = board(
      [task({ status: uuid(70), tags: ["UI", "bug"] }), task({ id: uuid(2), status: "done" })],
      false,
      columns,
    );
    expect(html).toContain('style="--project-task-columns:2"');
    expect(html).toContain('Todo <span class="project-task-count">(1)</span>');
    expect(html).toContain('Shipped <span class="project-task-count">(1)</span>');
    expect(html).not.toContain("Backlog");
    expect(html).toContain('aria-label="More actions for column Todo"');
    expect(html).toContain('aria-label="More actions for column Shipped"');
    expect(html).toContain('aria-label="Write docs, Todo, UI, bug"');
    expect(html).toContain('<ul class="project-task-card-tags" aria-label="Tags">');
    expect(html).toContain(">UI</");
    expect(html.indexOf("Shipped")).toBeLessThan(html.indexOf("New column"));
    expect(board([], false, columns, true)).toMatch(
      /<button[^>]*disabled=""[^>]*>.*New column<\/button>/,
    );
  });
});
