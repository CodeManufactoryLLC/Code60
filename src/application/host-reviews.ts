import { randomUUID } from "node:crypto";
import type { PromptTemplates, TaskAction, TaskView } from "../bridge/index.js";
import {
  type ProjectRequestIdentity,
  parseReviewAction,
  parseReviewFileRead,
  parseReviewRead,
  parseTaskAction,
  type Review,
  type ReviewAction,
  type ReviewContent,
  type ReviewFileRead,
  type ReviewRead,
  renderPrompt,
} from "../bridge/index.js";
import type { PromptSender } from "../core/index.js";
import {
  ACTIVE_STATUSES,
  type CoreDeps,
  commandDeps,
  listRuns,
  prepareDiff,
  type RunView,
  type TaskLoop,
  type TaskProposal,
  type TaskSource,
  type Workspace,
} from "../core/index.js";
import { diagnosticMessage, samePath } from "../platform/index.js";
import { IntegrationConflict } from "./chat-checkpoints.js";
import type { ChatSession } from "./conversation-coordinator.js";
import type { DiffReads as DiffReadsType } from "./diff-reads.js";
import { prepareUnlessAborted } from "./diff-reads.js";
import type { Projects } from "./host-project-state.js";
import type { ReviewStore } from "./reviews.js";
import type { ScopedPoller } from "./scoped-poller.js";

/** What project reviews and tasks read from the application host that owns them. */
/**
 * Whether one of the chat's reviews still needs a worker's registration: its latest capture has
 * no result for the worker yet, or feedback is queued for it.
 */
export function reviewNeedsWorker(
  reviews: ReviewStore | undefined,
  session: ChatSession,
  runId: string,
): boolean {
  const chatId = session.chat?.runs()[0]?.id;
  return (
    reviews
      ?.list()
      .some(
        (review) =>
          review.chatId === chatId &&
          review.workers.some((worker) => worker.runId === runId) &&
          (review.submissions.some(
            (batch) => batch.state === "pending" || batch.state === "delivering",
          ) ||
            !review.revisions.at(-1)?.outcomes?.some((outcome) => outcome.runId === runId)),
      ) ?? false
  );
}

export interface HostReviewsPorts {
  deps: CoreDeps;
  projects: Projects;
  diffReads: DiffReadsType;
  poller: Pick<ScopedPoller, "invalidate">;
  /** True when the application-owned Relay runtime is present. */
  closing(): boolean;
  requireWorkspace(): Workspace;
  liveView(id: string): RunView | undefined;
  taskLoop(store: ReviewStore): TaskLoop | undefined;
  /** Runs an operation in the open project instance a request addresses. */
  projectRequest<T>(
    request: ProjectRequestIdentity & { project: string },
    operation: () => Promise<T>,
  ): Promise<T>;
  /** Serializes with every other lifecycle action. */
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
  /** Serializes and rechecks that the chat is still current. */
  chatExclusive<T>(session: ChatSession, operation: () => Promise<T>): Promise<T>;
  sendTask(
    session: ChatSession,
    text: string,
    origin?: "automatic" | PromptSender,
    taskId?: string | null,
  ): Promise<{ dispatched: Promise<boolean> }>;
  activePrompts(): PromptTemplates;
  /** Publishes a new snapshot. */
  changed(): void;
}

/** Task acceptance, structured review capture and review feedback delivery for project chats. */
export class HostReviews {
  constructor(private readonly ports: HostReviewsPorts) {}

  reviewStore(project: string): ReviewStore {
    this.ports.projects.assertCurrent(this.ports.projects.current);
    if (
      this.ports.closing() ||
      !this.ports.projects.current.state.reviews ||
      this.ports.projects.current.state.workspace?.dir !== project
    )
      throw new Error("This review project is no longer open");
    return this.ports.projects.current.state.reviews;
  }

  async taskAction(value: TaskAction): Promise<TaskView> {
    const request = parseTaskAction(value);
    return this.ports.projectRequest(request, () => this.projectTaskAction(request));
  }

