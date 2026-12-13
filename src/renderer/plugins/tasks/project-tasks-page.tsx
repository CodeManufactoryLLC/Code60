import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import type {
  AllProjectTasks,
  PluginProjectRequest,
  ProjectTask,
  ProjectTaskBoard,
  QueueFactoryTask,
  Snapshot,
} from "../../../bridge/index.js";
import {
  loadedProjects,
  PROJECT_TASK_LIMIT,
  projectTaskStatusName,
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
  pluginProjectIdentity,
  pluginProjects,
  projectLabel,
  selectedPluginProject,
} from "../projects.js";
import { ProjectTaskDetails } from "./project-task-details.js";
import { ProjectTaskDialog } from "./project-task-dialog.js";
import { ProjectTaskList, type ProjectTaskListBoard } from "./project-task-list.js";
import {
  detailsTask,
  emptyTaskDraft,
  projectTags,
  queuedTasks,
  taskActions,
  taskDetails,
  taskDraft,
} from "./project-tasks-model.js";
import { type ProjectTasksApi, ProjectTasksSession } from "./project-tasks-session.js";

/**
 * What the list asks of the Specs and Factory plugins (KB-ARCH-019). Each member is absent while
 * the plugin behind it is off.
 */
export interface TaskSpecs {
  /** Shows the spec on the Specs page, in its project named by stored ID. */
  open?(spec: { project: string; specId: string }): void;
  /** Opens the Workflows wizard with the spec's plan, as Run Manually on the Specs page does. */
  run?(project: PluginProjectRequest, specId: string): Promise<void>;
  /** Adds a Ready task to the end of the project's Factory queue. */
  queue?(request: QueueFactoryTask): Promise<ProjectTaskBoard>;
}

/** Every project's tasks as read together; `failed` names why the read failed. */
type AllTasks =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; epoch: number; value: AllProjectTasks };

/**
 * Projects home: a list of every project's tasks, or one project's. Every task has one spec; a
 * task of any project can be changed, queued or run from the list.
 */
export function ProjectTasksPage({
  api,
  snapshot,
  active,
  specs = {},
  onOpenProject,
  lines,
  density,
  fit,
  textStyles,
}: {
  api: ProjectTasksApi;
  snapshot: Snapshot;
  active: boolean;
  specs?: TaskSpecs;
  onOpenProject(): void;
  lines: TableLines;
  density: RowDensity;
  fit: boolean;
  textStyles: TextStyles;
}) {
  const [, render] = useReducer((count: number) => count + 1, 0);
  const session = useMemo(() => new ProjectTasksSession(api, render), [api]);
  useEffect(() => () => session.dispose(), [session]);
  // A project's stored ID, or every project.
  const [filter, setFilter] = useState<string>(ALL_PROJECTS);
  // Listing every project, the project whose task is being changed or created.
  const [working, setWorking] = useState<string>();
  const [all, setAll] = useState<AllTasks>({ state: "loading" });
  const [editor, setEditor] = useState<{ task?: ProjectTask } | undefined>();
  const [menu, setMenu] = useState<{ id: string; bounds: Rectangle }>();
  const [selected, setSelected] = useState<string>();
  const [details, changeDetails] = useReducer(taskDetails, undefined);
  const opener = useRef<Element | null>(null);
  const projects = pluginProjects(recentProjects(snapshot), loadedProjects(snapshot));
  const pinned = projects.some((entry) => entry.id === filter) ? filter : ALL_PROJECTS;
  // The list of every project's tasks; a list filtered to one shows one project.
  const spanning = !pinned && projects.length > 1;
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

  const { tasks, busy, loaded } = session;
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
  const openSpec =
    specs.open &&
    ((task: ProjectTask) => {
      if (project) specs.open?.({ project: project.id, specId: task.specId });
    });
  const queue =
    specs.queue &&
    ((task: ProjectTask) => {
      if (!identity) return;
      void session.act(
        identity,
        "Could not add the task to the Factory queue.",
        () =>
          specs.queue?.({ ...identity, taskId: task.id, revision: task.revision }) ??
          Promise.resolve(),
      );
    });
  const run =
    specs.run &&
    ((task: ProjectTask) => {
      if (!identity) return;
      void session.act(
        identity,
        "Could not open the plan's workflow.",
        () => specs.run?.(identity, task.specId) ?? Promise.resolve(),
      );
    });
  const actions = (task: ProjectTask) =>
    taskActions(
      task,
      busy,
      {
        close: () => setMenu(undefined),
        edit: openEditor,
        move: (entry, to) => identity && void session.move(identity, entry, to),
        reorder: (entry, index) => identity && void session.reorder(identity, entry, index),
        remove: (entry) => identity && void session.remove(identity, entry),
        ...(openSpec ? { spec: openSpec } : {}),
        ...(queue ? { queue } : {}),
        ...(run ? { run } : {}),
      },
      queuedTasks(tasks),
    );
  const newTask = {
    id: "project-task-new",
    label: "New task",
    disabled: busy || !identity || atLimit,
    reason: atLimit ? `A project can have at most ${PROJECT_TASK_LIMIT} tasks` : undefined,
    run: () => openEditor(),
  };
  const controls = (
    <div className="project-tasks-controls">
      <ProjectFilter
        projects={projects}
        value={pinned}
        className="project-tasks-project"
        onChoose={setFilter}
      />
      {projects.length === 1 && project && (
        <p className="project-tasks-path" title={project.path}>
          {projectLabel(project.path)}
        </p>
      )}
    </div>
  );
  const menuTask = menu && tasks.find((task) => task.id === menu.id);
  const panel = shown && (
    <ProjectTaskDetails
      task={shown}
      status={projectTaskStatusName(shown.status)}
      focusOnOpen={details?.focus ?? false}
      onEdit={openEditor}
      onOpenSpec={openSpec}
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
      ) : (
        <>
          {session.error && !editor && <ErrorNotice message={session.error} />}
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
              loading={spanning ? !read && all.state !== "failed" : !loaded && !session.error}
              pageActionBar={controls}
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
          initial={editor.task ? taskDraft(editor.task) : emptyTaskDraft()}
          knownTags={projectTags(tasks)}
          busy={busy}
          error={session.error}
          {...(spanning && !editor.task
            ? { project: { projects, value: project?.id ?? "", onChoose: work } }
            : {})}
          onClose={() => {
            if (!busy) setEditor(undefined);
          }}
          onSave={(draft) => {
            const before = new Set(tasks.map((task) => task.id));
            void session.save(identity, draft, editor.task).then((saved) => {
              if (!saved) return;
              setEditor(undefined);
              // A new task's spec opens, so its spec assistant can start writing it.
              const created = !editor.task && session.tasks.find((task) => !before.has(task.id));
              if (created) openSpec?.(created);
            });
          }}
        />
      )}
      <p className="sr-only" role="status" aria-live="polite">
        {session.announcement}
      </p>
    </main>
  );
}
