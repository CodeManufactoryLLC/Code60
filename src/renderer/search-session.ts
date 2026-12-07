import type {
  ApplicationClient,
  ProjectSearchOpened,
  ProjectSearchPage,
  ProjectSearchResult,
  ProjectSearchSource,
} from "../bridge/index.js";
import { randomId } from "./browser-platform.js";
import { errorMessage } from "./error-message.js";
import type { RenderedPageId, SettingsSectionId } from "./navigation.js";
import { citationSelection, searchDestination } from "./search.js";

export type SearchApi = Pick<
  ApplicationClient,
  | "searchProjects"
  | "searchProjectsPage"
  | "cancelProjectSearch"
  | "openSearchSource"
  | "summarizeSearch"
  | "cancelSearchSummary"
>;
export type SearchView = Pick<ProjectSearchPage, "scope" | "sort">;
interface SearchSubmission {
  requestId: string;
  query: string;
  page: ProjectSearchPage | null;
  error?: string;
}
/** The result a citation last pointed to; `seq` lets the same citation scroll to it again. */
interface SearchFocus {
  id: string;
  seq: number;
}
type SearchOverview =
  | { status: "generating" }
  | { status: "complete"; text: string; sources: ProjectSearchSource[] }
  | { status: "error"; error: string };
export interface SearchState {
  view: SearchView;
  submitted: SearchSubmission | null;
  /** Results showing every loaded match in full. */
  expanded: readonly string[];
  focus: SearchFocus | null;
  overview: SearchOverview | null;
  pageLoading: boolean;
  opening: boolean;
  sourceError: string;
  notice: string;
}
export interface SearchSessionPorts {
  api: SearchApi;
  databaseEpoch: number;
  provider(): string | null;
  onOpen(result: ProjectSearchOpened): void;
  openPage?: ((page: RenderedPageId) => void) | undefined;
  openSettings?: ((section: SettingsSectionId) => void) | undefined;
}

export const noProviderOverview = "Connect a provider on the Providers page to get an overview.";
export const archivedNotice =
  "This conversation is archived. Its saved text is shown here, read-only.";
export const initialSearchState: SearchState = {
  view: { scope: "all", sort: "relevance" },
  submitted: null,
  expanded: [],
  focus: null,
  overview: null,
  pageLoading: false,
  opening: false,
  sourceError: "",
  notice: "",
};

/**
 * One Search page's requests and selection, apart from React so every path is testable. Each
 * submission owns a request ID; answers for a retired ID are dropped.
 */
export class SearchSession {
  state: SearchState = initialSearchState;
  private active: string | undefined;
  private summary: string | undefined;

  constructor(
    private readonly ports: SearchSessionPorts,
    private readonly emit: (state: SearchState) => void = () => {},
  ) {}

  private set(change: Partial<SearchState>) {
    this.state = { ...this.state, ...change };
    this.emit(this.state);
  }
  private results(): readonly ProjectSearchResult[] {
    return this.state.submitted?.page?.results ?? [];
  }
  private stopSummary() {
    const id = this.summary;
    this.summary = undefined;
    if (id) void this.ports.api.cancelSearchSummary(id).catch(() => {});
  }

  /** Retires the current submission's requests; its results stay until replaced or cleared. */
  cancel() {
    const id = this.active;
    this.active = undefined;
    if (id)
      void this.ports.api
        .cancelProjectSearch({ requestId: id, databaseEpoch: this.ports.databaseEpoch })
        .catch(() => {});
    this.stopSummary();
    this.set({ focus: null, opening: false, notice: "", pageLoading: false });
  }

  clear() {
    this.cancel();
    this.set({ submitted: null, overview: null, sourceError: "", expanded: [] });
  }

  /** A provider change retires only the overview; literal results remain usable. */
  providerChanged() {
    this.stopSummary();
    this.set({ overview: null });
  }

  /** Shows or hides every loaded match of a result in full, in place. */
  toggle(id: string) {
    const expanded = this.state.expanded;
    this.set({
      expanded: expanded.includes(id)
        ? expanded.filter((entry) => entry !== id)
        : [...expanded, id],
    });
  }

  /** Citations expand and scroll to their result; evidence outside the list opens directly. */
  showCitation(source: ProjectSearchSource) {
    const found = citationSelection(this.results(), source.id);
    const id = found && this.results()[found.index]?.id;
    if (!id) return this.open(source);
    const { expanded, focus } = this.state;
    this.set({
      expanded: expanded.includes(id) ? expanded : [...expanded, id],
      focus: { id, seq: (focus?.seq ?? 0) + 1 },
    });
  }

