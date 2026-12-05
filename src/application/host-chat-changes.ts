import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import type {
  ChatChangesAction,
  ChatChangesView,
  OrchestrationChatAction,
  PromptTemplates,
} from "../bridge/index.js";
import {
  type ProjectRequestIdentity,
  parseChatChangesAction,
  renderPrompt,
} from "../bridge/index.js";
import {
  type Config,
  type CoreDeps,
  createIntegrationWorktree,
  TaskLoop,
  type Workspace,
} from "../core/index.js";
import { samePath } from "../platform/index.js";
import type { ChatSession } from "./conversation-coordinator.js";
import type { Projects } from "./host-project-state.js";
import type { ReviewStore } from "./reviews.js";
import type { ScopedPoller } from "./scoped-poller.js";

/** What conversation working trees read from the application host that owns them. */
export interface HostChatChangesPorts {
  deps: CoreDeps;
  env: NodeJS.ProcessEnv;
  projects: Projects;
  poller: Pick<ScopedPoller, "invalidate">;
  closing(): boolean;
  requireWorkspace(): Workspace;
  enabledConfig(): Promise<Config | undefined>;
  /** Path of the open project database, whose files never belong in a working tree. */
  databasePath(): string | undefined;
  reviewStore(project: string): ReviewStore;
  saveChat(session: ChatSession): Promise<void>;
  sendToChat(action: OrchestrationChatAction): Promise<unknown>;
  /** Runs an operation in the open project instance a request addresses. */
  projectRequest<T>(
    request: ProjectRequestIdentity & { project: string },
    operation: () => Promise<T>,
  ): Promise<T>;
  /** Serializes with every other lifecycle action. */
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
  activePrompts(): PromptTemplates;
  /** Publishes a new snapshot. */
  changed(): void;
}

/**
 * Each project chat merges its workers into a working tree of its own, so concurrent orchestrators
 * never write to one checkout. The project folder changes only through `chatChanges`.
 */
export class HostChatChanges {
  constructor(private readonly ports: HostChatChangesPorts) {}

  /** Journals for the project folder itself, created once per open project. */
  taskLoop(store: ReviewStore): TaskLoop | undefined {
    const git = this.ports.deps.git.tasks;
    const state = this.ports.projects.current.state;
    if (!git || !state.workspace?.repo) return undefined;
    const database = this.ports.databasePath();
    state.tasks ??= new TaskLoop(
      store.project,
      store.root,
      git,
      undefined,
      database ? [database, `${database}-wal`, `${database}-shm`, `${database}-journal`] : [],
    );
    return state.tasks;
  }

  /** Journals for the conversation's own working tree, kept apart from the project's. */
  integrationLoop(session: ChatSession, store: ReviewStore): TaskLoop | undefined {
    const git = this.ports.deps.git.tasks;
    const integration = session.integration;
    if (!git || !integration) return undefined;
    return new TaskLoop(integration.path, join(store.root, integration.id), git);
  }

  /** The conversation's working tree, created from the project's saved files on first use. */
  async chatIntegration(
    session: ChatSession,
    store: ReviewStore,
    workspace: Workspace,
  ): Promise<TaskLoop | undefined> {
    if (
      !this.ports.deps.git.tasks ||
      !workspace.repo ||
      !(await samePath(workspace.dir, workspace.repo.topLevel))
    )
      return undefined;
    const existing = session.integration;
    if (existing && !(await stat(existing.path).catch(() => null))?.isDirectory()) {
      // The checkout was removed outside Code60. Its unapplied files went with it.
      session.integration = undefined;
      this.ports.projects.current.state.warnings.push(
        `This conversation's working tree ${existing.path} is gone. Code60 created a new one from the project's saved files.`,
      );
    }
    if (!session.integration) {
      const database = this.ports.databasePath();
      const id = randomUUID();
      const created = await createIntegrationWorktree(
        this.ports.deps,
        {
          cwd: workspace.dir,
          env: this.ports.env,
          id,
          exclude: database
            ? [database, `${database}-wal`, `${database}-shm`, `${database}-journal`]
            : [],
        },
        await this.ports.enabledConfig(),
      );
      // Journals pin the canonical path, so a symlinked worktree root must not differ from it.
      session.integration = { id, ...created, path: await realpath(created.path) };
      session.integrationRevision++;
      await this.ports.saveChat(session);
      this.ports.poller.invalidate(["worktrees"]);
    }
    return this.integrationLoop(session, store);
  }

  /** The checkout a review's journals belong to: its conversation's working tree, else the project. */
  reviewLoop(store: ReviewStore, reviewId: string): TaskLoop | undefined {
    const git = this.ports.deps.git.tasks;
    const integration = store.get(reviewId).integration;
    return git && integration
      ? new TaskLoop(integration.path, join(store.root, integration.id), git)
      : this.taskLoop(store);
  }

  chatChanges(value: ChatChangesAction): Promise<ChatChangesView> {
    const request = parseChatChangesAction(value);
    return this.ports.projectRequest(request, () => this.projectChatChanges(request));
  }

