import { basename } from "node:path";
import type {
  GithubConnectionAction,
  GithubConnectionState,
  GithubOverview,
  GithubOverviewRequest,
  GithubProjectOverview,
  GithubProjects,
  GithubProjectsRequest,
  GithubRepositories,
  GithubWriteRequest,
  GithubWriteResult,
} from "../bridge/index.js";
import type { CoreDeps } from "../core/index.js";
import { userErrorMessage } from "../platform/index.js";
import type { GithubService } from "./github.js";
import type { Projects } from "./host-project-state.js";
import {
  type ProjectFolder,
  projectFolder,
  projectFolders,
  sameProjectFolder,
} from "./project-folders.js";

const STALE_DATABASE =
  "Could not read these projects from GitHub. The database changed: reopen this view and try again.";

/** A project the database stopped knowing during a read: nothing read for it is kept. */
const forgotten = (project: GithubProjectOverview): GithubProjectOverview => ({
  projectId: project.projectId,
  state: "no-project",
  problem: null,
  repository: null,
  pullRequests: [],
  mergedPullRequests: [],
  issues: [],
  checkedAt: project.checkedAt,
});

/** What the GitHub page reads from the application host that owns it. */
export interface HostGithubPorts {
  githubService: GithubService;
  projects: Projects;
  /** Every project the connected database knows: its stored ID and canonical folder. */
  knownProjects(): readonly { id: string; path: string }[];
  /** Only a push or fetch of a Code60 branch uses Git here, with the sign-in's token. */
  git?: Pick<CoreDeps["git"], "resolveCommit" | "pushBranch" | "fetchBase">;
}

/** The GitHub page's connection, repository switcher and overview reads. */
export class HostGithub {
  constructor(private readonly ports: HostGithubPorts) {}

  /** Connect, disconnect or read the status of the GitHub integration. The token is write-only. */
  github(action: GithubConnectionAction): Promise<GithubConnectionState> {
    return this.ports.githubService.connection(action);
  }

  /**
   * Every known project's github.com repository for the GitHub page's switcher, loaded or not,
   * read from each project's local `origin` remote without any request to GitHub. Nothing is
   * loaded: a stored project is named by its stored ID and read from its stored folder.
   */
  async githubRepositories(): Promise<GithubRepositories> {
    // Capture the folders before the first await; the reads run outside the action queue.
    const databaseEpoch = this.ports.projects.databaseEpoch;
    const folders = await projectFolders(this.ports.projects, this.ports.knownProjects());
    const { repositories, otherProjects, noRemote } = await this.ports.githubService.repositories(
      folders.map(({ projectId, root }) => ({ projectId, label: basename(root), directory: root })),
    );
    if (this.ports.projects.databaseEpoch !== databaseEpoch)
      throw new Error("This project or database instance is no longer open");
    // A project closed or forgotten during the read is not offered: it could no longer be read.
    const kept = await Promise.all(
      folders.map((folder) =>
        sameProjectFolder(this.ports.projects, this.ports.knownProjects(), folder),
      ),
    );
    const still = new Set(folders.filter((_, index) => kept[index]).map((f) => f.projectId));
    return {
      databaseEpoch,
      repositories: repositories.flatMap((target) => {
        const projects = target.projects.filter((project) => still.has(project.projectId));
        return projects.length ? [{ ...target, projects }] : [];
      }),
      otherProjects,
      noRemote: noRemote.filter((projectId) => still.has(projectId)),
    };
  }

  /**
   * Open pull requests and issues of one project's GitHub repository: the known project the
   * request names by its stored ID (loaded or not) or a loaded project's runtime ID, never by a
   * path. Without a request there is no project to read.
   */
  async githubOverview(request: GithubOverviewRequest | null = null): Promise<GithubOverview> {
    // A read that names no project reads none: it reports only whether GitHub is connected.
    if (!request) return this.ports.githubService.overview(null);
    const folder = await projectFolder(this.ports.projects, this.ports.knownProjects(), request);
    const overview = await this.inScope(folder, () =>
      this.ports.githubService.overview(folder.root),
    );
    // Closed, forgotten or replaced during the read: the result no longer belongs to the project.
    if (!(await sameProjectFolder(this.ports.projects, this.ports.knownProjects(), folder)))
      throw new Error("This project or database instance is no longer open");
    return overview;
  }

