import { Tab, TabList, TabPanel, TabPanels, Tabs } from "@carbon/react";
import { type ReactNode, useState } from "react";
import type { Snapshot } from "../../../bridge/index.js";
import { loadedProjects, recentProjects } from "../../../bridge/index.js";
import { Button, PageTitle, useAskPage } from "../../kit.js";
import { ProjectPicker, pluginProjectIdentity, pluginProjects, projectLabel } from "../projects.js";
import { ProjectChats, type ProjectChatsApi } from "./project-chats.js";
import {
  type ProjectGithubApi,
  ProjectIssues,
  ProjectPullRequests,
  useProjectGithub,
} from "./project-github.js";
import { PROJECT_TAB_LABELS, type ProjectTab, projectTabs, readsGithub } from "./project-tabs.js";

/**
 * One project at a time, the first known project until another is chosen, in tabs. Pull requests
 * and Issues read its repository on GitHub while they are shown; Chats opens its chats. The tab
 * stays as the project changes.
 */
export function ProjectsPage({
  snapshot,
  active,
  github,
  chats,
  onOpenProject,
}: {
  snapshot: Snapshot;
  active: boolean;
  /** GitHub; absent, the page has no Pull requests or Issues tab. */
  github?: ProjectGithubApi | undefined;
  chats: ProjectChatsApi;
  onOpenProject(): void;
}) {
  // The chosen project's stored ID.
  const [chosen, setChosen] = useState<string>();
  const [tab, setTab] = useState<ProjectTab>("chats");
  const projects = pluginProjects(recentProjects(snapshot), loadedProjects(snapshot));
  const project = projects.find((entry) => entry.id === chosen) ?? projects[0];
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
          <Button variant="primary" onClick={onOpenProject}>
            Open Project
          </Button>
        </section>
      </main>
    );
  const tabs = projectTabs(!!github);
  // Only the shown tab renders, so GitHub and chats are read only while shown.
  const panels: Record<ProjectTab, () => ReactNode> = {
    pulls: () => (
      <ProjectPullRequests read={repository.read} name={name} onRetry={repository.retry} />
    ),
    issues: () => <ProjectIssues read={repository.read} name={name} onRetry={repository.retry} />,
    chats: () => <ProjectChats chats={chats.list(project.id)} onOpen={chats.open} />,
  };
  return (
    <main className="projects-page" aria-label="Projects">
      <div className="table-controls">
        <PageTitle
          page="projects"
          className="table-title"
          actionBarItems={
            <div className="projects-controls">
              <ProjectPicker projects={projects} project={project} onChoose={setChosen} />
              {projects.length === 1 && (
                <p className="projects-path" title={project.path}>
                  {name}
                </p>
              )}
            </div>
          }
        >
          Projects
        </PageTitle>
      </div>
      <Tabs
        selectedIndex={tabs.indexOf(tab)}
        onChange={({ selectedIndex }) => setTab(tabs[selectedIndex] ?? "chats")}
      >
        <TabList aria-label="Project views">
          {tabs.map((id) => (
            <Tab key={id}>{PROJECT_TAB_LABELS[id]}</Tab>
          ))}
        </TabList>
        <TabPanels>
          {tabs.map((id) => (
            <TabPanel key={id} className="project-tab">
              {id === tab && panels[id]()}
            </TabPanel>
          ))}
        </TabPanels>
      </Tabs>
    </main>
  );
}
