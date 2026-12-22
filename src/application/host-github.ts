import { basename } from "node:path";
import type {
  FactoryStageLabel,
  GithubCommitChecks,
  GithubConnectionAction,
  GithubConnectionState,
  GithubFactoryMerge,
  GithubFactoryMergeResult,
  GithubFactoryPull,
  GithubFactoryPullState,
  GithubIssueRequest,
  GithubIssueText,
  GithubOverview,
  GithubOverviewRequest,
  GithubProjectOverview,
  GithubProjects,
  GithubProjectsRequest,
  GithubRepositories,
  GithubRepositoryDefaults,
  GithubWriteRequest,
  GithubWriteResult,
} from "../bridge/index.js";
import type { CoreDeps } from "../core/index.js";
import { userErrorMessage } from "../platform/index.js";
import type { GithubService } from "./github.js";
import type { Projects } from "./host-project-state.js";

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
  /** Only the Factory's push uses Git here, with the sign-in's token. */
  git?: Pick<CoreDeps["git"], "resolveCommit" | "pushFactoryBranch" | "fetchFactoryBase">;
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
   * project's local `origin` remote without any request to GitHub.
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
   * request names by opaque identity, never by a path. Without a request there is
   * no project to read, except the caller's own project scope.
   */
  async githubOverview(request: GithubOverviewRequest | null = null): Promise<GithubOverview> {
    // A read that names no project reads none: it reports only whether GitHub is connected.
    if (!request) return this.ports.githubService.overview(null);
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
   * One issue's title and body, for Make spec on the Projects page: a read of the open project the
   * request names by opaque identity, never by a path. A project that is not open is
   * refused, as is a result read while it closed.
   */
  async githubIssue(request: GithubIssueRequest): Promise<GithubIssueText> {
    const owner = this.ports.projects.byId(request.projectId);
    const directory = owner.state.workspace?.dir;
    if (owner.key === null || !directory || request.databaseEpoch !== owner.epoch)
      throw new Error("This project or database instance is no longer open");
    const issue = await this.ports.projects.run(owner, () =>
      this.ports.githubService.issue(directory, request.number),
    );
    this.ports.projects.assertCurrent(owner);
    return issue;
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
   * One change on the GitHub page to the repository of the open project the request names by
   * opaque identity. Unlike a read, the result is returned even if the project closes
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

  /** The open project at `directory`; a project that closed gets nothing sent. */
  private openProject(directory: string) {
    const owner = this.ports.projects
      .all()
      .find((entry) => entry.key && !entry.closed && entry.state.workspace?.dir === directory);
    if (!owner) throw new Error("This project is no longer open");
    return owner;
  }

  /**
   * Pushes the tip of a Factory branch of the open project at `directory` to the project's
   * repository on GitHub with the GitHub App sign-in, and returns the commit. A
   * failure's message is fixed; Git's own words, redacted and bounded, ride beside it as `detail`
   * for the person only, never for an agent or a log.
   */
  async pushFactoryBranch(
    directory: string,
    branch: string,
    target = branch,
    expected?: string,
    force = false,
  ): Promise<string> {
    const owner = this.openProject(directory);
    const git = this.ports.git;
    if (!git?.pushFactoryBranch) throw new Error("This build of Code60 cannot push.");
    const push = git.pushFactoryBranch;
    return this.ports.projects.run(owner, async () => {
      const commit = await git.resolveCommit(directory, `refs/heads/${branch}`);
      if (expected !== undefined && commit !== expected)
        throw new Error("The branch has a newer commit than the one asked for. Nothing was sent.");
      // Fixed messages: not signed in, no origin remote, or an origin that is not github.com.
      const to = await this.ports.githubService.factoryPushCredential(directory);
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
   * project's own objects, with the GitHub App sign-in, and returns that commit (KB-SUB-002).
   * No branch and no working tree changes. A failure carries Git's words as the push's does.
   */
  async fetchFactoryBase(directory: string, base: string): Promise<string> {
    const owner = this.openProject(directory);
    const fetch = this.ports.git?.fetchFactoryBase;
    if (!fetch) throw new Error("This build of Code60 cannot fetch.");
    return this.ports.projects.run(owner, async () => {
      const to = await this.ports.githubService.factoryPushCredential(directory);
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

  /** One use of GitHub for the open project at `directory`, by a workstream's delivery. */
  async forProject<T>(
    directory: string,
    operation: (service: GithubService) => Promise<T>,
  ): Promise<T> {
    const owner = this.openProject(directory);
    return this.ports.projects.run(owner, () => operation(this.ports.githubService));
  }

  /** The Factory's reads and its merge, for the open project at `directory`. */
  async factoryPull(directory: string, number: number): Promise<GithubFactoryPullState> {
    const owner = this.openProject(directory);
    return this.ports.projects.run(owner, () =>
      this.ports.githubService.factoryPull(directory, number),
    );
  }

  async factoryRepository(
    directory: string,
    signal?: AbortSignal,
  ): Promise<GithubRepositoryDefaults> {
    const owner = this.openProject(directory);
    return this.ports.projects.run(owner, () =>
      this.ports.githubService.factoryRepository(directory, signal),
    );
  }

  async factoryRerun(directory: string, rerun: { number: number; head: string }): Promise<number> {
    const owner = this.openProject(directory);
    return this.ports.projects.run(owner, () =>
      this.ports.githubService.factoryRerun(directory, rerun),
    );
  }

  async factoryCommitChecks(directory: string, commit: string): Promise<GithubCommitChecks> {
    const owner = this.openProject(directory);
    return this.ports.projects.run(owner, () =>
      this.ports.githubService.factoryCommitChecks(directory, commit),
    );
  }

  async factoryMerge(
    directory: string,
    merge: GithubFactoryMerge,
  ): Promise<GithubFactoryMergeResult> {
    const owner = this.openProject(directory);
    return this.ports.projects.run(owner, () =>
      this.ports.githubService.factoryMerge(directory, merge),
    );
  }

  /**
   * The Factory's comment on the pull request it opened, sent once. The Factory keeps
   * the number; nothing an agent wrote chooses it.
   */
  async commentFactoryPullRequest(
    directory: string,
    number: number,
    body: string,
  ): Promise<GithubWriteResult> {
    const owner = this.openProject(directory);
    return this.ports.projects.run(owner, () =>
      this.ports.githubService.write(directory, {
        action: "comment",
        target: "pull",
        number,
        body,
      }),
    );
  }

  /**
   * The Factory's stage label on the spec's issue or its pull request, for the open project at
   * `directory` (KB-SUB-002). The Factory keeps the number; nothing an agent wrote chooses it.
   */
  async factoryStageLabel(
    directory: string,
    number: number,
    label: FactoryStageLabel | null,
  ): Promise<void> {
    const owner = this.openProject(directory);
    return this.ports.projects.run(owner, () =>
      this.ports.githubService.factoryStageLabel(directory, number, label),
    );
  }

  /**
   * The pull request of a Factory build, for the open project at `directory`. The
   * Factory names the project by the path it keeps. The outcome is returned even if the project
   * closes meanwhile.
   */
  async openFactoryPullRequest(
    directory: string,
    pull: GithubFactoryPull,
  ): Promise<{ repository: string; number: number }> {
    const owner = this.openProject(directory);
    return this.ports.projects.run(owner, () =>
      this.ports.githubService.openFactoryPullRequest(directory, pull),
    );
  }
}

/**
 * An error with the fixed `message` that agents, workflows and logs may read, and the failure's
 * own words, redacted and bounded, as `detail` for the person (KB-SUB-002).
 */
function withDetail(message: string, cause: unknown): Error & { detail?: string } {
  const detail = userErrorMessage(cause);
  return Object.assign(new Error(message), detail === undefined ? {} : { detail });
}
