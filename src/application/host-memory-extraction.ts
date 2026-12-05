import {
  type MemoryExtractionRequest,
  type MemoryExtractionResult,
  type OrchestrationProvider,
  parseMemoryExtraction,
  parseMemoryRequestId,
  type SequencedEvent,
} from "../bridge/index.js";
import {
  type Config,
  type CoreDeps,
  extractEpisodicMemory,
  type RunEvent,
  type Workspace,
} from "../core/index.js";
import type { HelperDirectory } from "./helper-directory.js";
import type { Projects } from "./host-project-state.js";

/** What manual memory extraction reads from the application host that owns it. */
export interface HostMemoryExtractionPorts {
  agents: CoreDeps["agents"];
  helpers: HelperDirectory;
  projects: Projects;
  /** Serializes with every other lifecycle action. */
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
  requireEnabled(provider: string): void;
  requireWorkspace(): Workspace;
  orchestration(): OrchestrationProvider;
  config(): Config | undefined;
  /** Saved events of a run merged with the given live window. */
  mergedEvents(
    workspace: Workspace,
    runId: string,
    live: readonly SequencedEvent[],
  ): Promise<RunEvent[]>;
}

/** Manual episodic memory extraction for the project that started it. */
export class HostMemoryExtraction {
  constructor(private readonly ports: HostMemoryExtractionPorts) {}

  async extractMemory(value: MemoryExtractionRequest): Promise<MemoryExtractionResult> {
    const request = parseMemoryExtraction(value);
    this.ports.requireEnabled(this.ports.orchestration().provider ?? "");
    const owner = this.ports.projects.resolve(request);
    if (owner !== this.ports.projects.scope)
      return this.ports.projects.run(owner, () => this.extractMemory(request));
    const { done } = await this.ports.exclusive(async () => {
      if (this.ports.projects.current.state.memoryExtraction)
        throw new Error("An extraction is already running");
      const workspace = this.ports.requireWorkspace();
      if (workspace.dir !== request.directory)
        throw new Error("The project changed. Run extraction again.");
      const provider = this.ports.orchestration().provider;
      const agent =
        provider && Object.hasOwn(this.ports.config()?.agents ?? {}, provider)
          ? this.ports.config()?.agents[provider]
          : undefined;
      if (!provider || !agent) throw new Error("Connect a provider on the Providers page first");
      const known = new Set(this.ports.projects.current.state.history.map((run) => run.record.id));
      if (request.runs.some((run) => !known.has(run.id)))
        throw new Error("A session is no longer in the open project");
      const abort = new AbortController();
      const live = [...this.ports.projects.current.state.events];
      const operation = async (): Promise<MemoryExtractionResult> => {
        const events: RunEvent[] = [];
        for (const run of request.runs) {
          abort.signal.throwIfAborted();
          const saved = await this.ports.mergedEvents(workspace, run.id, live);
          if (saved.length < run.count)
            throw new Error("Events changed or are unavailable. Reload the page and try again.");
          events.push(...saved.slice(0, run.count));
        }
        abort.signal.throwIfAborted();
        const cwd = await this.ports.helpers.use();
        const statements = await extractEpisodicMemory(
          this.ports.agents,
          {
            name: provider,
            command: agent.command,
            cwd,
          },
          events,
          request.prompt,
          abort.signal,
        );
        if (this.ports.projects.current.state.workspace !== workspace)
          throw new Error("The project changed during extraction");
        return { statements, eventCount: events.length };
      };
      const done = operation()
        .catch((error: unknown) => {
          if (abort.signal.aborted) throw new Error("Extraction cancelled");
          throw error;
        })
        .finally(() => {
          this.ports.projects.current.state.memoryExtraction = undefined;
        });
      // The IPC caller receives the rejection; also handle it while the exclusive queue yields.
      void done.catch(() => {});
      this.ports.projects.current.state.memoryExtraction = {
        requestId: request.requestId,
        abort,
        done,
      };
      return { done };
    });
    return done;
  }

  cancelMemoryExtraction(requestId: string): Promise<void> {
    const id = parseMemoryRequestId(requestId);
    const owner = this.ports.projects
      .all()
      .find((owner) => owner.state.memoryExtraction?.requestId === id);
    if (!owner) return Promise.resolve();
    return this.ports.projects.run(owner, () =>
      this.ports.exclusive(() => this.stopMemoryExtraction(id)),
    );
  }

  /** Provider and configuration changes affect every open project, not only the selected one. */
  async stopAllMemoryExtractions(): Promise<void> {
    await Promise.allSettled(
      this.ports.projects
        .all()
        .map((owner) => this.ports.projects.run(owner, () => this.stopMemoryExtraction())),
    );
  }

  async stopMemoryExtraction(requestId?: string): Promise<void> {
    const task = this.ports.projects.current.state.memoryExtraction;
    if (!task || (requestId !== undefined && task.requestId !== requestId)) return;
    task.abort.abort();
    await task.done.catch(() => {});
  }
}
