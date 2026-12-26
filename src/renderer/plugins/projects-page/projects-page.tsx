import { Tab, TabList, TabPanel, TabPanels, Tabs } from "@carbon/react";
import { type ReactNode, useState } from "react";
import type { Snapshot } from "../../../bridge/index.js";
import { loadedProjects, recentProjects } from "../../../bridge/index.js";
import { PageTitle, SelectProjectButton, useAskPage } from "../../kit.js";
import { pluginProjectIdentity, pluginProjects, projectLabel } from "../projects.js";
import { ProjectChats, type ProjectChatsApi } from "./project-chats.js";
import {
  type ProjectGithubApi,
  ProjectIssues,
  ProjectPullRequests,
  useProjectGithub,
} from "./project-github.js";
import { PROJECT_TAB_LABELS, type ProjectTab, projectTabs, readsGithub } from "./project-tabs.js";

/**
 * One project at a time, in tabs: the one its Main Tab Area tab shows, chosen in the Primary
 * Sidebar's Projects view, which holds the project list; the first known project until another is
 * chosen. Pull requests and Issues read its repository on GitHub while they are shown; Chats opens
 * its chats. Each project's page keeps its own tab.
 */
export function ProjectsPage({
  snapshot,
  project: chosen,
  active,
  github,
  chats,
  onOpenProject,
  onLoadProject,
}: {
  snapshot: Snapshot;
  /** The stored ID of the project to show (`useProjectPage`). */
  project?: string | undefined;
  active: boolean;
  /** GitHub; absent, the page has no Pull requests or Issues tab. */
  github?: ProjectGithubApi | undefined;
  chats: ProjectChatsApi;
  onOpenProject(): void;
  /** Opens a stored project, so its chats are listed. */
  onLoadProject(path: string): void;
}) {
  // Each project's page has a tab of its own, so each keeps the inner tab it was left on.
  const [tabs, setTabs] = useState<Readonly<Record<string, ProjectTab>>>({});
  const projects = pluginProjects(recentProjects(snapshot), loadedProjects(snapshot));
  const project = projects.find((entry) => entry.id === chosen) ?? projects[0];
  const tab = (project && tabs[project.id]) ?? "chats";
  const identity = pluginProjectIdentity(project, snapshot.databaseEpoch);
  const repository = useProjectGithub(github, identity, active && readsGithub(tab));
  const name = project ? projectLabel(project.path) : "";
  useAskPage(
    project && {
      label: `Project: ${name}`,
      page: { kind: "project", project: project.path },
    },
    active,
  );
  if (!project)
    return (
      <main className="projects-page" aria-label="Projects">
        <header className="table-controls">
          <PageTitle page="projects" className="table-title" />
        </header>
        <section className="welcome">
          <p>No projects yet</p>
          <SelectProjectButton onClick={onOpenProject} />
        </section>
      </main>
    );
  const shownTabs = projectTabs(!!github);
  // Only the shown tab renders, so GitHub and chats are read only while shown.
  const panels: Record<ProjectTab, () => ReactNode> = {
    pulls: () => (
      <ProjectPullRequests read={repository.read} name={name} onRetry={repository.retry} />
    ),
    issues: () => <ProjectIssues read={repository.read} name={name} onRetry={repository.retry} />,
    chats: () => (
      <ProjectChats
        chats={chats.list(project.id)}
        onOpen={chats.open}
        onLoad={() => onLoadProject(project.path)}
      />
    ),
  };
  return (
    <main className="projects-page" aria-label="Projects">
      <div className="table-controls">
        <PageTitle page="projects" className="table-title">
          <span data-tooltip={project.path}>{name}</span>
        </PageTitle>
      </div>
      <Tabs
        selectedIndex={shownTabs.indexOf(tab)}
        onChange={({ selectedIndex }) =>
          setTabs((current) => ({ ...current, [project.id]: shownTabs[selectedIndex] ?? "chats" }))
        }
      >
        <TabList aria-label="Project views">
          {shownTabs.map((id) => (
            <Tab key={id}>{PROJECT_TAB_LABELS[id]}</Tab>
          ))}
        </TabList>
        <TabPanels>
          {shownTabs.map((id) => (
            <TabPanel key={id} className="project-tab">
              {id === tab && panels[id]()}
            </TabPanel>
          ))}
        </TabPanels>
      </Tabs>
    </main>
  );
}
