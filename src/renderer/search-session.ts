import {
  type ApplicationClient,
  DEFAULT_SEARCH_SCOPES,
  normalizeSearchScopes,
  type ProjectSearchOpened,
  type ProjectSearchPage,
  type ProjectSearchResult,
  type ProjectSearchSource,
} from "../bridge/index.js";
import { randomId } from "./browser-platform.js";
import type { TabIntent } from "./chat-tabs.js";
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
export type SearchView = Pick<ProjectSearchPage, "scopes" | "sort">;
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
  /** Opens a result's target as a tab in the Main Tab Area. */
  onOpen(result: ProjectSearchOpened, how?: TabIntent): void;
  openPage?: ((page: RenderedPageId) => void) | undefined;
  openSettings?: ((section: SettingsSectionId) => void) | undefined;
}

export const noProviderOverview = "No provider connected.";
export const initialSearchState: SearchState = {
  view: { scopes: [...DEFAULT_SEARCH_SCOPES], sort: "relevance" },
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
 * One Search view's requests and selection, apart from React so every path is testable. Each
 * submission owns a request ID; answers for a retired ID are dropped.
 */
export class SearchSession {
  state: SearchState = initialSearchState;
  private active: string | undefined;
  private opening: { sourceId: string; how: TabIntent | undefined } | undefined;
  private summary: string | undefined;
  /** Counts changes of the selected types and sort; a page read answers only the latest one. */
  private viewTurn = 0;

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
    this.opening = undefined;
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
    // With no overview shown or being written there is nothing to retire, and no state to emit:
    // the view mounts without rendering twice.
    if (!this.summary && this.state.overview === null) return;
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

  /**
   * A citation opens its source as a tab, as its result does, and expands and scrolls to that
   * result in the list, which stays in the sidebar.
   */
  showCitation(source: ProjectSearchSource, how?: TabIntent) {
    const found = citationSelection(this.results(), source.id);
    const id = found && this.results()[found.index]?.id;
    if (id) {
      const { expanded, focus } = this.state;
      this.set({
        expanded: expanded.includes(id) ? expanded : [...expanded, id],
        focus: { id, seq: (focus?.seq ?? 0) + 1 },
      });
    }
    return this.open(source, how);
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
        view: { scopes: page.scopes, sort: page.sort },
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

  /**
   * The selected types and the sort read the submitted search again; they never rescan projects.
   * A change may arrive while an earlier read is in flight: the latest one wins and earlier
   * answers are dropped, so the control that makes the change never has to wait. If the latest
   * read fails, the selection returns to the shown rows' own.
   */
  async changeView(change: SearchView) {
    const view = { scopes: normalizeSearchScopes(change.scopes), sort: change.sort };
    const turn = ++this.viewTurn;
    this.set({ view });
    const id = this.active;
    const submitted = this.state.submitted;
    if (!id || !submitted?.page) return;
    if (!view.scopes.length) {
      // Nothing selected matches no rows, which needs no read.
      this.set({
        submitted: {
          ...submitted,
          page: { ...submitted.page, ...view, results: [], nextCursor: null, total: 0 },
        },
        expanded: [],
        focus: null,
        pageLoading: false,
        sourceError: "",
      });
      return;
    }
    this.set({ pageLoading: true, sourceError: "" });
    const latest = () => this.active === id && this.viewTurn === turn;
    try {
      const page = await this.ports.api.searchProjectsPage({
        requestId: id,
        databaseEpoch: this.ports.databaseEpoch,
        ...view,
      });
      if (!latest() || !this.state.submitted) return;
      this.set({ submitted: { ...this.state.submitted, page }, expanded: [], focus: null });
    } catch (error) {
      // The change did not happen: the selection goes back to the one the shown rows belong to,
      // so the dropdown, Sort by and the list agree, and the error says why.
      const shown = this.state.submitted?.page;
      if (latest())
        this.set({
          sourceError: errorMessage(error),
          ...(shown && { view: { scopes: shown.scopes, sort: shown.sort } }),
        });
    } finally {
      if (latest()) this.set({ pageLoading: false });
    }
  }

  async loadMore() {
    const id = this.active;
    const page = this.state.submitted?.page;
    if (!id || !page?.nextCursor || this.state.pageLoading) return;
    const turn = this.viewTurn;
    // A change of the selected types or sort retires this read; its rows belong to the old list.
    const latest = () => this.active === id && this.viewTurn === turn;
    this.set({ pageLoading: true });
    try {
      const next = await this.ports.api.searchProjectsPage({
        requestId: id,
        databaseEpoch: this.ports.databaseEpoch,
        scopes: page.scopes,
        sort: page.sort,
        cursor: page.nextCursor,
      });
      const current = this.state.submitted;
      if (!latest() || !current?.page) return;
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
      if (latest()) this.set({ sourceError: errorMessage(error) });
    } finally {
      if (latest()) this.set({ pageLoading: false });
    }
  }

  /**
   * Help and memories navigate locally, as page entries; project sources open through the backend
   * as tabs.
   */
  async open(source: ProjectSearchSource, how?: TabIntent) {
    this.set({ notice: "" });
    const destination = searchDestination(source);
    if (destination?.type === "page") return this.ports.openPage?.(destination.page);
    if (destination?.type === "settings") return this.ports.openSettings?.(destination.section);
    const id = this.active;
    if (!destination || !id) return;
    // A second click can arrive while the backend is still resolving the first.
    // Upgrade only that source, without opening it twice or keeping the old chat.
    if (this.opening) {
      if (this.opening.sourceId === source.id && how) this.opening.how = how;
      return;
    }
    const opening = { sourceId: source.id, how };
    this.opening = opening;
    this.set({ opening: true, sourceError: "" });
    try {
      const target = await this.ports.api.openSearchSource({
        requestId: id,
        databaseEpoch: this.ports.databaseEpoch,
        sourceId: source.id,
      });
      if (this.active !== id || !target) return;
      this.ports.onOpen(target, opening.how);
    } catch (error) {
      if (this.active === id) this.set({ sourceError: errorMessage(error) });
    } finally {
      if (this.opening === opening) {
        this.opening = undefined;
        this.set({ opening: false });
      }
    }
  }
}