  private async projectTaskAction(request: TaskAction): Promise<TaskView> {
    const store = this.reviewStore(request.project);
    const loop = this.ports.taskLoop(store);
    const git = this.ports.deps.git.tasks;
    if (!loop || !git) {
      if (request.type === "status")
        return { available: false, canPrepare: false, source: "Selected Git revision" };
      throw new Error("Task application is unavailable");
    }
    let review = store.get(request.reviewId);
    const view = async (proposal?: TaskProposal | null): Promise<TaskView> => {
      const state = await loop.state(review.id);
      const pending = await loop.pendingOperation(review.id);
      const operation = pending ?? proposal ?? (await loop.latest(review.id));
      const undo = await loop.lastApplied(review.id);
      const current = store.get(request.reviewId);
      const sources = current.revisions.at(-1)?.sources;
      return {
        available: true,
        canPrepare:
          !current.error &&
          !!sources?.length &&
          current.workers.every((worker) =>
            sources.some((source) => source.runId === worker.runId),
          ),
        source: state.baseline ? "Current saved files" : "Selected Git revision",
        ...(undo ? { undoId: undo.id } : {}),
        ...(operation
          ? {
              operation: {
                id: operation.id,
                revisionId: operation.revisionId,
                status: pending ? "recovery" : operation.status,
                changes: operation.changes.map(({ id, path }) => ({ id, path })),
                conflicts: operation.conflicts,
                ...(operation.error ? { error: operation.error } : {}),
              },
            }
          : {}),
      };
    };
    if (request.type === "cancel") {
      const active = this.ports.projects.current.state.taskOperation;
      if (active?.reviewId === review.id) {
        active.abort.abort(new Error("Task operation cancelled"));
        await active.done;
      }
      return view();
    }
    if (request.type === "status") return view();
    if (request.type === "file") {
      const proposal = await loop.proposal(review.id, request.operationId);
      const file = proposal.changes.find((file) => file.id === request.fileId);
      if (!file) throw new Error("Unknown proposal file");
      const before = Buffer.from(file.before?.data ?? "", "base64");
      const after = Buffer.from(file.after?.data ?? "", "base64");
      const limited = [before, after].some(
        (data) =>
          data.length > 1_048_576 ||
          data.includes(0) ||
          !Buffer.from(data.toString("utf8")).equals(data),
      );
      return {
        ...(await view(proposal)),
        file: {
          path: file.path,
          original: limited ? "" : before.toString("utf8"),
          modified: limited ? "" : after.toString("utf8"),
          ...(limited
            ? { limitation: "Binary or large file; complete contents will be applied" }
            : {}),
        },
      };
    }
    let finish = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const abort = new AbortController();
    await this.ports.exclusive(async () => {
      if (store !== this.reviewStore(request.project)) throw new Error("Task project changed");
      if (
        this.ports.projects.current.state.taskOperation ||
        this.ports.projects.current.state.gitOperation ||
        this.ports.projects.current.state.gitSetup?.busy
      )
        throw new Error("Wait for the current task operation");
      const workspace = this.ports.requireWorkspace();
      if (!workspace.repo || !(await samePath(workspace.dir, workspace.repo.topLevel)))
        throw new Error("Open the repository root to apply task changes");
      review = store.get(request.reviewId);
      const history = await listRuns(commandDeps(this.ports.deps, this.ports.requireWorkspace()));
      for (const worker of review.workers) {
        const run = history.find((run) => run.record.id === worker.runId);
        const status = this.ports.liveView(worker.runId)?.status ?? run?.record.status;
        if (!run && !status && ["undo", "recover"].includes(request.type)) continue;
        if (
          !run ||
          !status ||
          ["queued", "running", "waiting"].includes(status) ||
          this.ports.liveView(worker.runId)?.stopping ||
          (run.agentAlive && status !== "idle")
        )
          throw new Error("Wait for task workers to finish their turns and stop leftover agents");
      }
      if (this.ports.closing()) throw new Error("The app is stopping");
      this.ports.projects.current.state.taskOperation = { reviewId: review.id, abort, done };
      this.ports.changed();
    });
    try {
      await this.ports.diffReads.cancel(undefined, `capture:${review.id}`);
      abort.signal.throwIfAborted();
      review = store.get(request.reviewId);
      if (request.type === "prepare") {
        if (review.revisions.at(-1)?.id !== request.revisionId)
          throw new Error("Review the latest changes before applying");
        const sources = review.revisions.at(-1)?.sources;
        if (
          !sources?.length ||
          review.error ||
          !review.workers.every((worker) =>
            sources?.some((source) => source.runId === worker.runId),
          )
        )
          throw new Error("Refresh the incomplete review before applying");
        return view(await loop.prepare(review.id, request.revisionId, sources, abort.signal));
      }
      const proposal = await loop.proposal(review.id, request.operationId);
      if (request.type === "revise") {
        if (
          proposal.status !== "prepared" ||
          !proposal.conflicts.length ||
          review.revisions.at(-1)?.id !== proposal.revisionId
        )
          throw new Error("Refresh the conflict preview before asking for a revision");
        const session = this.ports.projects.current.state.conversations.sessions.find(
          (session) => session.chat?.runs()[0]?.id === review.chatId && !session.revoked,
        );
        if (!session) throw new Error("Reconnect this review to a current conversation first");
        for (const source of proposal.sources)
          this.ports.projects.current.state.conversations.ownedWorker(source.runId, session);
        const conflicts = proposal.conflicts.map(
          ({ path, reason }) => `${JSON.stringify(path)}: ${reason}`,
        );
        const feedback = renderPrompt(
          "review.conflict-revision.project",
          this.ports.activePrompts()["review.conflict-revision.project"],
          { conflicts: conflicts.join("\n"), project: JSON.stringify(request.project) },
        );
        if (feedback.length > 8_000)
          throw new Error("Too many conflicts for one request. Send feedback in smaller groups.");
        await loop.requestRevision(review.id, proposal.id);
        abort.signal.throwIfAborted();
        await prepareUnlessAborted(
          this.ports.chatExclusive(session, () => {
            abort.signal.throwIfAborted();
            return store.requestRevision(review.id, proposal.revisionId, feedback);
          }),
          abort.signal,
        );
        return view(proposal);
      }
      if (request.type === "apply" && proposal.status !== "applied") {
        if (
          review.error ||
          review.revisions.at(-1)?.id !== proposal.revisionId ||
          !review.workers.every((worker) =>
            proposal.sources.some((source) => source.runId === worker.runId),
          )
        )
          throw new Error("New changes are available. Refresh the application preview.");
        for (const source of proposal.sources) {
          const target = await prepareDiff(
            commandDeps(this.ports.deps, this.ports.requireWorkspace()),
            source.runId,
          );
          const current = await git.snapshot(target.worktree, undefined, abort.signal);
          if (current !== source.commit)
            throw new Error("Worker files changed. Refresh changes before applying.");
        }
      }
      if (
        request.type === "undo" &&
        (await loop.lastApplied(review.id))?.id !== proposal.id &&
        proposal.status !== "undone"
      )
        throw new Error("Undo the most recent application first");
      const result = await loop.execute(review.id, proposal.id, request.type, abort.signal);
      this.ports.poller.invalidate(["files", "history", "worktrees"]);
      return view(result);
    } finally {
      this.ports.projects.current.state.taskOperation = undefined;
      finish();
      this.ports.changed();
      this.scheduleReviewCapture(review.id);
      if (request.type === "revise") this.scheduleFeedback();
      this.ports.changed();
    }
  }

