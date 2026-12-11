import type { MemoryRecord, SearchSummaryRequest, SearchSummaryResult } from "../bridge/index.js";
import {
  APPLICATION_CAPABILITIES,
  type OrchestrationProvider,
  type ProjectSearchOpened,
  type PromptTemplates,
  parseProjectSearchIdentity,
  parseProjectSearchOpen,
  parseProjectSearchPage,
  parseProjectSearchQuery,
  parseSearchSummary,
  parseSearchSummaryRequestId,
} from "../bridge/index.js";
import { type Config, type CoreDeps, summarizeSearch } from "../core/index.js";
import type { DesktopDialogs } from "./controller.js";
import type { ChatSession } from "./conversation-coordinator.js";
import type { HelperDirectory } from "./helper-directory.js";
import type { Projects } from "./host-project-state.js";
import { type GlobalEvidenceReader, ProjectSearch } from "./project-search.js";
import { projectEvidenceReader, type SearchLiveHistory } from "./project-search-reader.js";
import type { ProjectDatabase } from "./projects.js";
import type { IndexedPaths } from "./search-evidence.js";

/** What database-wide Search reads from the application host that owns it. */
export interface HostSearchPorts {
  deps: CoreDeps;
  env: Readonly<Record<string, string | undefined>>;
  dialogs: DesktopDialogs;
  helpers: HelperDirectory;
  projects: Projects;
  closing(): boolean;
  /** The connected database, or undefined when none is connected. */
  database(): ProjectDatabase | undefined;
  requireDatabase(): ProjectDatabase;
  /** Checks the database epoch a request captured. */
  assertDatabaseRequest(epoch: number | undefined): number;
  /** Serialized, epoch-checked database write. */
  databaseWrite<T>(epoch: number | undefined, operation: () => Promise<T>): Promise<T>;
  openDirectory(directory: string): Promise<unknown>;
  selectProject(id: string): Promise<void>;
  /** Leaves the Relay view so the opened project conversation is shown. */
  showProjects(): void;
  loadChatHistory(session: ChatSession): Promise<void>;
  requireEnabled(provider: string): void;
  orchestration(): OrchestrationProvider;
  config(): Config | undefined;
  activePrompts(): PromptTemplates;
  /** Active memories sharing a keyword with the query, as the Memories page lists them. */
  memories(query: string): Promise<readonly MemoryRecord[]>;
  /** Files a project's existing Codebase Index ranks for the query; null when it has none. */
  indexedPaths: IndexedPaths;
  revision(): number;
  /** Publishes a new snapshot. */
  changed(): void;
}

const scopeLabels = { global: "Global", project: "Project", conversation: "Conversation" };

/** Help (the shipped capability catalog) and memories: Search sources that have no project. */
export function globalEvidence(
  memories: (query: string) => Promise<readonly MemoryRecord[]>,
): GlobalEvidenceReader {
  return async (query, signal, add, issue) => {
    for (const capability of APPLICATION_CAPABILITIES) {
      if (capability.status === "placeholder") continue;
      add({
        id: `help:${capability.id}`,
        kind: "help",
        title: capability.label,
        text: [
          capability.purpose,
          `Where: ${capability.access}`,
          `Limits: ${capability.limitations}`,
        ].join("\n\n"),
        at: "",
        label: capability.access,
      });
    }
    let records: readonly MemoryRecord[];
    try {
      records = await memories(query);
    } catch {
      signal.throwIfAborted();
      issue("Memories could not be searched");
      return;
    }
    signal.throwIfAborted();
    for (const record of records)
      add({
        id: `memory:${record.id}`,
        kind: "memory",
        title: record.subject,
        text: record.condition ? `${record.text}\n\nWhen: ${record.condition}` : record.text,
        at: record.updatedAt,
        label: `${scopeLabels[record.scope]} memory${record.pinned ? ", pinned" : ""}`,
      });
  };
}

/** Database-wide Search and its provider overview, owned apart from any one project. */
export class HostSearch {
  constructor(private readonly ports: HostSearchPorts) {}

  private readonly projectSearch = new ProjectSearch();

  private searchSubmission = 0;

