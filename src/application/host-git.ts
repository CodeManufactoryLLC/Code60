import type { DesktopRun } from "../bridge/index.js";
import {
  type GitProject,
  type GitReadiness,
  type GitSetupCommit,
  type GitSetupFileRequest,
  type GitSetupIdentity,
  type ProjectRequestIdentity,
  parseGitProject,
  parseGitSetupCommit,
  parseGitSetupFile,
  parseGitSetupIdentity,
} from "../bridge/index.js";
import {
  ACTIVE_STATUSES,
  type CoreDeps,
  commandDeps,
  listRuns,
  openWorkspace,
  type Workspace,
} from "../core/index.js";
import { samePath } from "../platform/index.js";
import type { CodebaseIndexService } from "./codebase-service.js";
import { GitSetup } from "./git-setup.js";
import type { Projects } from "./host-project-state.js";
import { replaceHistory } from "./host-runs.js";
import type { ProjectDatabase } from "./projects.js";
import type { ScopedPoller } from "./scoped-poller.js";

/** What guided Git setup reads from the application host that owns it. */
export interface HostGitPorts {
  deps: CoreDeps;
  env: Readonly<Record<string, string | undefined>>;
  projects: Projects;
  poller: Pick<ScopedPoller, "invalidate">;
  codebase: Pick<CodebaseIndexService, "trackRepository">;
  closing(): boolean;
  /** True while the current project has a live batch. */
  active(): boolean;
  database(): ProjectDatabase | undefined;
  requireWorkspace(): Workspace;
  /** Runs an operation in the open project instance a request addresses. */
  projectRequest<T>(
    request: ProjectRequestIdentity & { project: string },
    operation: () => Promise<T>,
  ): Promise<T>;
  /** Serializes with every other lifecycle action. */
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
  /** Publishes a new snapshot. */
  changed(): void;
}

/** Git readiness checks and guided Git setup for the addressed open project. */
export class HostGit {
  constructor(private readonly ports: HostGitPorts) {}

  async probeGit(directory: string): Promise<GitReadiness> {
    if (this.ports.deps.git.setup) return this.ports.deps.git.setup.readiness(directory);
    const repo = await this.ports.deps.git.repoInfo(directory).catch(() => null);
    if (!repo) return { status: "not_repository", message: "This folder is not a Git repository." };
    try {
      await this.ports.deps.git.resolveCommit(repo.topLevel, "HEAD");
      return { status: "ready", root: repo.topLevel, message: "Ready for isolated workers" };
    } catch {
      return {
        status: "no_commits",
        root: repo.topLevel,
        message: "This repository needs an initial commit.",
      };
    }
  }

  private gitProject(project: string): Workspace {
    this.ports.projects.assertCurrent(this.ports.projects.current);
    const workspace = this.ports.requireWorkspace();
    if (this.ports.closing() || workspace.dir !== project)
      throw new Error("This Git setup project is no longer open");
    return workspace;
  }

  async checkGit(value: GitProject): Promise<GitReadiness> {
    const request = parseGitProject(value);
    return this.ports.projectRequest(request, () => this.checkProjectGit(request.project));
  }

  async checkProjectGit(project: string): Promise<GitReadiness> {
    const workspace = this.gitProject(project);
    const result = await this.probeGit(project);
    this.ports.projects.assertCurrent(this.ports.projects.current);
    if (workspace !== this.ports.projects.current.state.workspace)
      throw new Error("Project changed");
    this.ports.projects.current.state.gitState = result;
    this.ports.changed();
    return result;
  }

  async requireGitRun(id?: string): Promise<void> {
    if (this.ports.projects.current.state.taskOperation)
      throw new Error("Wait for the task operation to finish");
    if (
      this.ports.projects.current.state.gitOperation ||
      this.ports.projects.current.state.gitSetup?.busy
    )
      throw new Error("Finish Git setup before starting workers");
    const workspace = this.ports.requireWorkspace();
    if (id && (await workspace.store.read(id)).base === null)
      throw new Error(
        "No baseline was captured for this run. Start a new isolated worker after setting up Git.",
      );
    const state = await this.checkProjectGit(workspace.dir);
    if (state.status !== "ready")
      throw new Error(`Set up Git to enable workers and change review. ${state.message}`);
    if (!workspace.repo) {
      this.ports.projects.current.state.workspace = await openWorkspace(
        this.ports.deps,
        workspace.dir,
        this.ports.env,
        true,
      );
      replaceHistory(
        this.ports.projects.current.state,
        await listRuns(commandDeps(this.ports.deps, this.ports.projects.current.state.workspace)),
      );
    }
  }