  reviewAction(value: ReviewAction): Promise<string> {
    const request = parseReviewAction(value);
    return this.ports.projectRequest(request, () => this.projectReviewAction(request));
  }

  private projectReviewAction(request: ReviewAction): Promise<string> {
    return this.ports.exclusive(async () => {
      const store = this.reviewStore(request.project);
      if (request.type === "open-run") {
        const run = this.ports.projects.current.state.history.find(
          (run) => run.record.id === request.runId,
        );
        if (!run) throw new Error("Unknown run in this project");
        let review = store
          .list()
          .find((review) => review.workers.some((worker) => worker.runId === request.runId));
        if (!review) {
          // Never the chat that happens to be shown: the one the request names, or the chat
          // that dispatched the worker; a review with neither waits to be reconnected.
          const conversations = this.ports.projects.current.state.conversations;
          const chat =
            request.chatId === undefined
              ? conversations.workerOwner(
                  request.runId,
                  this.ports.projects.current.state.workspace?.dir,
                )
              : conversations.sessions.find(
                  (session) => session.chat?.runs()[0]?.id === request.chatId,
                );
          if (request.chatId !== undefined && !chat)
            throw new Error("That conversation is not open in this project");
          review = await store.create(
            chat?.chat?.runs()[0]?.id ?? null,
            0,
            `${run.record.agent} changes`,
          );
          await store.addWorker(review.id, request.runId, run.record.agent);
        }
        this.scheduleReviewCapture(review.id);
        this.ports.changed();
        return review.id;
      }
      if (request.type === "reconnect" && this.ports.projects.current.state.taskOperation)
        throw new Error("Wait for the task operation to finish");
      const review = store.get(request.reviewId);
      const session = this.ports.projects.current.state.conversations.sessions.find(
        (session) =>
          session.chat?.runs()[0]?.id ===
          (request.type === "reconnect" ? request.chatId : review.chatId),
      );
      if (["submit", "retry", "reconnect"].includes(request.type)) {
        if (!session) throw new Error("Reconnect this review to a current conversation first");
        this.ports.projects.current.state.conversations.assertCurrent(session);
      }
      await store.action(request);
      this.scheduleFeedback();
      this.ports.changed();
      return review.id;
    });
  }

