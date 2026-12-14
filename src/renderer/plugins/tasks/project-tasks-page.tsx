import { Tab, TabList, TabPanel, TabPanels, Tabs } from "@carbon/react";
import { type ReactNode, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { ProjectTask, Snapshot } from "../../../bridge/index.js";
import {
  loadedProjects,
  PROJECT_TASK_LIMIT,
  projectTaskStatusName,
  recentProjects,
} from "../../../bridge/index.js";
import type { Rectangle, RowDensity, TableLines, TextStyles } from "../../kit.js";
import { AnchoredMenu, Button as AppButton, ErrorNotice, PageTitle } from "../../kit.js";
import { ProjectPicker, pluginProjectIdentity, pluginProjects, projectLabel } from "../projects.js";
import { ProjectChats, type ProjectChatsApi } from "./project-chats.js";
import {
<<<<<<< HEAD
  type IssueSpecs,
=======
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
  type ProjectGithubApi,
  ProjectIssues,
  ProjectPullRequests,
  useProjectGithub,
} from "./project-github.js";
import { type ProjectFactoryProps, ProjectSettings } from "./project-settings.js";
import {
  PROJECT_TAB_LABELS,
  type ProjectTab,
  projectTabs,
  readsGithub,
  shownProjectTab,
} from "./project-tabs.js";
import { ProjectTaskDetails } from "./project-task-details.js";
import { ProjectTaskList } from "./project-task-list.js";
import { detailsTask, queuedTasks, specOfIssue, taskDetails } from "./project-tasks-model.js";
import { type ProjectTasksApi, ProjectTasksSession } from "./project-tasks-session.js";
import { type TaskSpecs, useSpecActions } from "./spec-actions.js";

/**
 * Projects home: one project at a time, the first known project until another is chosen, in
 * tabs. Specs lists its specs, each changed, queued or run from the list; Pull requests and
 * Issues read its repository on GitHub while they are shown; Chats opens its chats; Settings
 * holds its Factory, or New Factory while it has none. The tab stays as the project changes.
 */
export function ProjectTasksPage({
  api,
  snapshot,
  active,
  specs = {},
  factory,
  github,
  chats,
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
  /** The project's Factory; absent, the page has no Settings tab. */
  factory?: ProjectFactoryProps;
  /** GitHub; absent, the page has no Pull requests or Issues tab. */
  github?: ProjectGithubApi | undefined;
  /** The window's chats; absent, the page has no Chats tab. */
  chats?: ProjectChatsApi | undefined;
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
  const [chosenTab, setTab] = useState<ProjectTab>("specs");
  const [menu, setMenu] = useState<{ id: string; bounds: Rectangle }>();
  const [selected, setSelected] = useState<string>();
  const [details, changeDetails] = useReducer(taskDetails, undefined);
  const opener = useRef<Element | null>(null);
  const projects = pluginProjects(recentProjects(snapshot), loadedProjects(snapshot));
  const project = projects.find((entry) => entry.id === chosen) ?? projects[0];
  const databaseEpoch = snapshot.databaseEpoch;
  const identity = pluginProjectIdentity(project, databaseEpoch);
  const revision = snapshot.pluginRevisions?.tasks;
  const work = useSpecActions({ session, specs });
  const tabs = projectTabs({ github: !!github, chats: !!chats, settings: !!factory });
  const tab = shownProjectTab(tabs, chosenTab);
  const repository = useProjectGithub(github, identity, active && readsGithub(tab));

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

  // A project or database switch closes the details panel.
  const shownKey = identity ? `${identity.projectId}:${identity.databaseEpoch}` : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: shownKey is the close signal.
  useEffect(() => changeDetails({ type: "project" }), [shownKey]);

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
  if (!project || !identity)
    return (
      <main className="project-tasks-page" aria-label="Projects">
        <header className="table-controls">
          <PageTitle page="projects" className="table-title" />
        </header>
        <section className="welcome">
          <p>Open a project to track its tasks. Recent projects appear here too.</p>
          <AppButton variant="primary" onClick={onOpenProject}>
            Open Project
          </AppButton>
        </section>
      </main>
    );
  const name = projectLabel(project.path);
<<<<<<< HEAD
  const open = loadedProjects(snapshot).some((entry) => entry.knownId === project.id);
  // GitHub is read only for an open project (SEC-4.5.8); otherwise the spec takes the title alone.
  const readIssue = open ? github?.issue : undefined;
  const issueSpecs: IssueSpecs = {
    of: (number) => specOfIssue(tasks, number),
    loaded,
    busy: busy || atLimit,
    make: (issue) =>
      work.makeSpec(
        identity,
        issue,
        readIssue &&
          (() => readIssue({ ...identity, number: issue.number }).then((found) => found.body)),
      ),
    ...(openSpec ? { open: openSpec } : {}),
  };
=======
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
  const specsTab = (
    <>
      {session.error && !work.editing && <ErrorNotice message={session.error} />}
      <div className={`project-tasks-body${shown ? " project-tasks-body-details" : ""}`}>
        <ProjectTaskList
          tableId="projects"
          heading={false}
          workspace={project.path}
          loading={!loaded && !session.error}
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
          onAdd={() => work.openEditor(identity)}
          addDisabled={busy || atLimit}
          onActions={(id, bounds) => {
            setSelected(id);
            setMenu({ id, bounds });
          }}
        />
        {panel}
      </div>
    </>
  );
  // Only the shown tab renders, so GitHub, chats and the Factory are read only while shown.
  const panels: Record<ProjectTab, () => ReactNode> = {
    specs: () => specsTab,
    pulls: () => (
      <ProjectPullRequests read={repository.read} name={name} onRetry={repository.retry} />
    ),
<<<<<<< HEAD
    issues: () => (
      <>
        {session.error && <ErrorNotice message={session.error} />}
        <ProjectIssues
          read={repository.read}
          name={name}
          onRetry={repository.retry}
          specs={issueSpecs}
        />
      </>
    ),
=======
    issues: () => <ProjectIssues read={repository.read} name={name} onRetry={repository.retry} />,
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
    chats: () => chats && <ProjectChats chats={chats.list(project.id)} onOpen={chats.open} />,
    settings: () =>
      factory &&
      active && (
        <ProjectSettings
          key={`${project.id}:${identity.databaseEpoch}`}
          factory={factory}
          identity={identity}
          project={project}
<<<<<<< HEAD
          open={open}
=======
          open={loadedProjects(snapshot).some((entry) => entry.knownId === project.id)}
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
          revision={`${snapshot.pluginRevisions?.factory ?? 0}:${revision ?? 0}`}
          onOpenSpec={specs.open && ((specId) => specs.open?.({ project: project.id, specId }))}
        />
      ),
  };
  return (
    <main
      className={`project-tasks-page${tab === "specs" ? "" : " project-tasks-page--scroll"}`}
      aria-label="Projects"
    >
      <div className="table-controls">
        <PageTitle page="projects" className="table-title" actionBarItems={controls}>
          Projects
        </PageTitle>
      </div>
      <Tabs
        selectedIndex={tabs.indexOf(tab)}
        onChange={({ selectedIndex }) => setTab(tabs[selectedIndex] ?? "specs")}
      >
        <TabList aria-label="Project views">
          {tabs.map((id) => (
            <Tab key={id}>{PROJECT_TAB_LABELS[id]}</Tab>
          ))}
        </TabList>
        <TabPanels>
          {tabs.map((id) => (
            <TabPanel key={id} className={`project-tab project-tab--${id}`}>
              {id === tab && panels[id]()}
            </TabPanel>
          ))}
        </TabPanels>
      </Tabs>
      {menu && menuTask && (
        <AnchoredMenu
          x={menu.bounds.x}
          y={menu.bounds.y + menu.bounds.height}
          label={`More actions for ${menuTask.name}`}
          groups={work.actions(identity, menuTask, queuedTasks(tasks), () => setMenu(undefined))}
          onClose={() => setMenu(undefined)}
        />
      )}
      {work.dialog}
      <p className="sr-only" role="status" aria-live="polite">
        {session.announcement}
      </p>
    </main>
  );
}