  async submit(query: string) {
    const text = query.trim();
    if (!text) return;
    this.cancel();
    const id = randomId();
    this.active = id;
    this.set({
      submitted: { requestId: id, query: text, page: null },
      overview: null,
      sourceError: "",
      expanded: [],
    });
    try {
      const page = await this.ports.api.searchProjects({
        requestId: id,
        databaseEpoch: this.ports.databaseEpoch,
        query: text,
        ...this.state.view,
      });
      if (this.active !== id || page.requestId !== id) return;
      this.set({
        submitted: { requestId: id, query: text, page },
        view: { scope: page.scope, sort: page.sort },
      });
      await this.overview();
    } catch (error) {
      if (this.active === id)
        this.set({
          submitted: { requestId: id, query: text, page: null, error: errorMessage(error) },
        });
    }
  }

  async overview() {
    const searchId = this.active;
    if (!searchId) return;
    this.stopSummary();
    if (!this.ports.provider()) {
      this.set({ overview: { status: "error", error: noProviderOverview } });
      return;
    }
    const id = randomId();
    this.summary = id;
    this.set({ overview: { status: "generating" } });
    try {
      const result = await this.ports.api.summarizeSearch({
        requestId: id,
        searchId,
        databaseEpoch: this.ports.databaseEpoch,
      });
      if (this.active === searchId && this.summary === id && result.requestId === id)
        this.set({
          overview: { status: "complete", text: result.text, sources: result.sources },
        });
    } catch (error) {
      if (this.active === searchId && this.summary === id)
        this.set({ overview: { status: "error", error: errorMessage(error) } });
    } finally {
      if (this.summary === id) this.summary = undefined;
    }
  }

  /** Scope and sort read the submitted search again; they never rescan projects. */
  async changeView(view: SearchView) {
    this.set({ view });
    const id = this.active;
    if (!id || !this.state.submitted?.page) return;
    this.set({ pageLoading: true, sourceError: "" });
    try {
      const page = await this.ports.api.searchProjectsPage({
        requestId: id,
        databaseEpoch: this.ports.databaseEpoch,
        ...view,
      });
      if (this.active !== id || !this.state.submitted) return;
      this.set({ submitted: { ...this.state.submitted, page }, expanded: [], focus: null });
    } catch (error) {
      if (this.active === id) this.set({ sourceError: errorMessage(error) });
    } finally {
      if (this.active === id) this.set({ pageLoading: false });
    }
  }

  async loadMore() {
    const id = this.active;
    const page = this.state.submitted?.page;
    if (!id || !page?.nextCursor || this.state.pageLoading) return;
    this.set({ pageLoading: true });
    try {
      const next = await this.ports.api.searchProjectsPage({
        requestId: id,
        databaseEpoch: this.ports.databaseEpoch,
        scope: page.scope,
        sort: page.sort,
        cursor: page.nextCursor,
      });
      const current = this.state.submitted;
      if (this.active !== id || !current?.page) return;
      const seen = new Set(current.page.results.map((row) => row.id));
      this.set({
        submitted: {
          ...current,
          page: {
            ...next,
            results: [...current.page.results, ...next.results.filter((row) => !seen.has(row.id))],
          },
        },
      });
    } catch (error) {
      if (this.active === id) this.set({ sourceError: errorMessage(error) });
    } finally {
      if (this.active === id) this.set({ pageLoading: false });
    }
  }

  /** Help and memories navigate locally; project sources open through the backend. */
  async open(source: ProjectSearchSource) {
    this.set({ notice: "" });
    const destination = searchDestination(source);
    if (destination?.type === "page") return this.ports.openPage?.(destination.page);
    if (destination?.type === "settings") return this.ports.openSettings?.(destination.section);
    const id = this.active;
    if (!destination || !id || this.state.opening) return;
    this.set({ opening: true, sourceError: "" });
    try {
      const target = await this.ports.api.openSearchSource({
        requestId: id,
        databaseEpoch: this.ports.databaseEpoch,
        sourceId: source.id,
      });
      if (this.active !== id || !target) return;
      if (target.archived) this.set({ notice: archivedNotice });
      else this.ports.onOpen(target);
    } catch (error) {
      if (this.active === id) this.set({ sourceError: errorMessage(error) });
    } finally {
      if (this.active === id) this.set({ opening: false });
    }
  }
}