  captureReview(value: ReviewRead): Promise<void> {
    const request = parseReviewRead(value);
    return this.ports.projectRequest(request, () => this.captureProjectReview(request));
  }

  private captureProjectReview(request: ReviewRead): Promise<void> {
    if (this.ports.projects.current.state.taskOperation)
      return Promise.reject(new Error("Wait for the task operation to finish"));
    const store = this.reviewStore(request.project);
    const checkpointId = this.ports.projects.current.state.conversations.sessions.find(
      (session) => session.run?.id === store.get(request.reviewId).chatId,
    )?.checkpoints?.latest?.id;
    return this.ports.diffReads.read(
      { requestId: request.requestId, id: `capture:${request.reviewId}` },
      (signal) =>
        this.ports.exclusive(async () => {
          signal.throwIfAborted();
          if (this.ports.projects.current.state.taskOperation)
            throw new Error("Wait for the task operation to finish");
          if (store !== this.reviewStore(request.project))
            throw new Error("Review context changed");
          const targets = [];
          for (const worker of store.get(request.reviewId).workers) {
            const view = this.ports.liveView(worker.runId);
            const settled =
              !view ||
              !(
                view.stopping ||
                view.modeChanging ||
                (ACTIVE_STATUSES.has(view.status) && view.status !== "idle")
              );
            const turn =
              view?.turns ??
              this.ports.projects.current.state.history.find(
                (run) => run.record.id === worker.runId,
              )?.record.turns;
            const status =
              (view?.status === "idle"
                ? // A turn stopped at a limit leaves the run idle and resumable, not ended.
                  ((view.lastOutcome === "limited" ? undefined : view.lastOutcome) ?? view.status)
                : view?.status) ??
              this.ports.projects.current.state.history.find(
                (run) => run.record.id === worker.runId,
              )?.record.status;
            try {
              targets.push({
                runId: worker.runId,
                turn,
                settled,
                status,
                target: await prepareDiff(
                  commandDeps(this.ports.deps, this.ports.requireWorkspace()),
                  worker.runId,
                ),
              });
            } catch (cause) {
              targets.push({
                runId: worker.runId,
                turn,
                settled,
                status,
                error: diagnosticMessage(cause),
              });
            }
          }
          return targets;
        }),
      async (targets, signal) => {
        const results = [];
        const loop = this.ports.taskLoop(store);
        const git = loop ? this.ports.deps.git.tasks : undefined;
        const sources: TaskSource[] = [];
        let fileCount = 0;
        let contentBytes = 0;
        for (const target of targets) {
          signal.throwIfAborted();
          try {
            if (!target.target) {
              results.push(target);
              continue;
            }
            if (!this.ports.deps.git.reviewSnapshot)
              throw new Error("Structured review is unavailable");
            const captured = git
              ? await git.snapshot(target.target.worktree, undefined, signal)
              : undefined;
            const snapshot = await this.ports.deps.git.reviewSnapshot(
              target.target.worktree,
              target.target.base,
              signal,
              captured,
            );
            if (captured)
              sources.push({ runId: target.runId, base: target.target.base, commit: captured });
            const files = snapshot.files.slice(0, Math.max(0, 2_000 - fileCount)).map((file) => {
              const size = Buffer.byteLength(file.original) + Buffer.byteLength(file.modified);
              if (contentBytes + size > 8_388_608)
                return {
                  ...file,
                  original: "",
                  modified: "",
                  limitation: "Review content limit reached",
                };
              contentBytes += size;
              return file;
            });
            fileCount += files.length;
            results.push({
              runId: target.runId,
              files,
              ...(snapshot.truncated || files.length < snapshot.files.length
                ? { error: "File listing is partial (1,000 per worker; 2,000 per review)" }
                : {}),
            });
          } catch (cause) {
            signal.throwIfAborted();
            results.push({ runId: target.runId, error: diagnosticMessage(cause) });
          }
        }
        signal.throwIfAborted();
        if (store !== this.reviewStore(request.project)) throw new Error("Review context changed");
        await store.capture(
          request.reviewId,
          results,
          sources.length ? sources : undefined,
          targets.flatMap(({ runId, status }) => (status ? [{ runId, status }] : [])),
        );
        const review = store.get(request.reviewId);
        const session = this.ports.projects.current.state.conversations.sessions.find(
          (entry) => entry.run?.id === review.chatId,
        );
        const revision = review.revisions.at(-1);
        if (
          // Exploratory workers are captured for reading; their changes never reach the project.
          !review.exploratory &&
          session?.checkpoints?.latest?.phase === "active" &&
          checkpointId !== undefined &&
          session.writableReviews.has(review.id) &&
          !session.rewinding &&
          loop &&
          revision?.sources?.length === review.workers.length &&
          targets.every((target) => target.settled) &&
          review.workers.every(
            (worker) =>
              this.ports.projects.current.state.conversations.worker(worker.runId)?.generation ===
              session.chatGeneration,
          )
        ) {
          const valid = () => {
            signal.throwIfAborted();
            this.ports.projects.current.state.conversations.assertCurrent(session);
            if (this.ports.projects.current.state.reviews !== store)
              throw new Error("The working target changed");
            for (const target of targets) {
              const view = this.ports.liveView(target.runId);
              const turn =
                view?.turns ??
                this.ports.projects.current.state.history.find(
                  (run) => run.record.id === target.runId,
                )?.record.turns;
              if (
                turn !== target.turn ||
                (view &&
                  (view.stopping ||
                    view.modeChanging ||
                    (ACTIVE_STATUSES.has(view.status) && view.status !== "idle")))
              )
                throw new Error("Worker turn changed. Wait for a settled capture.");
            }
          };
          valid();
          const revisionSources = revision.sources;
          let prepared: TaskProposal | undefined;
          try {
            await session.checkpoints.integrate(
              loop,
              async (availableBytes, reserve) => {
                prepared = await loop.prepare(
                  review.id,
                  revision.id,
                  revisionSources,
                  signal,
                  availableBytes,
                  reserve,
                );
                return prepared;
              },
              valid,
            );
          } catch (cause) {
            if (!(cause instanceof IntegrationConflict) || !prepared) throw cause;
            // Nothing was written. The conflict goes back to the orchestrator, as a coding agent
            // whose file changed underneath it would read the new text and redo its edit.
            await this.handBackConflicts(store, session, loop, prepared, signal);
          }
        }
        signal.throwIfAborted();
        this.ports.changed();
      },
      this.ports.projects.current.id,
    );
  }

