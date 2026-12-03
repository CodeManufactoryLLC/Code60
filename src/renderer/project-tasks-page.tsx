import { ContentSwitcher, SelectItem, SelectItemGroup, Switch } from "@carbon/react";
import { useEffect, useMemo, useReducer, useState } from "react";
import type { ApplicationClient, ProjectTask, Snapshot } from "../bridge/index.js";
import { PROJECT_TASK_LIMIT } from "../bridge/index.js";
import { AnchoredMenu } from "./anchored-menu.js";
import { Button as AppButton } from "./carbon/button.js";
import { Select as CarbonSelect } from "./carbon/fields.js";
import type { PageAction } from "./content-page-header.js";
import { ErrorNotice } from "./error-notice.js";
import { PageTitle } from "./page-title.js";
import { ProjectTaskBoard } from "./project-task-board.js";
import { ProjectTaskDialog } from "./project-task-dialog.js";
import { ProjectTaskList } from "./project-task-list.js";
import {
  emptyTaskDraft,
  projectLabel,
  readTaskView,
  selectedTaskProject,
  type TaskView,
  taskActions,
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

  const { tasks, busy, loaded } = session;
  const atLimit = tasks.length >= PROJECT_TASK_LIMIT;
  const openEditor = (task?: ProjectTask) => {
    session.error = "";
    setMenu(undefined);
    setEditor(task ? { task } : {});
  };
  const actions = (task: ProjectTask): PageAction[] =>
    taskActions(task, busy, {
      close: () => setMenu(undefined),
      edit: openEditor,
      move: (entry, status) => identity && void session.move(identity, entry, status),
      remove: (entry) => identity && void session.remove(identity, entry),
    });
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
            <ProjectTaskBoard
              tasks={tasks}
              active={active}
              busy={busy}
              actions={actions}
              onMove={(task, status) => identity && void session.move(identity, task, status)}
            />
          ) : (
            <p className="empty">Loading tasks…</p>
          )}
        </>
      ) : (
        <>
          {session.error && !editor && <ErrorNotice message={session.error} />}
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
            onSelect={setSelected}
            onAdd={() => openEditor()}
            addDisabled={newTask.disabled}
            onActions={(id, bounds) => {
              setSelected(id);
              setMenu({ id, bounds });
            }}
          />
        </>
      )}
      {menu && menuTask && (
        <AnchoredMenu
          x={menu.bounds.x}
          y={menu.bounds.y + menu.bounds.height}
          label={`More actions for ${menuTask.name}`}
          items={actions(menuTask)}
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
