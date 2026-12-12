import { ContentSwitcher, Switch } from "@carbon/react";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import type {
  AllProjectTasks,
  ProjectTask,
  ProjectTaskColumn,
  Snapshot,
  StartFactorySpec,
} from "../../../bridge/index.js";
import {
  loadedProjects,
  PROJECT_TASK_COLUMN_LIMIT,
  PROJECT_TASK_LIMIT,
  recentProjects,
} from "../../../bridge/index.js";
import type { Rectangle, RowDensity, TableLines, TextStyles } from "../../kit.js";
import {
  AnchoredMenu,
  Button as AppButton,
  ErrorNotice,
  errorMessage,
  PageTitle,
} from "../../kit.js";
import {
  ALL_PROJECTS,
  ProjectFilter,
  ProjectPicker,
  pluginProjectIdentity,
  pluginProjects,
  projectLabel,
  selectedPluginProject,
} from "../projects.js";
import { ProjectTaskBoard } from "./project-task-board.js";
import { ProjectTaskColumnDialog } from "./project-task-column-dialog.js";
import { ProjectTaskDetails } from "./project-task-details.js";
import { ProjectTaskDialog } from "./project-task-dialog.js";
import { ProjectTaskList, type ProjectTaskListBoard } from "./project-task-list.js";
import {
  columnActions,
  columnName,
  detailsTask,
  emptyTaskDraft,
  projectTags,
  readTaskView,
  type TaskView,
  taskActions,
  taskDetails,
  taskDraft,
  writeTaskView,
} from "./project-tasks-model.js";
import { type ProjectTasksApi, ProjectTasksSession } from "./project-tasks-session.js";

const storage = () => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

/** The Factory as the board uses it (KB-ARCH-019); absent while the Factory plugin is off. */
export interface TaskFactory {
  startSpec(request: StartFactorySpec): Promise<{ specId: string }>;
  /** Shows the Specs page, where the newest spec opens first. */
  /** Open the Specs page on one project's spec. */
  /** Shows the spec on the Specs page, in its project named by stored ID. */
  openSpecs(spec: { project: string; specId: string }): void;
}

/** Every project's tasks as read together; `failed` names why the read failed. */
type AllTasks =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; epoch: number; value: AllProjectTasks };

/**
 * Projects home: a project's tasks as a kanban board, or a list of every project's tasks (or
 * one project's). A task of any project can be changed from the list.
 */