  /** Asks the conversation to revise conflicting worker files against the project's current text. */
  private async handBackConflicts(
    store: ReviewStore,
    session: ChatSession,
    loop: TaskLoop,
    proposal: TaskProposal,
    signal: AbortSignal,
  ): Promise<void> {
    const review = store.get(proposal.taskId);
    // Files already handed back and not yet revised are not asked about again.
    if (proposal.conflicts.every(({ reason }) => reason.startsWith("Revise this conflicting")))
      return;
    // One request at a time: a later capture waits until the orchestrator has this one.
    if (review.submissions.some((batch) => ["pending", "delivering"].includes(batch.state))) return;
    const lines = proposal.conflicts.map(
      ({ path, reason }) => `${JSON.stringify(path)}: ${reason}`,
    );
    const render = (shown: string[]) =>
      renderPrompt(
        "review.conflict-revision.project",
        this.ports.activePrompts()["review.conflict-revision.project"],
        {
          conflicts: [
            ...shown,
            ...(shown.length < lines.length ? [`and ${lines.length - shown.length} more`] : []),
          ].join("\n"),
          project: JSON.stringify(store.project),
        },
      );
    let shown = lines.length;
    while (shown > 1 && render(lines.slice(0, shown)).length > 8_000) shown = Math.ceil(shown / 2);
    await loop.requestRevision(review.id, proposal.id);
    signal.throwIfAborted();
    await this.ports.chatExclusive(session, () =>
      store.requestRevision(review.id, proposal.revisionId, render(lines.slice(0, shown))),
    );
    this.scheduleFeedback();
  }

