import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  PROJECT_TASK_LIMIT,
  PROJECT_TASK_STATUS_LIST,
  type ProjectTask,
  type Snapshot,
} from "../../../bridge/index.js";
import { defaultTextStyles } from "../../kit.js";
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
  specId: uuid(101),
  name: "Write docs",
  status: "spec",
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
/** The known project `id`, loaded with its own runtime. */
const loaded = (id: number, path: string, active = false) => ({
  ...known(id, path),
  instanceId: uuid(id + 100),
  loaded: { active, chatIds: [], workerIds: [] },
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
    const html = page({ knownProjects: [] });
    expect(html).toContain("Open a project to track its tasks.");
    expect(html).toContain(">Open Project</button>");
    expect(html).not.toContain("New spec");
  });

  it("shows the list and project picker for known projects, with no board or view switch", () => {
    const html = page({
      knownProjects: [loaded(1, "/code/app", true), known(2, "/code/api")],
    });
    expect(html).toContain("New spec");
    expect(html).not.toContain('aria-label="Task view"');
    expect(html).not.toContain(">Kanban<");
    expect(html).not.toContain("project-task-board");
    expect(html).toContain("<table");
    expect(html).toContain(">Project<");
    expect(html).toContain(">app<");
    expect(html).toContain(">api<");
    expect(html).toContain('role="status"');
  });

  it("lists every known project once in one picker and shows tasks of an unloaded one", () => {
    const both = page({
      knownProjects: [loaded(1, "/code/app", true), known(2, "/code/old")],
    });
    expect(both).not.toContain('label="Open"');
    expect(both).not.toContain('label="Recent"');
    expect(both).toContain(">old<");
    expect(both.match(/>app</g)).toHaveLength(1);

    const unloaded = page({ knownProjects: [known(2, "/code/old")] });
    expect(unloaded).toContain("New spec");
    expect(unloaded).not.toContain(">Open Project</button>");
    expect(unloaded).toContain("<table");
  });

  it("hides the project picker with one known project", () => {
    const html = page({
      knownProjects: [loaded(1, "/code/app", true)],
    });
    expect(html).not.toContain(">Project<");
    expect(html).toContain("New spec");
    // The one project's name stands in for the picker, and the list waits for its tasks.
    expect(html).toContain('class="project-tasks-path" title="/code/app">app</p>');
    expect(html).toContain("Loading specs…");
    // Several projects show no single name.
    const both = page({ knownProjects: [loaded(1, "/code/app", true), known(2, "/code/api")] });
    expect(both).not.toContain("project-tasks-path");
    expect(both).toContain("Loading specs…");
  });
});

describe("Project task dialog and list", () => {
  it("labels the create and edit dialogs", () => {
    const create = renderToStaticMarkup(
      <ProjectTaskDialog
        editing={false}
        initial={{ name: "", description: "", tags: [] }}
        knownTags={["api"]}
        busy={false}
        error=""
        onSave={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    for (const text of ["New spec", "Name", "Tags", "Description", "Cancel", "Create spec"])
      expect(create).toContain(text);
    // A new task's description starts its spec.
    expect(create).toContain("Starts the spec: the spec assistant");
    expect(create).toMatch(/<textarea/);
    expect(create).toContain('placeholder="Add a tag and press Enter"');
    expect(create).toMatch(/<datalist[^>]*><option value="api"><\/option><\/datalist>/);
    // A new task always starts in Spec, so the dialog offers no status field.
    expect(create).not.toContain("Column");
    expect(create).not.toMatch(/<select/);
    expect(create).not.toContain('aria-invalid="true"');
    const edit = renderToStaticMarkup(
      <ProjectTaskDialog
        editing
        initial={{ name: "Docs", description: "", tags: ["UI", "bug"] }}
        knownTags={["UI", "api"]}
        busy={false}
        error="Could not save the spec. Disk is full."
        onSave={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(edit).toContain("Edit spec");
    expect(edit).toContain(">Save<");
    expect(edit).toContain("Disk is full.");
    // Editing never moves a task, so there is no status field here either.
    expect(edit).not.toContain("Column");
    // A saved task's intent lives in its spec, so editing offers no Description.
    expect(edit).not.toContain("Description");
    expect(edit).not.toMatch(/<textarea/);
    expect(edit).not.toMatch(/<select/);
    expect(edit).toContain('<ul class="project-task-dialog-tags" aria-label="Tags on this spec">');
    expect(edit).toContain(">UI</");
    // Tags already on the task are not suggested again.
    expect(edit).toMatch(/<datalist[^>]*><option value="api"><\/option><\/datalist>/);
  });

  it("labels statuses for list rows", () => {
    expect(projectTaskColumns.map((column) => column.title)).toEqual([
      "Name",
      "Status",
      "Tags",
      "Updated",
    ]);
    expect(
      projectTaskRow(task({ status: "factory-queued", tags: ["UI", "bug"] }), {
        name: "Queued",
        index: 2,
      }),
    ).toEqual({
      id: uuid(1),
      name: "Write docs",
      project: "",
      status: "Queued",
      tags: "UI, bug",
      updated: "2026-12-02T00:00:00.000Z",
      order: 2 * (PROJECT_TASK_LIMIT + 1),
    });
    expect(
      projectTaskRow(task({ status: "done", position: 9 }), { name: "Done", index: 8 }, 2).order,
    ).toBe(8 * (PROJECT_TASK_LIMIT + 1) + 2);
  });

  it("lists several projects' tasks with a Project column, sorted by project first", () => {
    expect(allProjectTaskColumns.map((column) => column.title)).toEqual([
      "Name",
      "Project",
      "Status",
      "Tags",
      "Updated",
    ]);
    const rows = projectTaskRows(
      [
        { label: "app", tasks: [task({ id: uuid(1), status: "done" })] },
        { label: "api", tasks: [task({ id: uuid(2), status: "spec" })] },
      ],
      true,
    );
    expect(rows.map((row) => [row.id, row.project, row.status])).toEqual([
      [uuid(1), "app", "Done"],
      [uuid(2), "api", "Draft"],
    ]);
    // The first project's last status still sorts before the second project's first.
    expect(rows[0]?.order).toBeLessThan(rows[1]?.order ?? 0);
    expect(rows[1]?.order).toBe(PROJECT_TASK_STATUS_LIST.length * (PROJECT_TASK_LIMIT + 1));
    // One project's rows name no project.
    expect(projectTaskRows([{ label: "app", tasks: [task()] }], false)[0]?.project).toBe("");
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

  it("keeps the list in a layout without the panel until a task is opened", () => {
    const html = page({ knownProjects: [known(1, "/code/app")] });
    expect(html).not.toContain("project-task-details");
    expect(html).not.toContain("project-tasks-body-details");
  });
});
