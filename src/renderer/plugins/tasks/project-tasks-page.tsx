import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { ProjectTask, Snapshot } from "../../../bridge/index.js";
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
import type { FactoryApi } from "../factory/factory-api.js";
import {
  ProjectFactory,
  ProjectFactoryWizard,
  projectFactoryView,
} from "../factory/project-factory.js";
import { ProjectPicker, pluginProjectIdentity, pluginProjects, projectLabel } from "../projects.js";
import { ProjectTaskDetails } from "./project-task-details.js";
import { ProjectTaskList } from "./project-task-list.js";
import { detailsTask, queuedTasks, taskDetails } from "./project-tasks-model.js";
import { type ProjectTasksApi, ProjectTasksSession } from "./project-tasks-session.js";
import { type TaskSpecs, useSpecActions } from "./spec-actions.js";

/** The project whose Factory the page shows or is about to: its Factory page or New Factory. */
interface FactoryShown {
  projectId: string;
  view: "checking" | "detail" | "new";
}

/**
 * Projects home: one project's specs as a list, the first known project until another is chosen.
 * Every task has one spec; it can be changed, queued or run from the list. The project's Factory
 * button opens its Factory, or New Factory when it has none.
 */
export function ProjectTasksPage({
  api,
  snapshot,
  active,
  specs = {},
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
  specs?: TaskSpecs;
  /** The project's Factory; absent, the page has no Factory button. */
  factory?: { api: FactoryApi; onOpenWorkflow?: ((workflowId: string) => void) | undefined };
  onOpenProject(): void;
  lines: TableLines;
  density: RowDensity;
  fit: boolean;
  textStyles: TextStyles;
}) {
  const [, render] = useReducer((count: number) => count + 1, 0);
  const session = useMemo(() => new ProjectTasksSession(api, render), [api]);
  useEffect(() => () => session.dispose(), [session]);
  // The chosen project's stored ID; the first known project until one is chosen.
  const [chosen, setChosen] = useState<string>();
  const [menu, setMenu] = useState<{ id: string; bounds: Rectangle }>();
  const [selected, setSelected] = useState<string>();
  const [details, changeDetails] = useReducer(taskDetails, undefined);
  const [factoryShown, setFactoryShown] = useState<FactoryShown>();
  const [factoryError, setFactoryError] = useState<string>();
  const opener = useRef<Element | null>(null);
  // Counts each Factory check and each close, so a check that ends after either does nothing.
  const factoryCheck = useRef(0);
  const projects = pluginProjects(recentProjects(snapshot), loadedProjects(snapshot));
  const project = projects.find((entry) => entry.id === chosen) ?? projects[0];
  const databaseEpoch = snapshot.databaseEpoch;
  const identity = pluginProjectIdentity(project, databaseEpoch);
  const revision = snapshot.pluginRevisions?.tasks;
  const work = useSpecActions({ session, specs });

  // Reload when the page becomes visible, the project changes or any task write lands.
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision is the reload signal.
  useEffect(() => {
    if (!identity) {
      session.show(undefined);
      return;
    }
    session.show(identity);
    if (active) void session.load(identity);
  }, [session, active, identity?.projectId, identity?.databaseEpoch, revision]);

  // A project or database switch closes the details panel and the Factory.
  const shownKey = identity ? `${identity.projectId}:${identity.databaseEpoch}` : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: shownKey is the close signal.
  useEffect(() => {
    changeDetails({ type: "project" });
    factoryCheck.current += 1;
    setFactoryShown(undefined);
    setFactoryError(undefined);
  }, [shownKey]);
  // Leaving the page closes the Factory, so the page opens on the list again.
  useEffect(() => {
    if (active) return;
    factoryCheck.current += 1;
    setFactoryShown(undefined);
  }, [active]);

  const { tasks, busy, loaded } = session;
  const taskOf = (id: string) => tasks.find((entry) => entry.id === id);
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
  const openSpec =
    work.openSpec && ((task: ProjectTask) => identity && work.openSpec?.(identity, task));
  /** Opens the project's Factory, or New Factory when it has none. */
  const openFactory = () => {
    if (!factory || !identity) return;
    const { projectId } = identity;
    factoryCheck.current += 1;
    const check = factoryCheck.current;
    setFactoryError(undefined);
    setFactoryShown({ projectId, view: "checking" });
    projectFactoryView(factory.api, identity).then(
      (view) => check === factoryCheck.current && setFactoryShown({ projectId, view }),
      (cause: unknown) => {
        if (check !== factoryCheck.current) return;
        setFactoryShown(undefined);
        setFactoryError(`Could not read the Factory. ${errorMessage(cause, "Try again.")}`);
      },
    );
  };
  const factoryView =
    project && factoryShown?.projectId === project.id ? factoryShown.view : undefined;
  if (factory && project && identity && factoryView === "detail")
    return (
      <ProjectFactory
        key={project.id}
        api={factory.api}
        identity={identity}
        project={project}
        open={loadedProjects(snapshot).some((entry) => entry.knownId === project.id)}
        revision={`${snapshot.pluginRevisions?.factory ?? 0}:${revision ?? 0}`}
        onOpenSpec={specs.open && ((specId) => specs.open?.({ project: project.id, specId }))}
        onOpenWorkflow={factory.onOpenWorkflow}
      />
    );
  const controls = (
    <div className="project-tasks-controls">
      <ProjectPicker
        projects={projects}
        project={project}
        className="project-tasks-project"
        onChoose={setChosen}
      />
      {projects.length === 1 && project && (
        <p className="project-tasks-path" title={project.path}>
          {projectLabel(project.path)}
        </p>
      )}
      {factory && (
        <AppButton variant="quiet" disabled={factoryView === "checking"} onClick={openFactory}>
          Factory
        </AppButton>
      )}
    </div>
  );
  const menuTask = menu && taskOf(menu.id);
  const panel = shown && (
    <ProjectTaskDetails
      task={shown}
      status={projectTaskStatusName(shown.status)}
      focusOnOpen={details?.focus ?? false}
      onEdit={(task) => identity && work.openEditor(identity, task)}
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
          {factoryError && <ErrorNotice message={factoryError} />}
          {session.error && !work.editing && <ErrorNotice message={session.error} />}
          <div className={`project-tasks-body${shown ? " project-tasks-body-details" : ""}`}>
            <ProjectTaskList
              tableId="projects"
              workspace={project.path}
              loading={!loaded && !session.error}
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
              onAdd={() => identity && work.openEditor(identity)}
              addDisabled={busy || !identity || atLimit}
              onActions={(id, bounds) => {
                setSelected(id);
                setMenu({ id, bounds });
              }}
            />
            {panel}
          </div>
        </>
      )}
      {menu && menuTask && identity && (
        <AnchoredMenu
          x={menu.bounds.x}
          y={menu.bounds.y + menu.bounds.height}
          label={`More actions for ${menuTask.name}`}
          groups={work.actions(identity, menuTask, queuedTasks(tasks), () => setMenu(undefined))}
          onClose={() => setMenu(undefined)}
        />
      )}
      {work.dialog}
      {factory && project && identity && factoryView === "new" && (
        <ProjectFactoryWizard
          api={factory.api}
          identity={identity}
          project={project}
          onCreated={() => setFactoryShown({ projectId: project.id, view: "detail" })}
          onClose={() => setFactoryShown(undefined)}
        />
      )}
      <p className="sr-only" role="status" aria-live="polite">
        {session.announcement}
      </p>
    </main>
  );
}
