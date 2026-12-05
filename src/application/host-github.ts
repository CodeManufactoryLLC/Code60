import { basename } from "node:path";
import type {
  GithubConnectionAction,
  GithubConnectionState,
  GithubOverview,
  GithubOverviewRequest,
  GithubRepositories,
  GithubWriteRequest,
  GithubWriteResult,
} from "../bridge/index.js";
import type { GithubService } from "./github.js";
import type { Projects } from "./host-project-state.js";

/** What the GitHub page reads from the application host that owns it. */
export interface HostGithubPorts {
  githubService: GithubService;
  projects: Projects;
}

/** The GitHub page's connection, repository switcher and overview reads. */
export class HostGithub {
  constructor(private readonly ports: HostGithubPorts) {}

  /** Connect, disconnect or read the status of the GitHub integration. The token is write-only. */
  github(action: GithubConnectionAction): Promise<GithubConnectionState> {
    return this.ports.githubService.connection(action);
  }

  /**
   * The open projects' github.com repositories for the GitHub page's switcher, read from each
   * project's local `origin` remote without any request to GitHub (SEC-4.5.8).
   */
  async githubRepositories(): Promise<GithubRepositories> {
    // Capture the owners before the first await; the reads run outside the action queue.
    const databaseEpoch = this.ports.projects.databaseEpoch;
    const owners = this.ports.projects
      .all()
      .flatMap((owner) =>
        owner.key && owner.state.workspace && !owner.closed
          ? [{ owner, directory: owner.state.workspace.dir }]
          : [],
      );
    const { repositories, otherProjects } = await this.ports.githubService.repositories(
      owners.map(({ owner, directory }) => ({
        projectId: owner.id,
        label: basename(directory),
        directory,
      })),
    );
    if (this.ports.projects.databaseEpoch !== databaseEpoch)
      throw new Error("This project or database instance is no longer open");
    // A project closed during the read is not offered: its identity could no longer be read.
    const open = new Set(
      owners.flatMap(({ owner }) => {
        try {
          this.ports.projects.assertCurrent(owner);
          return [owner.id];
        } catch {
          return [];
        }
      }),
    );
    return {
      databaseEpoch,
      repositories: repositories.flatMap((target) => {
        const projects = target.projects.filter((project) => open.has(project.projectId));
        return projects.length ? [{ ...target, projects }] : [];
      }),
      otherProjects,
    };
  }

  /**
   * Open pull requests and issues of one project's GitHub repository: the open project the
   * request names by opaque identity, never by a path (SEC-4.5.8). Without a request there is
   * no project to read, except where the registry serves a single project.
   */
  async githubOverview(request: GithubOverviewRequest | null = null): Promise<GithubOverview> {
    if (!request) {
      const implied =
        this.ports.projects.scope ??
        (this.ports.projects.requiresIdentity ? undefined : this.ports.projects.selected);
      return this.ports.githubService.overview(implied?.state.workspace?.dir ?? null);
    }
    const owner = this.ports.projects.byId(request.projectId);
    const directory = owner.state.workspace?.dir;
    // The application context (no project) shares the registry but is never a project.
    if (owner.key === null || !directory || request.databaseEpoch !== owner.epoch)
      throw new Error("This project or database instance is no longer open");
    const overview = await this.ports.projects.run(owner, () =>
      this.ports.githubService.overview(directory),
    );
    // Closed or replaced during the read: the result no longer belongs to an open project.
    this.ports.projects.assertCurrent(owner);
    return overview;
  }

  /**
   * One change on the GitHub page to the repository of the open project the request names by
   * opaque identity (SEC-4.5.8). Unlike a read, the result is returned even if the project closes
   * meanwhile: the change may already be on GitHub.
   */
  async githubWrite(request: GithubWriteRequest): Promise<GithubWriteResult> {
    const owner = this.ports.projects.byId(request.projectId);
    const directory = owner.state.workspace?.dir;
    if (owner.key === null || !directory || request.databaseEpoch !== owner.epoch)
      throw new Error("This project or database instance is no longer open");
    return this.ports.projects.run(owner, () =>
      this.ports.githubService.write(directory, request.write),
    );
  }
}
