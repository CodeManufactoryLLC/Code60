import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { loadedProjects, recentProjects, type Snapshot } from "../bridge/index.js";
import { pageTabKey } from "./chat-tabs.js";
import { Icon } from "./icons.js";
import { type PluginProject, pluginProjects, projectLabel } from "./plugins/index.js";
import { type ProjectRequest, useSelectProject } from "./project-selector.js";
import { SelectProjectButton } from "./select-project-button.js";

/** What the Projects view shows, and what choosing a project does. */
export interface SidebarProjects {
  /** Every known project, in the order the Projects page used to list them. */
  list: readonly PluginProject[];
  /** The stored ID of the project whose page is on show, while one is. */
  shown: string | undefined;
  /** Opens a project's page as a tab in the Main Tab Area. */
  open(id: string): void;
}

/** The project a Projects page tab shows: the chosen one while it is listed, else the first. */
export function shownProjectId(
  projects: readonly Pick<PluginProject, "id">[],
  chosen: string | null,
): string | undefined {
  return (projects.find((project) => project.id === chosen) ?? projects[0])?.id;
}

/** Each project's page tab, named for its project's folder. */
export function projectTabLabels(projects: readonly PluginProject[]): Map<string, string> {
  return new Map(
    projects.map((project) => [
      pageTabKey("projects", null, project.id),
      projectLabel(project.path),
    ]),
  );
}

const noProjects: readonly PluginProject[] = [];

/**
 * The project the Projects page shows, which its tab is keyed by: the one last chosen (in the
 * Projects view, or a project tab) in this database, else the first. Also every project, their
 * tabs' names, and every Projects tab there can be (joined), so a forgotten project's tab goes.
 */
export function useProjectPage(snapshot: Snapshot | undefined, database: string | null) {
  // A project chosen in another database is not chosen in this one.
  const [chosen, setChosen] = useState<{ database: string | null; id: string } | null>(null);
  const choose = useCallback((id: string) => setChosen({ database, id }), [database]);
  const known = snapshot?.knownProjects;
  // Both lists are read from the known projects alone, so a snapshot that keeps them keeps these.
  const projects = useMemo(
    () =>
      known
        ? pluginProjects(
            recentProjects({ knownProjects: known }),
            loadedProjects({ knownProjects: known }),
          )
        : noProjects,
    [known],
  );
  const labels = useMemo(() => projectTabLabels(projects), [projects]);
  const tabs = projects.length ? [...labels.keys()].join("\n") : pageTabKey("projects");
  const id = chosen?.database === database ? chosen.id : null;
  return { projects, shown: shownProjectId(projects, id), choose, labels, tabs };
}

/**
 * Opens a project's page once the snapshot lists the project. A project just added or chosen in
 * the Project Selector may not be listed yet, and opening it then would show the first project's
 * page until it is; so that choice waits, and opens the moment the project is listed. A later
 * choice, another database, or another page on show (`page`, the page it was chosen from) drops
 * it, so a choice the user has moved on from never pulls them back to Projects.
 */
export class ListedProjectOpener {
  private pending: { id: string; database: string | null; page: string | null } | null = null;

  constructor(private readonly open: (id: string) => void) {}

  request(
    id: string,
    projects: readonly Pick<PluginProject, "id">[],
    database: string | null,
    page: string | null,
  ) {
    this.pending = null;
    if (projects.some((project) => project.id === id)) this.open(id);
    else this.pending = { id, database, page };
  }

  listed(
    projects: readonly Pick<PluginProject, "id">[],
    database: string | null,
    page: string | null,
  ) {
    const pending = this.pending;
    if (!pending) return;
    if (pending.database !== database || pending.page !== page) this.pending = null;
    else if (projects.some((project) => project.id === pending.id)) {
      this.pending = null;
      this.open(pending.id);
    }
  }
}

/**
 * `ListedProjectOpener` over the listed projects and the page on show (`page`, null with no
 * tab); returns the call that opens a project.
 */
export function useListedProjectOpen(
  projects: readonly Pick<PluginProject, "id">[],
  database: string | null,
  open: (id: string) => void,
  page: string | null,
): (id: string) => void {
  const latest = useRef({ projects, database, open, page });
  latest.current = { projects, database, open, page };
  const [opener] = useState(() => new ListedProjectOpener((id) => latest.current.open(id)));
  useEffect(() => opener.listed(projects, database, page), [opener, projects, database, page]);
  return useCallback(
    (id: string) => {
      const { projects, database, page } = latest.current;
      opener.request(id, projects, database, page);
    },
    [opener],
  );
}

/**
 * The project list of the Projects view. Each row is a page entry (`data-page-tab-choice`), so a
 * plain click shows its page in the preview tab, a double-click keeps it, and a Ctrl, Command or
 * middle click opens it in a new kept tab.
 */
export function ProjectsList({
  projects,
  onSelectProject,
}: {
  projects: SidebarProjects;
  onSelectProject(request: ProjectRequest): void;
}) {
  const { list, shown, open } = projects;
  return (
    <aside className="projects-view" aria-label="Projects list">
      <header className="projects-view-header">
        <h2 className="projects-view-title">Projects</h2>
        <SelectProjectButton onClick={() => onSelectProject({ selected: shown, onChoose: open })} />
      </header>
      {list.length === 0 ? (
        <p className="projects-view-empty">No projects yet</p>
      ) : (
        <ul className="projects-view-list">
          {list.map((project) => (
            <li key={project.id}>
              <button
                type="button"
                className="projects-view-item"
                data-page-tab-choice=""
                aria-current={project.id === shown ? "page" : undefined}
                title={project.path}
                onClick={() => open(project.id)}
              >
                <Icon name="folder" aria-hidden="true" />
                <span className="projects-view-name">{projectLabel(project.path)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}

/**
 * The Primary Sidebar's Projects view: every project, one level only. Choosing one opens its page
 * as a tab; the page's own tabs (Pull requests, Issues, Chats) stay inside that tab. Select
 * Project adds or picks one in the app's Project Selector and opens its page.
 */
export function ProjectsView({ projects }: { projects: SidebarProjects }) {
  return <ProjectsList projects={projects} onSelectProject={useSelectProject()} />;
}
