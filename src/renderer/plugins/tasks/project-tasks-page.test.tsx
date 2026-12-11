import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PROJECT_TASK_COLUMNS,
  PROJECT_TASK_COLUMN_LIMIT,
  PROJECT_TASK_LIMIT,
  type ProjectTask,
  type Snapshot,
} from "../../../bridge/index.js";
import { defaultTextStyles } from "../../kit.js";
import { ProjectTaskColumnDialog } from "./project-task-column-dialog.js";
import { ProjectTaskDialog } from "./project-task-dialog.js";
import {
  allProjectTaskColumns,
  projectTaskColumns,
  projectTaskRow,
  projectTaskRows,
} from "./project-task-list.js";
import { detailsTask, taskDetails } from "./project-tasks-model.js";
import { ProjectTasksPage } from "./project-tasks-page.js";
import type { ProjectTasksApi } from "./project-tasks-session.js";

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
/** A known project, by its stored ID. */
const known = (id: number, path: string) => ({
  id: uuid(id),
  path,
  openedAt: `2026-12-0${id % 9}T00:00:00.000Z`,
});
/** The runtime of the loaded known project `id`. */
const loaded = (id: number, path: string, active = false) => ({
  id: uuid(id + 100),
  knownId: uuid(id),
  path,
  active,
  chatIds: [],
  workerIds: [],
});
const page = (snapshot: Partial<Snapshot>) =>
  renderToStaticMarkup(
    <ProjectTasksPage
      api={{} as ProjectTasksApi}
      snapshot={{ databaseEpoch: 1, projectTasksRevision: 0, ...snapshot } as Snapshot}
      active
      onOpenProject={() => {}}
      lines={{ horizontal: true, vertical: false, heading: true }}
      density="medium"
      fit={false}
      textStyles={defaultTextStyles}
    />,
  );

describe("Projects page", () => {
  it("asks for a project when none is known", () => {
    const html = page({ projects: [], openProjects: [] });
    expect(html).toContain("Open a project to track its tasks.");
    expect(html).toContain(">Open Project</button>");
    expect(html).not.toContain("New task");
  });

  it("shows the kanban view, project picker and view switcher for known projects", () => {
    const html = page({
      projects: [known(1, "/code/app"), known(2, "/code/api")],
      openProjects: [loaded(1, "/code/app", true)],
    });
    expect(html).toContain("New task");
    expect(html).toContain('aria-label="Task view"');
    expect(html).toContain(">Kanban<");
    expect(html).toContain(">List<");
    expect(html).toContain(">Project<");
    expect(html).toContain(">app<");
    expect(html).toContain(">api<");
    expect(html).toContain('role="status"');
    expect(html).toContain("Loading tasks");
  });

  it("lists every known project once in one picker and shows tasks of an unloaded one", () => {
    const both = page({
      projects: [known(1, "/code/app"), known(2, "/code/old")],
      openProjects: [loaded(1, "/code/app", true)],
    });
    expect(both).not.toContain('label="Open"');
    expect(both).not.toContain('label="Recent"');
    expect(both).toContain(">old<");
    expect(both.match(/>app</g)).toHaveLength(1);

    const unloaded = page({ projects: [known(2, "/code/old")], openProjects: [] });
    expect(unloaded).toContain("New task");
    expect(unloaded).not.toContain(">Open Project</button>");
    expect(unloaded).toContain('class="project-tasks-path" title="/code/old">old</p>');
  });

  it("hides the project picker with one known project", () => {
    const html = page({
      projects: [known(1, "/code/app")],
      openProjects: [loaded(1, "/code/app", true)],
    });
    expect(html).not.toContain(">Project<");
    expect(html).toContain('class="project-tasks-path" title="/code/app">app</p>');
  });
});

