import { ContentSwitcher, SelectItem, SelectItemGroup, Switch } from "@carbon/react";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { ApplicationClient, ProjectTask, Snapshot } from "../bridge/index.js";
import { PROJECT_TASK_LIMIT } from "../bridge/index.js";
import { AnchoredMenu } from "./anchored-menu.js";
import { Button as AppButton } from "./carbon/button.js";
import { Select as CarbonSelect } from "./carbon/fields.js";
import { ErrorNotice } from "./error-notice.js";
import { PageTitle } from "./page-title.js";
import { ProjectTaskBoard } from "./project-task-board.js";
import { ProjectTaskDetails } from "./project-task-details.js";
import { ProjectTaskDialog } from "./project-task-dialog.js";
import { ProjectTaskList } from "./project-task-list.js";
import {
  detailsTask,
  emptyTaskDraft,
  projectLabel,
  readTaskView,
  selectedTaskProject,
  type TaskView,
  taskActions,
  taskDetails,
  taskDraft,
  taskIdentity,
  taskProjects,
  writeTaskView,
} from "./project-tasks-model.js";
import { ProjectTasksSession } from "./project-tasks-session.js";
import type { RowDensity, TableLines } from "./table-preferences.js";
import type { Rectangle } from "./table-types.js";
import type { TextStyles } from "./typography.js";

const storage = () => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

/** Projects home: the selected open project's tasks as a kanban board or a list. */
export function ProjectTasksPage({
  api,
  snapshot,
  active,
  onOpenProject,
  lines,
  density,
  fit,
  textStyles,
}: {
  api: ApplicationClient;
  snapshot: Snapshot;
  active: boolean;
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
  const [chosen, setChosen] = useState<string>();
  const [editor, setEditor] = useState<{ task?: ProjectTask } | undefined>();
  const [menu, setMenu] = useState<{ id: string; bounds: Rectangle }>();
  const [selected, setSelected] = useState<string>();
  const [details, changeDetails] = useReducer(taskDetails, undefined);
  const opener = useRef<Element | null>(null);
  const projects = taskProjects(snapshot.openProjects ?? [], snapshot.projects ?? []);
  const project = selectedTaskProject(projects, chosen);
  const openChoices = projects.filter((entry) => entry.projectId);
  const recentChoices = projects.filter((entry) => !entry.projectId);
  const identity = taskIdentity(project, snapshot.databaseEpoch);
  const revision = snapshot.projectTasksRevision;

  // Reload when the page becomes visible, the project changes or any task write lands.
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision is the reload signal.
  useEffect(() => {
    if (!identity) {
      session.show(undefined);
      return;
    }
    session.show(identity);
    if (active) void session.load(identity);
  }, [
    session,
    active,
    identity?.projectId,
    identity?.projectPath,
    identity?.databaseEpoch,
    revision,
  ]);

  // A project or database switch closes the details panel.
  const shownKey = identity
    ? `${identity.projectId ?? identity.projectPath}:${identity.databaseEpoch}`
    : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: shownKey is the close signal.
  useEffect(() => changeDetails({ type: "project" }), [shownKey]);

  const { tasks, busy, loaded } = session;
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
      },
      column,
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
      {projects.length > 1 && project && (
        <CarbonSelect
          labelText="Project"
          inline
          size="sm"
          className="project-tasks-project"
          value={project.key}
          onChange={(event) => setChosen(event.target.value)}
        >
          {openChoices.length > 0 && (
            <SelectItemGroup label="Open">
              {openChoices.map((entry) => (
                <SelectItem key={entry.key} value={entry.key} text={projectLabel(entry.path)} />
              ))}
            </SelectItemGroup>
          )}
          {recentChoices.length > 0 && (
            <SelectItemGroup label="Recent">
              {recentChoices.map((entry) => (
                <SelectItem key={entry.key} value={entry.key} text={projectLabel(entry.path)} />
              ))}
            </SelectItemGroup>
          )}
        </CarbonSelect>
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
          {session.error && !editor && <ErrorNotice message={session.error} />}
          {loaded || session.error ? (
            <div className={`project-tasks-body${shown ? " project-tasks-body-details" : ""}`}>
              <ProjectTaskBoard
                tasks={tasks}
                active={active}
                busy={busy}
                actions={actions}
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
          {session.error && !editor && <ErrorNotice message={session.error} />}
          <div className={`project-tasks-body${shown ? " project-tasks-body-details" : ""}`}>
            <ProjectTaskList
              tableId="projects"
              workspace={project.path}
              pageActionBar={controls}
              tasks={tasks}
              lines={lines}
              density={density}
              fit={fit}
              textStyles={textStyles}
              selected={selected}
              onSelect={(id) => {
                setSelected(id);
                const task = tasks.find((entry) => entry.id === id);
                if (task) openDetails(task);
              }}
              onActivate={(id) => {
                setSelected(id);
                const task = tasks.find((entry) => entry.id === id);
                if (task) openDetails(task, true);
              }}
              onAdd={() => openEditor()}
              addDisabled={newTask.disabled}
              onActions={(id, bounds) => {
                setSelected(id);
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
          busy={busy}
          error={session.error}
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
      <p className="sr-only" role="status" aria-live="polite">
        {session.announcement}
      </p>
    </main>
  );
}