  readReviewFile(value: ReviewFileRead): Promise<ReviewContent> {
    const request = parseReviewFileRead(value);
    return this.ports.projectRequest(request, () => this.readProjectReviewFile(request));
  }

  private readProjectReviewFile(request: ReviewFileRead): Promise<ReviewContent> {
    const store = this.reviewStore(request.project);
    return this.ports.diffReads.read(
      { requestId: request.requestId, id: request.reviewId },
      async () => store,
      async (store, signal) => {
        const content = await store.content(request.reviewId, request.revisionId, request.fileKey);
        signal.throwIfAborted();
        if (store !== this.reviewStore(request.project)) throw new Error("Review context changed");
        return content;
      },
      this.ports.projects.current.id,
    );
  }

  async readReview(value: ReviewRead): Promise<Review> {
    const request = parseReviewRead(value);
    return this.ports.projectRequest(request, async () => {
      const review = await this.readProjectReview(request);
      return {
        ...review,
        projectId: this.ports.projects.current.id,
        databaseEpoch: this.ports.projects.current.epoch,
      };
    });
  }

  private async readProjectReview(request: ReviewRead): Promise<Review> {
    const store = this.reviewStore(request.project);
    if (!request.revisionId) return structuredClone(store.get(request.reviewId));
    const review = await store.withLineStats(request.reviewId, request.revisionId);
    if (store !== this.reviewStore(request.project)) throw new Error("Review context changed");
    return review;
  }

  scheduleReviewCapture(id: string): void {
    const store = this.ports.projects.current.state.reviews;
    if (!store || this.ports.closing()) return;
    if (this.ports.projects.current.state.taskOperation) {
      void this.ports.projects.current.state.taskOperation.done.then(() => {
        if (this.ports.projects.current.state.reviews === store) this.scheduleReviewCapture(id);
      });
      return;
    }
    if (this.ports.projects.current.state.reviewCaptures.has(id)) {
      this.ports.projects.current.state.reviewCaptures.set(id, true);
      return;
    }
    this.ports.projects.current.state.reviewCaptures.set(id, false);
    void this.captureReview({
      project: store.project,
      projectId: this.ports.projects.current.id,
      databaseEpoch: this.ports.projects.current.epoch,
      reviewId: id,
      requestId: randomUUID(),
    })
      .catch(async (cause) => {
        if (
          this.ports.projects.current.state.reviews === store &&
          !this.ports.closing() &&
          !this.ports.projects.current.state.taskOperation
        )
          await store.fail(id, cause);
      })
      .catch((cause) => {
        this.ports.projects.current.state.warnings.push(
          `Could not save review: ${diagnosticMessage(cause)}`,
        );
      })
      .finally(() => {
        const changedDuringRead = this.ports.projects.current.state.reviewCaptures.get(id);
        this.ports.projects.current.state.reviewCaptures.delete(id);
        if (
          changedDuringRead &&
          this.ports.projects.current.state.reviews === store &&
          !this.ports.closing()
        )
          this.scheduleReviewCapture(id);
        this.ports.changed();
      });
  }