describe("Project task dialog and list", () => {
  it("labels the create and edit dialogs", () => {
    const create = renderToStaticMarkup(
      <ProjectTaskDialog
        editing={false}
        initial={{ name: "", description: "", status: "ready", tags: [] }}
        columns={DEFAULT_PROJECT_TASK_COLUMNS}
        knownTags={["api"]}
        busy={false}
        error=""
        onSave={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    for (const text of [
      "New task",
      "Name",
      "Column",
      "Tags",
      "Description",
      "Cancel",
      "Create task",
    ])
      expect(create).toContain(text);
    expect(create).toContain('placeholder="Add a tag and press Enter"');
    expect(create).toMatch(/<datalist[^>]*><option value="api"><\/option><\/datalist>/);
    expect(create).toContain('value="ready" selected=""');
    expect(create).not.toContain('aria-invalid="true"');
    const edit = renderToStaticMarkup(
      <ProjectTaskDialog
        editing
        initial={{ name: "Docs", description: "", status: "qa", tags: ["UI", "bug"] }}
        columns={[...DEFAULT_PROJECT_TASK_COLUMNS, { id: "qa", name: "QA" }]}
        knownTags={["UI", "api"]}
        busy={false}
        error="Could not save task. Disk is full."
        onSave={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(edit).toContain("Edit task");
    expect(edit).toContain(">Save<");
    expect(edit).toContain("Disk is full.");
    expect(edit).toContain('value="qa" selected=""');
    expect(edit).toContain('<ul class="project-task-dialog-tags" aria-label="Tags on this task">');
    expect(edit).toContain(">UI</");
    // Tags already on the task are not suggested again.
    expect(edit).toMatch(/<datalist[^>]*><option value="api"><\/option><\/datalist>/);
  });

  it("names new and renamed columns", () => {
    const dialog = (column?: { id: string; name: string }) =>
      renderToStaticMarkup(
        <ProjectTaskColumnDialog
          column={column}
          columns={DEFAULT_PROJECT_TASK_COLUMNS}
          busy={false}
          error=""
          onSave={vi.fn()}
          onClose={vi.fn()}
        />,
      );
    const create = dialog();
    expect(create).toContain("New column");
    expect(create).toContain(">Add column<");
    expect(create).toContain('value=""');
    const rename = dialog({ id: "ready", name: "Ready" });
    expect(rename).toContain("Rename column");
    expect(rename).toContain('value="Ready"');
    expect(rename).toContain(">Save<");
    expect(rename).not.toContain('aria-invalid="true"');
  });

  it("flattens descriptions and labels statuses for list rows", () => {
    expect(projectTaskColumns.map((column) => column.title)).toEqual([
      "Name",
      "Column",
      "Tags",
      "Description",
      "Updated",
    ]);
    expect(
      projectTaskRow(task({ status: "in-progress", tags: ["UI", "bug"] }), {
        name: "In-Progress",
        index: 2,
      }),
    ).toEqual({
      id: uuid(1),
      name: "Write docs",
      project: "",
      status: "In-Progress",
      tags: "UI, bug",
      description: "First line second <b>line</b>",
      updated: "2026-12-02T00:00:00.000Z",
      order: 2 * (PROJECT_TASK_LIMIT + 1),
    });
    expect(
      projectTaskRow(task({ status: "done", position: 9 }), { name: "Done", index: 3 }, 2).order,
    ).toBe(3 * (PROJECT_TASK_LIMIT + 1) + 2);
  });

  it("lists several projects' tasks with a Project column, sorted by project first", () => {
    expect(allProjectTaskColumns.map((column) => column.title)).toEqual([
      "Name",
      "Project",
      "Column",
      "Tags",
      "Description",
      "Updated",
    ]);
    const columns = [{ id: "backlog", name: "Backlog" }];
    const rows = projectTaskRows(
      [
        { label: "app", columns, tasks: [task({ id: uuid(1), status: "backlog" })] },
        { label: "api", columns, tasks: [task({ id: uuid(2), status: "backlog" })] },
      ],
      true,
    );
    expect(rows.map((row) => [row.id, row.project])).toEqual([
      [uuid(1), "app"],
      [uuid(2), "api"],
    ]);
    expect(rows[1]?.order).toBe(PROJECT_TASK_COLUMN_LIMIT * (PROJECT_TASK_LIMIT + 1));
    // One project's rows name no project.
    expect(projectTaskRows([{ label: "app", columns, tasks: [task()] }], false)[0]?.project).toBe(
      "",
    );
  });
});

describe("Task details on the Projects page", () => {
  const a = task({ id: uuid(1), name: "A" });
  const b = task({ id: uuid(2), name: "B" });
  const open = (entry: ProjectTask, focus = false) =>
    ({ type: "open", task: entry, focus }) as const;

  it("opens a clicked task, switches to another one and closes on request", () => {
    let state = taskDetails(undefined, open(a));
    expect(state).toEqual({ id: uuid(1), focus: false });
    state = taskDetails(state, open(b, true));
    expect(state).toEqual({ id: uuid(2), focus: true });
    expect(taskDetails(state, { type: "close" })).toBeUndefined();
  });

  it("follows changes to the shown task and closes when it is deleted or the project changes", () => {
    const state = taskDetails(undefined, open(a));
    const moved = { ...a, status: "done" as const, position: 3, name: "A renamed" };
    expect(taskDetails(state, { type: "tasks", tasks: [moved, b], loaded: true })).toBe(state);
    expect(detailsTask([moved, b], state?.id)).toMatchObject({ name: "A renamed", status: "done" });
    expect(taskDetails(state, { type: "tasks", tasks: [b], loaded: true })).toBeUndefined();
    // While a list is loading the panel stays open.
    expect(taskDetails(state, { type: "tasks", tasks: [], loaded: false })).toBe(state);
    expect(taskDetails(state, { type: "project" })).toBeUndefined();
    expect(taskDetails(undefined, { type: "tasks", tasks: [], loaded: true })).toBeUndefined();
  });

  it("keeps the board and list in a layout without the panel until a task is opened", () => {
    const html = page({ projects: [known(1, "/code/app")], openProjects: [] });
    expect(html).not.toContain("project-task-details");
    expect(html).not.toContain("project-tasks-body-details");
  });
});