  private searchRequestId: string | undefined;

  private searchSummaryQueue: Promise<void> = Promise.resolve();

  private searchSummary:
    | {
        requestId: string;
        searchId: string;
        abort: AbortController;
        done: Promise<SearchSummaryResult>;
      }
    | undefined;

  async searchProjects(value: unknown) {
    const request = parseProjectSearchQuery(value);
    this.ports.assertDatabaseRequest(request.databaseEpoch);
    const database = this.ports.requireDatabase();
    const submission = ++this.searchSubmission;
    this.searchRequestId = request.requestId;
    const cancelled = this.projectSearch.cancel();
    void cancelled.catch(() => {});
    const projects = database.all();
    const membership = new Set(projects.map((project) => project.path));
    const live = new Map<string, SearchLiveHistory[]>();
    for (const owner of this.ports.projects.all()) {
      const directory = owner.state.workspace?.dir;
      if (!directory || !membership.has(directory)) continue;
      const histories: SearchLiveHistory[] = owner.state.history.map(({ record }) => ({
        runId: record.id,
        events: owner.state.events
          .filter((entry) => entry.event.runId === record.id)
          .map((entry) => ({ ...entry.event })),
      }));
      for (const session of owner.state.conversations.sessions) {
        if (session.run)
          histories.push({
            runId: session.run.id,
            title: session.title,
            events: session.chatEvents.map((entry) => ({ ...entry.event })),
          });
      }
      live.set(directory, histories);
    }
    await this.cancelSearchSummary();
    await cancelled;
    this.ports.assertDatabaseRequest(request.databaseEpoch);
    if (this.searchSubmission !== submission) throw new Error("Search cancelled");
    return this.projectSearch.search(
      request,
      projects,
      projectEvidenceReader(
        this.ports.deps,
        this.ports.env,
        database.path,
        live,
        this.ports.indexedPaths,
      ),
      () => {
        if (
          this.ports.closing() ||
          this.searchSubmission !== submission ||
          this.ports.database() !== database ||
          this.ports.projects.databaseEpoch !== request.databaseEpoch
        )
          return false;
        const current = new Set(database.all().map((project) => project.path));
        // Additions participate in the next submitted search; removals retire captured sources.
        return [...membership].every((path) => current.has(path));
      },
      globalEvidence((query) => this.ports.memories(query)),
    );
  }

  searchProjectsPage(value: unknown) {
    const request = parseProjectSearchPage(value);
    this.ports.assertDatabaseRequest(request.databaseEpoch);
    return this.projectSearch.page(request, request, request.cursor);
  }

  async cancelProjectSearch(value: unknown) {
    const request = parseProjectSearchIdentity(value);
    this.ports.assertDatabaseRequest(request.databaseEpoch);
    if (this.searchRequestId === request.requestId) {
      this.searchRequestId = undefined;
      this.searchSubmission++;
    }
    const cancelled = this.projectSearch.cancel(request);
    void cancelled.catch(() => {});
    await this.searchSummaryQueue;
    await this.stopSearchSummary(undefined, request.requestId);
    await cancelled;
  }

  async clearSearch(): Promise<void> {
    this.searchSubmission++;
    this.searchRequestId = undefined;
    const cancelled = this.projectSearch.cancel();
    void cancelled.catch(() => {});
    await this.searchSummaryQueue;
    await this.stopSearchSummary();
    await cancelled;
  }