  private async setupAllowed(project: string): Promise<GitSetup> {
    const workspace = this.gitProject(project);
    if (this.ports.projects.current.state.taskOperation)
      throw new Error("Wait for the task operation to finish");
    if (
      this.ports.projects.current.state.gitOperation ||
      this.ports.projects.current.state.gitSetup?.busy
    )
      throw new Error("Git setup is already in progress");
    if (this.ports.active())
      throw new Error("Stop project workers before setting up Git. Chat can stay open.");
    for (const session of this.ports.projects.current.state.conversations.sessions) {
      const run = session.chat?.runs()[0];
      if (run && ACTIVE_STATUSES.has(run.status) && (await samePath(run.worktree, project)))
        throw new Error("This folder is in use by Chat. Open your project folder to set up Git.");
    }
    const history = await listRuns(commandDeps(this.ports.deps, workspace));
    if (history.some((run) => run.agentAlive || ACTIVE_STATUSES.has(run.record.status)))
      throw new Error("Stop project workers and leftover agents before setting up Git.");
    if (!this.ports.deps.git.setup) throw new Error("Guided Git setup is unavailable");
    if (!this.ports.projects.current.state.gitSetup) {
      const database = this.ports.database()?.path;
      this.ports.projects.current.state.gitSetup = new GitSetup(
        this.ports.deps.git.setup,
        database ? [database, `${database}-wal`, `${database}-shm`, `${database}-journal`] : [],
      );
    }
    return this.ports.projects.current.state.gitSetup;
  }

  async gitWork<T>(project: string, work: (setup: GitSetup) => Promise<T>): Promise<T> {
    const epoch = this.ports.projects.current.state.gitSetupEpoch;
    const admitted = await this.ports.exclusive(async () => {
      if (epoch !== this.ports.projects.current.state.gitSetupEpoch)
        throw new Error("Git setup cancelled");
      const setup = await this.setupAllowed(project);
      if (epoch !== this.ports.projects.current.state.gitSetupEpoch)
        throw new Error("Git setup cancelled");
      this.ports.projects.current.state.gitOperation = true;
      return { setup, workspace: this.ports.projects.current.state.workspace };
    });
    try {
      if (
        this.ports.closing() ||
        epoch !== this.ports.projects.current.state.gitSetupEpoch ||
        this.ports.projects.current.state.workspace !== admitted.workspace
      )
        throw new Error("Git setup context changed");
      return await work(admitted.setup);
    } finally {
      let state: GitReadiness | undefined;
      let workspace: Workspace | undefined;
      let history: DesktopRun[] | undefined;
      try {
        // Rechecking Git/storage can be slow too. Only publication belongs in the control queue.
        if (
          !this.ports.closing() &&
          this.ports.projects.current.state.workspace === admitted.workspace
        ) {
          state = await this.probeGit(project);
          if (state.status === "ready" || state.status === "no_commits") {
            workspace = await openWorkspace(this.ports.deps, project, this.ports.env, true);
            history = await listRuns(commandDeps(this.ports.deps, workspace));
          }
        }
      } finally {
        await this.ports.exclusive(async () => {
          if (
            !this.ports.closing() &&
            this.ports.projects.current.state.workspace === admitted.workspace &&
            state
          ) {
            this.ports.projects.current.state.gitState = state;
            if (workspace && history) {
              this.ports.projects.current.state.workspace = workspace;
              replaceHistory(this.ports.projects.current.state, history);
              this.ports.poller.invalidate(["history", "worktrees", "files"]);
            }
            if (state.status === "ready") this.ports.codebase.trackRepository(project);
          }
          this.ports.projects.current.state.gitOperation = false;
          this.ports.changed();
        });
      }
    }
  }

  beginGitSetup(value: GitProject) {
    const request = parseGitProject(value);
    return this.ports.projectRequest(request, () =>
      this.gitWork(request.project, (setup) => setup.begin(request.project)),
    );
  }

  previewGitSetupFile(value: GitSetupFileRequest): ReturnType<GitSetup["previewFile"]> {
    const request = parseGitSetupFile(value);
    return this.ports.projectRequest(request, async () => {
      this.gitProject(request.project);
      if (!this.ports.projects.current.state.gitSetup) throw new Error("Open Git setup first");
      return this.ports.projects.current.state.gitSetup.previewFile(request);
    });
  }

  initializeGit(value: GitSetupIdentity) {
    const request = parseGitSetupIdentity(value);
    return this.ports.projectRequest(request, () =>
      this.gitWork(request.project, (setup) => setup.initialize(request)),
    );
  }

  commitGitSetup(value: GitSetupCommit) {
    const request = parseGitSetupCommit(value);
    return this.ports.projectRequest(request, () =>
      this.gitWork(request.project, (setup) => setup.commit(request)),
    );
  }

  cancelGitSetup(value?: GitProject): Promise<void> {
    const request = value ? parseGitProject(value) : undefined;
    if (request) return this.ports.projectRequest(request, () => this.cancelGitSetup());
    // Outside a scope nothing names a project: every open project's setup is cancelled.
    const scope = this.ports.projects.scope;
    const owners = scope ? [scope] : this.ports.projects.all();
    return Promise.all(
      owners.map((owner) => {
        owner.state.gitSetupEpoch++;
        return owner.state.gitSetup?.cancel();
      }),
    ).then(() => undefined);
  }
}