  /**
   * Open pull requests, recently merged pull requests and open issues of several known projects,
   * each named by its stored ID, whether or not it is open. The folder comes from the
   * database, never the request. An ID the database does not know is answered `no-project` and
   * nothing is read for it; one project's failure is its own state and does not fail the others.
   */
  async githubProjects(request: GithubProjectsRequest): Promise<GithubProjects> {
    const databaseEpoch = this.ports.projects.databaseEpoch;
    if (request.databaseEpoch !== databaseEpoch) throw new Error(STALE_DATABASE);
    const folders = () => new Map(this.ports.knownProjects().map(({ id, path }) => [id, path]));
    const known = folders();
    const projects = await this.ports.githubService.projectOverviews(
      request.projectIds.map((projectId) => ({
        projectId,
        directory: known.get(projectId) ?? null,
      })),
    );
    // A replaced database discards the read; a project forgotten meanwhile keeps nothing read.
    if (this.ports.projects.databaseEpoch !== databaseEpoch) throw new Error(STALE_DATABASE);
    const still = folders();
    return {
      databaseEpoch,
      projects: projects.map((project) =>
        still.get(project.projectId) === known.get(project.projectId)
          ? project
          : forgotten(project),
      ),
    };
  }

  /**
   * One change on the GitHub page to the repository of the known project the request names by
   * opaque identity, loaded or not. Unlike a read, the result is returned even if the project closes
   * meanwhile: the change may already be on GitHub.
   */
  async githubWrite(request: GithubWriteRequest): Promise<GithubWriteResult> {
    const folder = await projectFolder(this.ports.projects, this.ports.knownProjects(), request);
    return this.inScope(folder, () => this.ports.githubService.write(folder.root, request.write));
  }

  /** Runs in a loaded project's scope; a project that is not loaded needs none to be read. */
  private inScope<T>(folder: ProjectFolder, operation: () => Promise<T>): Promise<T> {
    return folder.owner ? this.ports.projects.run(folder.owner, operation) : operation();
  }

  /** The open project at `directory`; a project that closed gets nothing sent. */
  private openProject(directory: string) {
    const owner = this.ports.projects
      .all()
      .find((entry) => entry.key && !entry.closed && entry.state.workspace?.dir === directory);
    if (!owner) throw new Error("This project is no longer open");
    return owner;
  }

  /**
   * Pushes the tip of a branch of the open project at `directory` to the project's
   * repository on GitHub with the GitHub App sign-in, and returns the commit. A
   * failure's message is fixed; Git's own words, redacted and bounded, ride beside it as `detail`
   * for the person only, never for an agent or a log.
   */
  async pushBranch(
    directory: string,
    branch: string,
    target = branch,
    expected?: string,
    force = false,
  ): Promise<string> {
    const owner = this.openProject(directory);
    const git = this.ports.git;
    if (!git?.pushBranch) throw new Error("This build of Code60 cannot push.");
    const push = git.pushBranch;
    return this.ports.projects.run(owner, async () => {
      const commit = await git.resolveCommit(directory, `refs/heads/${branch}`);
      if (expected !== undefined && commit !== expected)
        throw new Error("The branch has a newer commit than the one asked for. Nothing was sent.");
      // Fixed messages: not signed in, no origin remote, or an origin that is not github.com.
      const to = await this.ports.githubService.pushCredential(directory);
      try {
        if (force) await push(directory, branch, commit, target, to, undefined, true);
        else await push(directory, branch, commit, target, to);
      } catch (error) {
        throw withDetail(
          `Git could not push the branch to ${to.repository.owner}/${to.repository.name} on GitHub. Check that the Code60 GitHub App is installed on the repository. GitHub also refuses an app's push that changes .github/workflows.`,
          error,
        );
      }
      return commit;
    });
  }

  /**
   * Reads the tip of the branch `base` of the open project's repository on GitHub into the
   * project's own objects, with the GitHub App sign-in, and returns that commit (KB-SUB-004).
   * No branch and no working tree changes. A failure carries Git's words as the push's does.
   */
  async fetchBase(directory: string, base: string): Promise<string> {
    const owner = this.openProject(directory);
    const fetch = this.ports.git?.fetchBase;
    if (!fetch) throw new Error("This build of Code60 cannot fetch.");
    return this.ports.projects.run(owner, async () => {
      const to = await this.ports.githubService.pushCredential(directory);
      try {
        return await fetch(directory, base, to);
      } catch (error) {
        throw withDetail(
          `Git could not read the branch ${base.slice(0, 100)} of ${to.repository.owner}/${to.repository.name} on GitHub. Check that the Code60 GitHub App is installed on the repository.`,
          error,
        );
      }
    });
  }

  /** One use of GitHub for the open project at `directory`, by a campaign's delivery. */
  async forProject<T>(
    directory: string,
    operation: (service: GithubService) => Promise<T>,
  ): Promise<T> {
    const owner = this.openProject(directory);
    return this.ports.projects.run(owner, () => operation(this.ports.githubService));
  }
}

/**
 * An error with the fixed `message` that agents and logs may read, and the failure's
 * own words, redacted and bounded, as `detail` for the person (KB-SUB-004).
 */
function withDetail(message: string, cause: unknown): Error & { detail?: string } {
  const detail = userErrorMessage(cause);
  return Object.assign(new Error(message), detail === undefined ? {} : { detail });
}
