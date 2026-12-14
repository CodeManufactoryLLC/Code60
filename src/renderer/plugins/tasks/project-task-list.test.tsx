import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  PROJECT_TASK_LIMIT,
  PROJECT_TASK_STATUS_LIST,
  type ProjectTask,
} from "../../../bridge/index.js";
import { defaultTextStyles, orderedRows, parseView } from "../../kit.js";
import {
  allProjectTaskColumns,
  ProjectTaskList,
  projectTaskColumns,
  projectTaskRows,
} from "./project-task-list.js";

const uuid = (n: number) => `01900000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const task = (n: number, status: ProjectTask["status"], position: number): ProjectTask => ({
  id: uuid(n),
  specId: uuid(100 + n),
  name: `Task ${n}`,
  status,
  tags: n === 1 ? ["UI", "bug"] : [],
  position,
  revision: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: `2026-12-0${n}T00:00:00.000Z`,
});

describe("Project task list", () => {
  it("orders rows by status, then by position in the status, by default", () => {
    // Saved positions may have gaps from before renumbering; the rank in the status is used.
    const tasks = [
      task(1, "done", 0),
      task(2, "spec", 700),
      task(3, "ready", 0),
      task(4, "spec", 3),
      task(5, "factory-building", 0),
      task(6, "running", 0),
    ];
    const rows = projectTaskRows([{ label: "", tasks }], false);
    const sorted = orderedRows(rows, { key: "order", desc: false }, () => true);
    expect(sorted.map((row) => row.name)).toEqual([
      "Task 4",
      "Task 2",
      "Task 3",
      "Task 5",
      "Task 6",
      "Task 1",
    ]);
    expect(Math.max(...rows.map((row) => row.order))).toBeLessThan(
      PROJECT_TASK_STATUS_LIST.length * (PROJECT_TASK_LIMIT + 1),
    );
    expect(rows.find((row) => row.id === uuid(1))).toMatchObject({
      status: "Done",
      tags: "UI, bug",
      project: "",
    });
    expect(rows.find((row) => row.id === uuid(1))).not.toHaveProperty("description");
    expect(rows.find((row) => row.id === uuid(2))).toMatchObject({ status: "Draft" });
    expect(rows.find((row) => row.id === uuid(3))).toMatchObject({ status: "Ready" });
    expect(rows.find((row) => row.id === uuid(5))).toMatchObject({ status: "Building" });
    expect(rows.find((row) => row.id === uuid(6))).toMatchObject({ status: "Running" });
  });

  it("sorts several projects by project first and shows a Project column", () => {
    const rows = projectTaskRows(
      [
        { label: "web", tasks: [task(1, "done", 0)] },
        { label: "api", tasks: [task(2, "spec", 0)] },
      ],
      true,
    );
    const sorted = orderedRows(rows, { key: "order", desc: false }, () => true);
    expect(sorted.map((row) => `${row.project} ${row.name}`)).toEqual(["web Task 1", "api Task 2"]);
    // The list has no Description column; Project follows Name when several projects show.
    expect(projectTaskColumns.map((column) => column.title)).toEqual([
      "Name",
      "Status",
      "Tags",
      "Updated",
    ]);
    expect(allProjectTaskColumns.map((column) => column.title)).toEqual([
      "Name",
      "Project",
      "Status",
      "Tags",
      "Updated",
    ]);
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
        tasks={[task(1, "factory-queued", 0), task(2, "spec", 0)]}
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
    expect(html).toContain(">Draft<");
    expect(html).not.toContain(">Description<");
    expect(html).toContain(">UI, bug<");
    // Status order by default: the Spec task's row comes first.
    expect(html.indexOf(`data-row-id="${uuid(2)}"`)).toBeLessThan(
      html.indexOf(`data-row-id="${uuid(1)}"`),
    );
  });

  it("says the tasks are loading until they are read, then that there are none", () => {
    const empty = (loading: boolean) =>
      renderToStaticMarkup(
        <ProjectTaskList
          tableId="projects"
          workspace="/code/app"
          tasks={[]}
          loading={loading}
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
    expect(empty(true)).toContain("Loading specs…");
    expect(empty(true)).not.toContain("No specs yet.");
    expect(empty(false)).toContain("No specs yet.");
  });
});