  /**
   * The only path from a conversation's working tree to the project folder, and only on a human
   * request. The whole tree is applied as one journaled, undoable operation; a conflict writes
   * nothing. Applications of different conversations queue behind the project's task operation.
   */
  private async projectChatChanges(request: ChatChangesAction): Promise<ChatChangesView> {
    const store = this.ports.reviewStore(request.project);
    const state = this.ports.projects.current.state;
    const session = state.conversations.sessions.find(
      (session) => session.run?.id === request.chatId,
    );
    if (!session) throw new Error("Unknown conversation in this project");
    const integration = session.integration;
    const loop = this.taskLoop(store);
    const git = this.ports.deps.git.tasks;
    if (!integration || !loop || !git)
      return {
        available: false,
        pending: [],
        pendingCount: 0,
        undoable: false,
        conflicts: [],
        recovery: false,
      };
    const interrupted = async () =>
      (await loop.pendingOperation(integration.id)) ??
      (await loop
        .latest(integration.id)
        .then((latest) =>
          latest && ["applying", "undoing", "recovery"].includes(latest.status) ? latest : null,
        ));
    const view = async (applied?: number): Promise<ChatChangesView> => {
      const taskState = await loop.state(integration.id);
      const from =
        taskState.appliedSources.find((source) => source.runId === integration.id)?.commit ??
        integration.base;
      const pending = (await this.ports.deps.git.changedFiles(integration.path, from)).map(
        (file) => file.path,
      );
      const latest = await loop.latest(integration.id);
      return {
        available: true,
        worktree: integration.path,
        branch: integration.branch,
        pending: pending.slice(0, 200),
        pendingCount: pending.length,
        ...(applied === undefined ? {} : { applied }),
        undoable: !!(await loop.lastApplied(integration.id)),
        conflicts: latest?.status === "prepared" ? latest.conflicts.slice(0, 200) : [],
        recovery: !!(await interrupted()),
      };
    };
    if (request.type === "status") return view();
    let finish = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const abort = new AbortController();
    await this.ports.exclusive(async () => {
      if (store !== this.ports.reviewStore(request.project))
        throw new Error("Task project changed");
      if (state.taskOperation || state.gitOperation || state.gitSetup?.busy)
        throw new Error("Wait for the current task operation");
      const workspace = this.ports.requireWorkspace();
      if (!workspace.repo || !(await samePath(workspace.dir, workspace.repo.topLevel)))
        throw new Error("Open the repository root to apply conversation changes");
      if (this.ports.closing()) throw new Error("The app is stopping");
      state.taskOperation = { reviewId: integration.id, abort, done };
      this.ports.changed();
    });
    try {
      const pendingOperation = await interrupted();
      if (request.type === "recover") {
        if (!pendingOperation) throw new Error("No interrupted operation to recover");
        await loop.execute(integration.id, pendingOperation.id, "recover", abort.signal);
        return await view();
      }
      if (pendingOperation) throw new Error("Recover the interrupted operation first");
      if (request.type === "undo") {
        const last = await loop.lastApplied(integration.id);
        if (!last) throw new Error("Nothing from this conversation is applied to the project");
        await TaskLoop.coordinate([loop.project], () =>
          loop.execute(integration.id, last.id, "undo", abort.signal),
        );
        return await view();
      }
      if (request.type === "resolve") {
        const latest = await loop.latest(integration.id);
        if (latest?.status !== "prepared" || !latest.conflicts.length)
          throw new Error("Apply again to refresh the conflicts before asking for a revision");
        const feedback = renderPrompt(
          "review.conflict-revision.project",
          this.ports.activePrompts()["review.conflict-revision.project"],
          {
            conflicts: latest.conflicts
              .map(({ path, reason }) => `${JSON.stringify(path)}: ${reason}`)
              .join("\n"),
            project: JSON.stringify(request.project),
          },
        );
        if (feedback.length > 8_000)
          throw new Error("Too many conflicts for one request. Resolve them in smaller groups.");
        // Send first: a rejected send must not leave a revision that a later Apply would trust.
        await this.ports.sendToChat({ type: "send", id: request.chatId, text: feedback });
        await loop.requestRevision(integration.id, latest.id);
        return await view();
      }
      // Wait out any merge into the conversation's tree, then hold both checkouts for the write.
      const applied = await TaskLoop.coordinate([integration.path, loop.project], async () => {
        const commit = await git.snapshot(integration.path, undefined, abort.signal);
        const proposal = await loop.prepare(
          integration.id,
          randomUUID(),
          [{ runId: integration.id, base: integration.base, commit }],
          abort.signal,
        );
        if (proposal.conflicts.length || !proposal.changes.length) return 0;
        await loop.execute(integration.id, proposal.id, "apply", abort.signal);
        return proposal.changes.length;
      });
      return await view(applied);
    } finally {
      state.taskOperation = undefined;
      finish();
      session.integrationRevision++;
      this.ports.poller.invalidate(["files", "history", "worktrees"]);
      this.ports.changed();
    }
  }
}