  scheduleFeedback(): void {
    if (this.ports.closing()) return;
    if (this.ports.projects.current.state.feedbackScheduled) {
      this.ports.projects.current.state.feedbackChanged = true;
      return;
    }
    this.ports.projects.current.state.feedbackScheduled = true;
    void this.ports
      .exclusive(async () => {
        const store = this.ports.projects.current.state.reviews;
        if (!store) return;
        for (const review of store.list()) {
          const batch = review.submissions.find((batch) => batch.state === "pending");
          if (!batch) continue;
          const session = this.ports.projects.current.state.conversations.sessions.find(
            (session) => !session.revoked && session.chat?.runs()[0]?.id === review.chatId,
          );
          const run = session?.chat?.runs()[0];
          if (
            session &&
            run &&
            (run.status === "running" ||
              run.status === "waiting" ||
              run.status === "queued" ||
              run.stopping ||
              run.modeChanging ||
              session.updatesPaused)
          )
            continue;
          let delivered = false;
          try {
            if (!session || !run || run.status !== "idle")
              throw new Error("Reconnect or restart the conversation, then retry feedback");
            const text = await store.feedback(review.id, batch.id);
            await store.mutate(review.id, (current) => {
              const item = current.submissions.find((item) => item.id === batch.id);
              if (item) item.state = "delivering";
            });
            const { dispatched } = await this.ports.sendTask(
              session,
              text,
              undefined,
              session.tasks.find((task) => task.reviewId === review.id)?.id ?? null,
            );
            delivered = true;
            session.reviewTask = { title: review.title, turn: review.turn, reviewId: review.id };
            // Memory preparation can still refuse dispatch; record the receipt only once sent.
            void dispatched
              .then((sent) =>
                this.ports.exclusive(() =>
                  store.mutate(review.id, (current) => {
                    const item = current.submissions.find((item) => item.id === batch.id);
                    if (item?.state !== "delivering") return;
                    if (!sent) {
                      item.state = "failed";
                      item.error =
                        "Feedback was not sent because memory preparation or a context handoff failed. Resolve the memory warning, then retry.";
                      return;
                    }
                    item.state = "delivered";
                    item.deliveredTurn = session.chat?.runs()[0]?.turns ?? 1;
                    item.deliveredChatId = run.id;
                    for (const comment of current.comments)
                      if (batch.commentIds.includes(comment.id)) comment.state = "sent";
                  }),
                ),
              )
              .catch((cause) => {
                this.ports.projects.current.state.warnings.push(
                  `Could not save review feedback receipt: ${diagnosticMessage(cause)}`,
                );
              })
              .finally(() => this.ports.changed());
          } catch (cause) {
            await store.mutate(review.id, (current) => {
              const item = current.submissions.find((item) => item.id === batch.id);
              if (item) {
                item.error =
                  `${delivered ? "Feedback was delivered but its receipt could not be saved. Check the conversation before retrying. " : ""}${diagnosticMessage(cause)}`.slice(
                    0,
                    2_000,
                  );
                item.state = "failed";
              }
            });
          }
        }
        this.ports.changed();
      })
      .catch((cause) => {
        this.ports.projects.current.state.warnings.push(
          `Could not deliver review feedback: ${diagnosticMessage(cause)}`,
        );
        this.ports.changed();
      })
      .finally(() => {
        this.ports.projects.current.state.feedbackScheduled = false;
        // A storage failure may leave a batch pending. Do not spin or automatically
        // retry a potentially delivered prompt; a fresh user action/idle event schedules work.
        if (this.ports.projects.current.state.feedbackChanged) {
          this.ports.projects.current.state.feedbackChanged = false;
          this.scheduleFeedback();
        }
      });
  }
}