export function ProjectTasksPage({
  api,
  snapshot,
  active,
  factory,
  onOpenProject,
  lines,
  density,
  fit,
  textStyles,
}: {
  api: ProjectTasksApi;
  snapshot: Snapshot;
  active: boolean;
  factory?: TaskFactory | undefined;
  onOpenProject(): void;
  lines: TableLines;
  density: RowDensity;
  fit: boolean;
  textStyles: TextStyles;
}) {
  const [, render] = useReducer((count: number) => count + 1, 0);
  const session = useMemo(() => new ProjectTasksSession(api, render), [api]);
  useEffect(() => () => session.dispose(), [session]);
  const [view, setView] = useState<TaskView>(() => readTaskView(storage()));
  // A project's stored ID, or every project; the board always shows one project.
  const [filter, setFilter] = useState<string>(ALL_PROJECTS);
  // Listing every project, the project whose task is being changed or created.
  const [working, setWorking] = useState<string>();
  const [all, setAll] = useState<AllTasks>({ state: "loading" });
  const [editor, setEditor] = useState<{ task?: ProjectTask } | undefined>();
  const [columnEditor, setColumnEditor] = useState<{ column?: ProjectTaskColumn } | undefined>();
  const [menu, setMenu] = useState<{ id: string; bounds: Rectangle }>();
  const [selected, setSelected] = useState<string>();
  const [details, changeDetails] = useReducer(taskDetails, undefined);
  const opener = useRef<Element | null>(null);
  const projects = pluginProjects(recentProjects(snapshot), loadedProjects(snapshot));
  const pinned = projects.some((entry) => entry.id === filter) ? filter : ALL_PROJECTS;
  // The list of every project's tasks; the board, and a list filtered to one, show one project.
  const spanning = view === "list" && !pinned && projects.length > 1;
  const project = selectedPluginProject(projects, spanning ? working : pinned || undefined);
  const databaseEpoch = snapshot.databaseEpoch;
  const identity = pluginProjectIdentity(project, databaseEpoch);
  const revision = snapshot.pluginRevisions?.tasks;
  // A read for another database is never shown or changed.
  const read = all.state === "ready" && all.epoch === databaseEpoch ? all.value : undefined;
  const boards = read?.boards ?? [];
  const omitted = read?.omitted ?? 0;
  const boardOf = (projectId: string) => boards.find((board) => board.projectId === projectId);

  // Reload when the page becomes visible, the project changes or any task write lands.
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision is the reload signal.
  useEffect(() => {
    if (spanning) return;
    if (!identity) {
      session.show(undefined);
      return;
    }
    session.show(identity);
    if (active) void session.load(identity);
  }, [session, active, spanning, identity?.projectId, identity?.databaseEpoch, revision]);

  // Listing every project: read every project's boards together, again after any task write.
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision is the reload signal.
  useEffect(() => {
    if (!spanning || !active || databaseEpoch === undefined) return;
    let current = true;
    api.allProjectTasks({ databaseEpoch }).then(
      (value) => current && setAll({ state: "ready", epoch: databaseEpoch, value }),
      (cause: unknown) =>
        current &&
        setAll({
          state: "failed",
          error: `Could not load tasks. ${errorMessage(cause, "Try again.")}`,
        }),
    );
    return () => {
      current = false;
    };
  }, [api, spanning, active, databaseEpoch, revision]);

  // The working project's board comes from that read, so its tasks can change at once; a
  // project without tasks is read on its own.
  // biome-ignore lint/correctness/useExhaustiveDependencies: all is the board's source.
  useEffect(() => {
    if (!spanning || !identity) return;
    const board = boardOf(identity.projectId);
    if (board) session.adopt(identity, board);
    else if (read || all.state === "failed") {
      session.show(identity);
      if (active) void session.load(identity);
    }
  }, [session, spanning, active, identity?.projectId, identity?.databaseEpoch, all]);

  /** Lists every project: points the page's writes at `projectId`, the project of a task. */
  const work = (projectId: string) => {
    setWorking(projectId);
    const target = pluginProjectIdentity(
      projects.find((entry) => entry.id === projectId),
      databaseEpoch,
    );
    const board = boardOf(projectId);
    if (target && board) session.adopt(target, board);
  };
  const projectOfTask = (id: string) =>
    boards.find((board) => board.tasks.some((task) => task.id === id))?.projectId;

  // A project or database switch closes the details panel; listing every project, only a
  // database switch does.
  const shownKey = spanning
    ? `all:${databaseEpoch}`
    : identity
      ? `${identity.projectId}:${identity.databaseEpoch}`
      : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: shownKey is the close signal.
  useEffect(() => changeDetails({ type: "project" }), [shownKey]);

  const { columns, tasks, locked, busy, loaded } = session;
  /** Listing every project, makes the task's project the one its actions change. */
  const selectTask = (id: string) => {
    const owner = spanning ? projectOfTask(id) : undefined;
    if (owner && owner !== project?.id) work(owner);
  };
  const taskOf = (id: string) => {
    selectTask(id);
    return (
      tasks.find((entry) => entry.id === id) ??
      boards.flatMap((board) => board.tasks).find((entry) => entry.id === id)
    );
  };
  // Listing every project, the working project shows its own board, which a write changes first.
  const listBoards: ProjectTaskListBoard[] = boards.flatMap((board) => {
    const owner = projects.find((entry) => entry.id === board.projectId);
    if (!owner) return [];
    const own = !!identity && owner.id === identity.projectId && session.shows(identity) && loaded;
    return [
      {
        label: projectLabel(owner.path),
        columns: own ? columns : board.columns,
        tasks: own ? tasks : board.tasks,
      },
    ];
  });
  const shown = detailsTask(tasks, details?.id);
  // A deleted task closes its panel; moves and edits show through the live lookup.
  useEffect(() => changeDetails({ type: "tasks", tasks, loaded }), [tasks, loaded]);
  const openDetails = (task: ProjectTask, focus = false) => {
    opener.current = document.activeElement;
    changeDetails({ type: "open", task, focus });
  };
  const closeDetails = () => {
    const id = details?.id;
    changeDetails({ type: "close" });
    const fallback = !id
      ? null
      : document.querySelector<HTMLElement>(
          `[data-task-id="${CSS.escape(id)}"], tr[data-row-id="${CSS.escape(id)}"]`,
        );
    const target =
      opener.current instanceof HTMLElement && opener.current.isConnected
        ? opener.current
        : fallback;
    target?.focus();
  };
  const atLimit = tasks.length >= PROJECT_TASK_LIMIT;
  const openEditor = (task?: ProjectTask) => {
    session.error = "";
    setMenu(undefined);
    setEditor(task ? { task } : {});
  };
  const openColumnEditor = (column?: ProjectTaskColumn) => {
    session.error = "";
    setColumnEditor(column ? { column } : {});
  };
  const columnLimit = columns.length >= PROJECT_TASK_COLUMN_LIMIT;
  const columnMenu = (column: ProjectTaskColumn) =>
    columnActions(
      column,
      columns,
      busy,
      {
        rename: openColumnEditor,
        place: (entry, index) => identity && void session.placeColumn(identity, entry, index),
        remove: (entry) => identity && void session.removeColumn(identity, entry),
      },
      locked.includes(column.id),
    );
  const writeSpec = (task: ProjectTask) => {
    if (!identity || !factory || !project) return;
    let specId: string | undefined;
    void session
      .act(identity, "Could not start the spec.", async () => {
        specId = (await factory.startSpec({ ...identity, taskId: task.id })).specId;
      })
      .then((started) => started && specId && factory.openSpecs({ project: project.id, specId }));
  };
  // A person cannot put a task in a Factory column, so the editor offers the others.
  const editorColumns = (task?: ProjectTask) =>
    columns.filter((column) => !locked.includes(column.id) || column.id === task?.status);
  const place = (entry: ProjectTask, status: ProjectTask["status"], index: number) =>
    identity && void session.place(identity, entry, status, index);
  // The board passes the card's column, which adds the reorder group; the list leaves it out.
  const actions = (task: ProjectTask, column?: readonly ProjectTask[]) =>
    taskActions(
      task,
      busy,
      {
        close: () => setMenu(undefined),
        edit: openEditor,
        place,
        remove: (entry) => identity && void session.remove(identity, entry),
        ...(factory ? { spec: writeSpec } : {}),
      },
      columns,
      column,
      locked,
    );
  const changeView = (next: TaskView) => {
    setView(next);
    setMenu(undefined);
    writeTaskView(storage(), next);
  };
  const newTask = {
    id: "project-task-new",
    label: "New task",
    disabled: busy || !identity || atLimit,
    reason: atLimit ? `A project can have at most ${PROJECT_TASK_LIMIT} tasks` : undefined,
    run: () => openEditor(),
  };
  const controls = (
    <div className="project-tasks-controls">
      {view === "list" ? (
        <ProjectFilter
          projects={projects}
          value={pinned}
          className="project-tasks-project"
          onChoose={setFilter}
        />
      ) : (
        <ProjectPicker
          projects={projects}
          project={project}
          className="project-tasks-project"
          onChoose={setFilter}
        />
      )}
      <ContentSwitcher
        size="sm"
        className="project-tasks-view"
        selectedIndex={view === "list" ? 1 : 0}
        onChange={(selection) => changeView(selection.name === "list" ? "list" : "board")}
        aria-label="Task view"
      >
        <Switch name="board" text="Kanban" />
        <Switch name="list" text="List" />
      </ContentSwitcher>
    </div>
  );
  const menuTask = menu && tasks.find((task) => task.id === menu.id);
  const panel = shown && (
    <ProjectTaskDetails
      task={shown}
      column={columnName(columns, shown.status)}
      focusOnOpen={details?.focus ?? false}
      onEdit={openEditor}
      onClose={closeDetails}
    />
  );
  return (
    <main className="project-tasks-page" aria-label="Projects">
      {!project ? (
        <>
          <header className="table-controls">
            <PageTitle page="projects" className="table-title" />
          </header>
          <section className="welcome">
            <p>Open a project to track its tasks. Recent projects appear here too.</p>
            <AppButton variant="primary" onClick={onOpenProject}>
              Open Project
            </AppButton>
          </section>
        </>
      ) : view === "board" ? (
        <>
          <header className="table-controls">
            <PageTitle
              page="projects"
              className="table-title"
              primaryAction={newTask}
              actionBarItems={controls}
            />
            {projects.length === 1 && (
              <p className="project-tasks-path" title={project.path}>
                {projectLabel(project.path)}
              </p>
            )}
          </header>
          {session.error && !editor && !columnEditor && <ErrorNotice message={session.error} />}
          {loaded || session.error ? (
            <div className={`project-tasks-body${shown ? " project-tasks-body-details" : ""}`}>
              <ProjectTaskBoard
                columns={columns}
                tasks={tasks}
                active={active}
                busy={busy}
                actions={actions}
                columnActions={columnMenu}
                addColumnDisabled={columnLimit}
                onAddColumn={() => openColumnEditor()}
                onPlace={place}
                onOpen={openDetails}
              />
              {panel}
            </div>
          ) : (
            <p className="empty">Loading tasks…</p>
          )}
        </>
      ) : (
        <>
          {session.error && !editor && !columnEditor && <ErrorNotice message={session.error} />}
          {spanning && all.state === "failed" && <ErrorNotice message={all.error} />}
          {spanning && omitted > 0 && (
            <p className="project-tasks-omitted">
              {omitted === 1 ? "1 project" : `${omitted} projects`} with older tasks
              {omitted === 1 ? " is" : " are"} not listed. Choose a project to see its tasks.
            </p>
          )}
          <div className={`project-tasks-body${shown ? " project-tasks-body-details" : ""}`}>
            <ProjectTaskList
              tableId="projects"
              workspace={spanning ? "" : project.path}
              projects={spanning ? listBoards : undefined}
              pageActionBar={controls}
              columns={columns}
              tasks={tasks}
              lines={lines}
              density={density}
              fit={fit}
              textStyles={textStyles}
              selected={selected}
              onSelect={(id) => {
                setSelected(id);
                const task = taskOf(id);
                if (task) openDetails(task);
              }}
              onActivate={(id) => {
                setSelected(id);
                const task = taskOf(id);
                if (task) openDetails(task, true);
              }}
              onAdd={() => openEditor()}
              addDisabled={newTask.disabled}
              onActions={(id, bounds) => {
                setSelected(id);
                selectTask(id);
                setMenu({ id, bounds });
              }}
            />
            {panel}
          </div>
        </>
      )}
      {menu && menuTask && (
        <AnchoredMenu
          x={menu.bounds.x}
          y={menu.bounds.y + menu.bounds.height}
          label={`More actions for ${menuTask.name}`}
          groups={actions(menuTask)}
          onClose={() => setMenu(undefined)}
        />
      )}
      {editor && identity && (
        <ProjectTaskDialog
          editing={!!editor.task}
          initial={editor.task ? taskDraft(editor.task) : emptyTaskDraft(editorColumns()[0]?.id)}
          columns={editorColumns(editor.task)}
          knownTags={projectTags(tasks)}
          busy={busy}
          error={session.error}
          {...(spanning && !editor.task
            ? { project: { projects, value: project?.id ?? "", onChoose: work } }
            : {})}
          onClose={() => {
            if (!busy) setEditor(undefined);
          }}
          onSave={(draft) =>
            void session.save(identity, draft, editor.task).then((saved) => {
              if (saved) setEditor(undefined);
            })
          }
        />
      )}
      {columnEditor && identity && (
        <ProjectTaskColumnDialog
          column={columnEditor.column}
          columns={columns}
          busy={busy}
          error={session.error}
          onClose={() => {
            if (!busy) setColumnEditor(undefined);
          }}
          onSave={(name) =>
            void session.saveColumn(identity, name, columnEditor.column).then((saved) => {
              if (saved) setColumnEditor(undefined);
            })
          }
        />
      )}
      <p className="sr-only" role="status" aria-live="polite">
        {session.announcement}
      </p>
    </main>
  );
}
