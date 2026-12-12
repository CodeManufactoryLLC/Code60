import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  PROJECT_TASK_COLUMNS,
  PROJECT_TASK_LIMIT,
  type ProjectTask,
} from "../../../bridge/index.js";
import { defaultTextStyles, orderedRows, parseView } from "../../kit.js";
import { ProjectTaskList, projectTaskRows } from "./project-task-list.js";

const uuid = (n: number) => `01900000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const task = (n: number, status: ProjectTask["status"], position: number): ProjectTask => ({
  id: uuid(n),
  name: `Task ${n}`,
  description: "",
  status,
  tags: n === 1 ? ["UI", "bug"] : [],
  position,
  revision: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: `2026-12-0${n}T00:00:00.000Z`,
});

describe("Project task list", () => {
  it("orders rows by column, then by position in the column, by default", () => {
    // Saved positions may have gaps from before renumbering; the rank in the column is used.
    const tasks = [
      task(1, "done", 0),
      task(2, "backlog", 700),
      task(3, "factory-spec", 0),
      task(4, "backlog", 3),
      task(5, "factory-building", 0),
    ];
    const rows = projectTaskRows([{ label: "", tasks }], false);
    const sorted = orderedRows(rows, { key: "order", desc: false }, () => true);
    expect(sorted.map((row) => row.name)).toEqual([
      "Task 4",
      "Task 2",
      "Task 3",
      "Task 5",
      "Task 1",
    ]);
    expect(Math.max(...rows.map((row) => row.order))).toBeLessThan(
      PROJECT_TASK_COLUMNS.length * (PROJECT_TASK_LIMIT + 1),
    );
    expect(rows.find((row) => row.id === uuid(1))).toMatchObject({
      status: "Done",
      tags: "UI, bug",
      project: "",
    });
    expect(rows.find((row) => row.id === uuid(3))).toMatchObject({ status: "Spec" });
    expect(rows.find((row) => row.id === uuid(5))).toMatchObject({ status: "Building" });
  });

  it("is not overridden by a saved table view, which keeps no sort", () => {
    const saved = parseView(JSON.stringify({ sort: { key: "updated", desc: true } }), {
      lines: { horizontal: true, vertical: false, heading: true },
      density: "medium",
      fit: false,
    });
    expect(saved).not.toHaveProperty("sort");
  });

  it("makes rows keyboard stops so Enter can open a task's details", () => {
    const html = renderToStaticMarkup(
      <ProjectTaskList
        tableId="projects"
        workspace="/code/app"
        tasks={[task(1, "factory-queued", 0), task(2, "backlog", 0)]}
        lines={{ horizontal: true, vertical: false, heading: true }}
        density="medium"
        fit={false}
        textStyles={defaultTextStyles}
        selected={undefined}
        onSelect={() => {}}
        onActivate={() => {}}
        onAdd={() => {}}
        addDisabled={false}
        onActions={() => {}}
      />,
    );
    for (const n of [1, 2])
      expect(html).toMatch(new RegExp(`<tr[^>]*data-row-id="${uuid(n)}"[^>]*tabindex="0"`));
    expect(html).toContain(">Queued<");
    expect(html).toContain(">Backlog<");
    expect(html).toContain(">UI, bug<");
    // Board order by default: the first column's task row comes first.
    expect(html.indexOf(`data-row-id="${uuid(2)}"`)).toBeLessThan(
      html.indexOf(`data-row-id="${uuid(1)}"`),
    );
  });
});
