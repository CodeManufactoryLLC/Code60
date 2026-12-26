import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { type CoreDeps, TaskLoop, type Workspace } from "../core/index.js";
import { diagnosticMessage, samePath } from "../platform/index.js";
import type { ChatSession } from "./conversation-coordinator.js";
import type { Projects } from "./host-project-state.js";
import type { ReviewStore } from "./reviews.js";
import type { ScopedPoller } from "./scoped-poller.js";

/** What the project folder's change journals read from the application host that owns them. */
export interface HostChatChangesPorts {
  deps: CoreDeps;
  projects: Projects;
  poller: Pick<ScopedPoller, "invalidate">;
  closing(): boolean;
  requireWorkspace(): Workspace;
  /** Path of the open project database, whose files are never captured or merged. */
  databasePath(): string | undefined;
  saveChat(session: ChatSession): Promise<void>;
  /** Serializes with every other lifecycle action. */
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
  /** Publishes a new snapshot. */
  changed(): void;
}

const named = (paths: readonly string[]) =>
  paths.length > 5
    ? `${paths.slice(0, 5).join(", ")} and ${paths.length - 5} more`
    : paths.join(", ");

/**
 * Every project chat merges its workers straight into the project folder, as a coding agent
 * working in that folder would. Merges from concurrent chats take turns on the folder's writer
 * lock and are three-way merges against what is on disk, so neither overwrites the other.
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

  /**
   * Earlier builds merged a chat's workers into a private working tree that only a separate Apply
   * step copied into the project. This merges what such a tree still holds into the project once,
   * and stops tracking the tree. A conflict writes nothing; a warning names the kept branch.
   * It never rejects: it runs detached from the chat load, once per legacy chat in turn.
   */
  async landLegacy(session: ChatSession): Promise<void> {
    const state = this.ports.projects.current.state;
    const path = session.integration?.path;
    try {
      await this.landLegacyTree(session, state);
    } catch (cause) {
      // Stopping the app ends the work quietly; the tree stays for the next launch.
      if (this.ports.closing()) return;
      state.warnings.push(
        `A chat's unapplied changes in ${path} could not be moved into the project: ${diagnosticMessage(cause)}`,
      );
    }
  }

  private async landLegacyTree(
    session: ChatSession,
    state: Projects["current"]["state"],
  ): Promise<void> {
    const legacy = session.integration;
    const store = state.reviews;
    const loop = store && this.taskLoop(store);
    const git = this.ports.deps.git.tasks;
    if (!legacy || !loop || !git || this.ports.closing()) return;
    const forget = async (warning?: string) => {
      if (warning) state.warnings.push(warning);
      session.integration = undefined;
      await this.ports.saveChat(session);
    };
    if (!(await stat(legacy.path).catch(() => null))?.isDirectory())
      return forget(
        `A chat's separate working tree ${legacy.path} is gone, so its unapplied changes could not be moved into the project.`,
      );
    let finish = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const abort = new AbortController();
    const workspace = await this.ports.exclusive(async () => {
      if (state.reviews !== store || state.taskOperation || state.gitOperation) return undefined;
      const workspace = this.ports.requireWorkspace();
      if (!workspace.repo || !(await samePath(workspace.dir, workspace.repo.topLevel)))
        return undefined;
      state.taskOperation = { reviewId: legacy.id, abort, done };
      this.ports.changed();
      return workspace;
    });
    // Busy or not at the repository root: the tree stays and the next launch tries again.
    if (!workspace) return finish();
    try {
      const interrupted = await loop.pendingOperation(legacy.id);
      if (interrupted) await loop.execute(legacy.id, interrupted.id, "recover", abort.signal);
      const conflicts = await TaskLoop.coordinate([legacy.path, loop.project], async () => {
        const commit = await git.snapshot(legacy.path, undefined, abort.signal);
        const proposal = await loop.prepare(
          legacy.id,
          randomUUID(),
          [{ runId: legacy.id, base: legacy.base, commit }],
          abort.signal,
        );
        if (proposal.conflicts.length) return proposal.conflicts.map(({ path }) => path);
        if (proposal.changes.length)
          await loop.execute(legacy.id, proposal.id, "apply", abort.signal);
        return [];
      });
      if (conflicts.length)
        return await forget(
          `A chat's changes from before chats wrote to the project directly conflict with newer project edits, so none were written: ${named(conflicts)}. They are kept on branch ${legacy.branch}.`,
        );
      // The tree is left in place: Code60 removes worktrees only on a user command.
      await forget();
    } catch (cause) {
      state.warnings.push(
        `A chat's unapplied changes in ${legacy.path} could not be moved into the project: ${diagnosticMessage(cause)}`,
      );
    } finally {
      state.taskOperation = undefined;
      finish();
      this.ports.poller.invalidate(["files", "history", "worktrees"]);
      this.ports.changed();
    }
  }
}