  async openSearchSource(
    value: unknown,
    confirm?: (path: string) => Promise<boolean>,
  ): Promise<ProjectSearchOpened | null> {
    const request = parseProjectSearchOpen(value);
    this.ports.assertDatabaseRequest(request.databaseEpoch);
    const source = await this.projectSearch.source(request, request.sourceId);
    if (!this.ports.projects.find(source.project.path)) {
      const accepted = await (confirm
        ? confirm(source.project.path)
        : this.ports.dialogs.confirm("open-search-project", source.project.path));
      this.ports.assertDatabaseRequest(request.databaseEpoch);
      await this.projectSearch.source(request, request.sourceId);
      if (!accepted) return null;
    }
    return this.ports.databaseWrite(request.databaseEpoch, async () => {
      await this.projectSearch.source(request, request.sourceId);
      if (!this.ports.projects.find(source.project.path))
        await this.ports.openDirectory(source.project.path);
      const owner = this.ports.projects.find(source.project.path);
      if (!owner) throw new Error("The project could not be opened");
      await this.ports.selectProject(owner.id);
      const session = owner.state.conversations.sessions.find(
        (entry) => entry.run?.id === source.runId,
      );
      if (session && !session.archived) {
        await this.ports.projects.run(owner, async () => {
          owner.state.conversations.current = session;
          this.ports.showProjects();
          await this.ports.loadChatHistory(session);
          this.ports.changed();
        });
      }
      return {
        revision: this.ports.revision(),
        projectId: owner.id,
        databaseEpoch: request.databaseEpoch,
        source,
        conversation: !!session,
        archived: session?.archived ?? false,
      };
    });
  }

  async summarizeSearch(value: SearchSummaryRequest): Promise<SearchSummaryResult> {
    const request = parseSearchSummary(value);
    this.ports.assertDatabaseRequest(request.databaseEpoch);
    this.ports.requireEnabled(this.ports.orchestration().provider ?? "");
    const database = this.ports.requireDatabase();
    const provider = this.ports.orchestration().provider;
    const config = this.ports.config();
    const agent =
      provider && config && Object.hasOwn(config.agents, provider)
        ? config.agents[provider]
        : undefined;
    if (!provider || !agent) throw new Error("Connect a provider on the Providers page first");
    const evidence = this.projectSearch.evidence({
      requestId: request.searchId,
      databaseEpoch: request.databaseEpoch,
    });
    const prepared = this.searchSummaryQueue.then(async () => {
      await this.stopSearchSummary();
      this.ports.assertDatabaseRequest(request.databaseEpoch);
      if (
        this.ports.orchestration().provider !== provider ||
        JSON.stringify(this.ports.config()?.agents[provider]?.command) !==
          JSON.stringify(agent.command)
      )
        throw new Error("Overview cancelled");
      this.projectSearch.evidence({
        requestId: request.searchId,
        databaseEpoch: request.databaseEpoch,
      });
      const abort = new AbortController();
      const operation = async (): Promise<SearchSummaryResult> => {
        const cwd = await this.ports.helpers.use();
        abort.signal.throwIfAborted();
        const text = await summarizeSearch(
          this.ports.deps.agents,
          { name: provider, command: agent.command, cwd },
          evidence.query,
          evidence.sources,
          abort.signal,
          undefined,
          this.ports.activePrompts()["utility.search-overview"],
        );
        abort.signal.throwIfAborted();
        if (this.ports.database() !== database)
          throw new Error("The database changed. Search again.");
        this.projectSearch.evidence({
          requestId: request.searchId,
          databaseEpoch: request.databaseEpoch,
        });
        return { requestId: request.requestId, text, sources: evidence.sources };
      };
      const task = {
        requestId: request.requestId,
        searchId: request.searchId,
        abort,
        done: Promise.resolve({} as SearchSummaryResult),
      };
      const done = operation()
        .catch((error: unknown) => {
          if (abort.signal.aborted) throw new Error("Overview cancelled");
          throw error;
        })
        .finally(() => {
          if (this.searchSummary === task) this.searchSummary = undefined;
        });
      task.done = done;
      this.searchSummary = task;
      void done.catch(() => {});
      return { done };
    });
    this.searchSummaryQueue = prepared.then(
      () => {},
      () => {},
    );
    return (await prepared).done;
  }

  async cancelSearchSummary(requestId?: string): Promise<void> {
    const id = requestId === undefined ? undefined : parseSearchSummaryRequestId(requestId);
    await this.searchSummaryQueue;
    await this.stopSearchSummary(id);
  }

  async stopSearchSummary(requestId?: string, searchId?: string): Promise<void> {
    const task = this.searchSummary;
    if (
      !task ||
      (requestId !== undefined && task.requestId !== requestId) ||
      (searchId !== undefined && task.searchId !== searchId)
    )
      return;
    task.abort.abort();
    await task.done.catch(() => {});
  }
}
