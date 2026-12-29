import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SEARCH_SCOPES,
  type ProjectSearchOpened,
  type ProjectSearchPage,
  type ProjectSearchResult,
  type ProjectSearchSource,
} from "../bridge/index.js";
import {
  emptyResultsMessage,
  resultLink,
  resultTypeOptions,
  SearchResultsView,
  SearchView,
} from "./search-page.js";
import {
  initialSearchState,
  noProviderOverview,
  type SearchApi,
  SearchSession,
  type SearchState,
} from "./search-session.js";

const project = { id: "p", name: "app", path: "/app" };
const message = (id: string, extra: Partial<ProjectSearchSource> = {}): ProjectSearchSource => ({
  id,
  kind: "message",
  title: `Message / ${id}`,
  text: `the parser is fixed in ${id}`,
  at: "2026-01-01T00:00:00.000Z",
  project,
  runId: "run",
  ...extra,
});
const conversation: ProjectSearchResult = {
  ...message("m1"),
  conversation: {
    title: "Fix the parser",
    matchCount: 3,
    matches: [message("m1", { kind: "prompt" }), message("m2")],
  },
};
const help: ProjectSearchResult = {
  id: "h",
  kind: "help",
  title: "Search",
  text: "Search all projects",
  at: "",
  project: null,
  label: "Activity bar → Search",
  ref: "help:search",
};
const counts = {
  conversations: 1,
  memories: 0,
  files: 0,
  help: 1,
  projects: 0,
  thinking: 0,
};
const page = (extra: Partial<ProjectSearchPage> = {}): ProjectSearchPage => ({
  requestId: "",
  scopes: [...DEFAULT_SEARCH_SCOPES],
  sort: "relevance",
  results: [conversation, help],
  nextCursor: null,
  total: 2,
  counts,
  partial: false,
  warnings: [],
  ...extra,
});

function fakeApi(overrides: Partial<SearchApi> = {}) {
  const api = {
    searchProjects: vi.fn(async (request) =>
      page({ requestId: request.requestId, scopes: request.scopes, sort: request.sort }),
    ),
    searchProjectsPage: vi.fn(async (request) =>
      page({ requestId: request.requestId, scopes: request.scopes, sort: request.sort }),
    ),
    cancelProjectSearch: vi.fn(async () => {}),
    openSearchSource: vi.fn(
      async (request): Promise<ProjectSearchOpened | null> => ({
        revision: 1,
        projectId: "p",
        databaseEpoch: request.databaseEpoch,
        source: { ...message("m2"), project },
        conversation: true,
      }),
    ),
    summarizeSearch: vi.fn(async (request) => ({
      requestId: request.requestId,
      text: "Fixed [1].",
      sources: [message("m2")],
    })),
    cancelSearchSummary: vi.fn(async () => {}),
    ...overrides,
  } satisfies SearchApi;
  return api;
}

function create(api: SearchApi = fakeApi(), provider: string | null = "claude") {
  const states: SearchState[] = [];
  const onOpen = vi.fn();
  const openPage = vi.fn();
  const openSettings = vi.fn();
  const session = new SearchSession(
    { api, databaseEpoch: 3, provider: () => provider, onOpen, openPage, openSettings },
    (state) => states.push(state),
  );
  return { session, states, onOpen, openPage, openSettings };
}

describe("SearchSession", () => {
  it("keeps only the double-clicked result when its first click is still opening", async () => {
    const api = fakeApi();
    const { session, onOpen } = create(api);
    await session.submit("parser");
    const link = resultLink(false, (how) => void session.open(message("m2"), how));
    const first = session.open(message("m2"));
    expect(session.state.opening).toBe(true);
    link.onClick({ button: 0, detail: 2, metaKey: false, ctrlKey: false, preventDefault: vi.fn() });
    await first;
    expect(api.openSearchSource).toHaveBeenCalledOnce();
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p" }), "keep");
    const next = session.open(message("m1"));
    link.onClick({ button: 0, detail: 2, metaKey: false, ctrlKey: false, preventDefault: vi.fn() });
    await next;
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: "p" }), undefined);
  });

  it("submits, writes an overview, and a citation opens its source and marks its result", async () => {
    const api = fakeApi();
    const { session, onOpen } = create(api);
    await session.submit("  parser ");
    expect(api.searchProjects).toHaveBeenCalledWith(
      expect.objectContaining({
        query: "parser",
        scopes: ["conversations", "memories", "files", "help", "projects"],
        sort: "relevance",
        databaseEpoch: 3,
      }),
    );
    expect(session.state).toMatchObject({ expanded: [], focus: null });
    expect(session.state.overview).toMatchObject({ status: "complete", text: "Fixed [1]." });
    await session.showCitation(message("m2"));
    expect(session.state).toMatchObject({ expanded: ["m1"], focus: { id: "m1", seq: 1 } });
    expect(api.openSearchSource).toHaveBeenLastCalledWith(
      expect.objectContaining({ sourceId: "m2" }),
    );
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: "p" }), undefined);
    await session.showCitation(message("m2"));
    expect(session.state).toMatchObject({ expanded: ["m1"], focus: { id: "m1", seq: 2 } });
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: "p" }), undefined);
    await session.showCitation(message("elsewhere"));
    expect(api.openSearchSource).toHaveBeenLastCalledWith(
      expect.objectContaining({ sourceId: "elsewhere" }),
    );
    expect(onOpen).toHaveBeenCalledTimes(3);
    await session.submit("   ");
    expect(api.searchProjects).toHaveBeenCalledTimes(1);
  });

  it("expands and collapses results in place, and a new view collapses them", async () => {
    const { session } = create();
    await session.submit("parser");
    session.toggle("m1");
    session.toggle("h");
    expect(session.state.expanded).toEqual(["m1", "h"]);
    session.toggle("m1");
    expect(session.state.expanded).toEqual(["h"]);
    await session.changeView({ scopes: ["help"], sort: "relevance" });
    expect(session.state.expanded).toEqual([]);
    session.toggle("h");
    session.clear();
    expect(session.state.expanded).toEqual([]);
  });

  it("changes the selected types and sort without rescanning, and pages more results", async () => {
    const more = message("m9");
    const cursor = "00000000-0000-4000-8000-000000000000";
    const api = fakeApi({
      searchProjectsPage: vi.fn(async (request) =>
        request.cursor
          ? page({
              requestId: request.requestId,
              scopes: request.scopes,
              sort: request.sort,
              results: [help, more],
              nextCursor: null,
            })
          : page({
              requestId: request.requestId,
              scopes: request.scopes,
              sort: request.sort,
              nextCursor: cursor,
            }),
      ),
    });
    const { session } = create(api);
    // Before any search a change is kept for the first one, and reads nothing.
    await session.changeView({ scopes: ["thinking", "help"], sort: "relevance" });
    expect(api.searchProjectsPage).not.toHaveBeenCalled();
    // The selection is kept in list order, however it was checked.
    expect(session.state.view.scopes).toEqual(["help", "thinking"]);
    await session.submit("parser");
    // A new query keeps the selection and applies it.
    expect(api.searchProjects).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: "parser", scopes: ["help", "thinking"] }),
    );
    expect(session.state.view.scopes).toEqual(["help", "thinking"]);
    await session.changeView({ scopes: ["files", "conversations"], sort: "newest" });
    expect(api.searchProjects).toHaveBeenCalledTimes(1);
    expect(api.searchProjectsPage).toHaveBeenLastCalledWith({
      requestId: session.state.submitted?.requestId,
      databaseEpoch: 3,
      scopes: ["conversations", "files"],
      sort: "newest",
    });
    expect(session.state.submitted?.page).toMatchObject({
      scopes: ["conversations", "files"],
      sort: "newest",
    });
    expect(session.state.pageLoading).toBe(false);
    await session.loadMore();
    // More results reads the same selection and order from the page's cursor, and repeats no row.
    expect(api.searchProjectsPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ scopes: ["conversations", "files"], sort: "newest", cursor }),
    );
    expect(session.state.submitted?.page?.results.map((row) => row.id)).toEqual(["m1", "h", "m9"]);
    await session.loadMore();
    expect(api.searchProjectsPage).toHaveBeenCalledTimes(2);
    await session.submit("lexer");
    expect(api.searchProjects).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: "lexer", scopes: ["conversations", "files"] }),
    );
  });

  it("lets the selection change while a page read is in flight: the latest selection wins", async () => {
    const answers = new Map<string, (page: ProjectSearchPage) => void>();
    const api = fakeApi({
      searchProjectsPage: vi.fn(
        (request) =>
          new Promise<ProjectSearchPage>((resolve) => {
            answers.set(request.cursor ?? request.scopes.join(), resolve);
          }),
      ),
    });
    const { session } = create(api);
    await session.submit("parser");
    const answer = (key: string, extra: Partial<ProjectSearchPage>) =>
      answers.get(key)?.(page({ requestId: session.state.submitted?.requestId ?? "", ...extra }));
    const first = session.changeView({ scopes: ["files"], sort: "relevance" });
    expect(session.state.pageLoading).toBe(true);
    // A second change does not wait for the first read.
    const second = session.changeView({ scopes: ["files", "help"], sort: "relevance" });
    expect(api.searchProjectsPage).toHaveBeenCalledTimes(2);
    expect(session.state.view.scopes).toEqual(["files", "help"]);
    // The later answer arrives first; the earlier one is then dropped, and never ends the wait.
    answer("files,help", { scopes: ["files", "help"], results: [help] });
    await second;
    expect(session.state.pageLoading).toBe(false);
    answer("files", { scopes: ["files"], results: [] });
    await first;
    expect(session.state.submitted?.page).toMatchObject({
      scopes: ["files", "help"],
      results: [help],
    });
    expect(session.state.pageLoading).toBe(false);

    // The earlier answer arriving first is dropped too, and the wait lasts until the latest.
    const third = session.changeView({ scopes: ["memories"], sort: "relevance" });
    const fourth = session.changeView({ scopes: ["help"], sort: "relevance" });
    answer("memories", { scopes: ["memories"], results: [] });
    await third;
    expect(session.state.submitted?.page?.scopes).toEqual(["files", "help"]);
    expect(session.state.pageLoading).toBe(true);
    answer("help", { scopes: ["help"], results: [help] });
    await fourth;
    expect(session.state.submitted?.page?.scopes).toEqual(["help"]);
    expect(session.state.pageLoading).toBe(false);

    // A change retires More results in flight: its rows belong to the old list.
    const cursor = "00000000-0000-4000-8000-000000000000";
    const paged = session.changeView({ scopes: ["conversations"], sort: "relevance" });
    answer("conversations", { scopes: ["conversations"], nextCursor: cursor });
    await paged;
    const more = session.loadMore();
    const changed = session.changeView({ scopes: ["help"], sort: "relevance" });
    answer(cursor, { scopes: ["conversations"], results: [message("m9")] });
    await more;
    expect(session.state.pageLoading).toBe(true);
    answer("help", { scopes: ["help"], results: [help] });
    await changed;
    expect(session.state.submitted?.page?.results.map((row) => row.id)).toEqual(["h"]);
    expect(session.state.pageLoading).toBe(false);
  });

  it("shows no rows and reads nothing when no type is selected", async () => {
    const answers: ((page: ProjectSearchPage) => void)[] = [];
    const api = fakeApi({
      searchProjectsPage: vi.fn(
        () => new Promise<ProjectSearchPage>((resolve) => answers.push(resolve)),
      ),
    });
    const { session } = create(api);
    await session.submit("parser");
    session.toggle("m1");
    const pending = session.changeView({ scopes: ["files"], sort: "relevance" });
    await session.changeView({ scopes: [], sort: "relevance" });
    // No request for an empty selection, and the read in flight no longer counts.
    expect(api.searchProjectsPage).toHaveBeenCalledTimes(1);
    expect(session.state).toMatchObject({
      view: { scopes: [] },
      pageLoading: false,
      sourceError: "",
      expanded: [],
    });
    expect(session.state.submitted).toMatchObject({
      query: "parser",
      page: { scopes: [], results: [], total: 0, nextCursor: null, counts },
    });
    expect(session.state.submitted?.error).toBeUndefined();
    answers[0]?.(page({ scopes: ["files"] }));
    await pending;
    expect(session.state.submitted?.page).toMatchObject({ scopes: [], results: [] });
    // Checking a type again reads the submitted search; nothing is searched again.
    const again = session.changeView({ scopes: ["help"], sort: "relevance" });
    answers[1]?.(page({ scopes: ["help"], results: [help], total: 1 }));
    await again;
    expect(session.state.submitted?.page).toMatchObject({ scopes: ["help"], results: [help] });
    expect(api.searchProjects).toHaveBeenCalledTimes(1);
  });

  it("reports search, page and open failures where they happened", async () => {
    const failing = fakeApi({
      searchProjects: vi.fn(async () => {
        throw new Error("disk gone");
      }),
    });
    const first = create(failing);
    await first.session.submit("parser");
    expect(first.session.state.submitted).toMatchObject({
      error: expect.stringMatching(/disk gone/i),
      page: null,
    });

    const api = fakeApi({
      searchProjectsPage: vi.fn(async () => {
        throw new Error("expired");
      }),
      openSearchSource: vi.fn(async () => {
        throw new Error("moved");
      }),
      summarizeSearch: vi.fn(async () => {
        throw new Error("provider down");
      }),
    });
    const { session } = create(api);
    await session.submit("parser");
    expect(session.state.overview).toMatchObject({
      status: "error",
      error: expect.stringMatching(/provider down/i),
    });
    await session.changeView({ scopes: ["files"], sort: "relevance" });
    expect(session.state.sourceError).toMatch(/expired/i);
    await session.open(conversation);
    expect(session.state.sourceError).toMatch(/moved/i);
    expect(session.state.opening).toBe(false);
  });

  /** A session whose page reads each wait to be answered or failed, keyed "types/sort". */
  async function heldReads() {
    const answers = new Map<
      string,
      { resolve(page: ProjectSearchPage): void; reject(error: Error): void }
    >();
    const api = fakeApi({
      searchProjectsPage: vi.fn(
        (request) =>
          new Promise<ProjectSearchPage>((resolve, reject) => {
            answers.set(`${request.scopes.join()}/${request.sort}`, { resolve, reject });
          }),
      ),
    });
    const { session } = create(api);
    await session.submit("parser");
    const shown = { scopes: [...DEFAULT_SEARCH_SCOPES], sort: "relevance" };
    // The dropdown and Sort by describe the same selection as the rows, the total and More results.
    const agrees = (view: { scopes: string[]; sort: string }) => {
      expect(session.state.view).toEqual(view);
      expect(session.state.submitted?.page).toMatchObject(view);
    };
    return { session, answers, shown, agrees };
  }

  it("puts the selected types back to the shown rows' own when the latest read fails", async () => {
    const { session, answers, shown, agrees } = await heldReads();
    const types = session.changeView({ scopes: ["files"], sort: "relevance" });
    answers.get("files/relevance")?.reject(new Error("expired"));
    await types;
    agrees(shown);
    expect(session.state).toMatchObject({ sourceError: "Expired.", pageLoading: false });

    // Several changes in a row, the last fails: back to the shown rows, not to the change before.
    const one = session.changeView({ scopes: ["help"], sort: "relevance" });
    const two = session.changeView({ scopes: ["help", "files"], sort: "relevance" });
    answers.get("files,help/relevance")?.reject(new Error("expired"));
    await two;
    agrees(shown);
    answers.get("help/relevance")?.resolve(page({ scopes: ["help"], results: [help] }));
    await one;
    agrees(shown);
    expect(session.state.sourceError).toBe("Expired.");
  });

  it("puts Sort by back to the shown rows' order when the latest read fails", async () => {
    const { session, answers, shown, agrees } = await heldReads();
    const sorted = session.changeView({ scopes: [...DEFAULT_SEARCH_SCOPES], sort: "newest" });
    answers.get(`${DEFAULT_SEARCH_SCOPES.join()}/newest`)?.reject(new Error("expired"));
    await sorted;
    agrees(shown);
    expect(session.state).toMatchObject({ sourceError: "Expired.", pageLoading: false });
  });

  it("lets a stale failure undo no newer change, in flight or answered", async () => {
    const { session, answers, shown, agrees } = await heldReads();
    // The older read fails while the newer one is still in flight: the dropdown keeps the newer
    // selection, which the rows take on once its read answers.
    const pending = session.changeView({ scopes: ["files"], sort: "relevance" });
    const latest = session.changeView({ scopes: ["projects"], sort: "relevance" });
    answers.get("files/relevance")?.reject(new Error("expired"));
    await pending;
    expect(session.state.view).toEqual({ scopes: ["projects"], sort: "relevance" });
    expect(session.state.submitted?.page).toMatchObject(shown);
    expect(session.state).toMatchObject({ sourceError: "", pageLoading: true });
    answers.get("projects/relevance")?.resolve(page({ scopes: ["projects"], results: [] }));
    await latest;
    agrees({ scopes: ["projects"], sort: "relevance" });

    // The older read fails after the newer one succeeded.
    const older = session.changeView({ scopes: ["memories"], sort: "relevance" });
    const newer = session.changeView({ scopes: ["help"], sort: "newest" });
    answers
      .get("help/newest")
      ?.resolve(page({ scopes: ["help"], sort: "newest", results: [help] }));
    await newer;
    answers.get("memories/relevance")?.reject(new Error("expired"));
    await older;
    agrees({ scopes: ["help"], sort: "newest" });
    expect(session.state.submitted?.page?.results).toEqual([help]);
    expect(session.state).toMatchObject({ sourceError: "", pageLoading: false });
  });

  it("opens conversations through the backend, and says why a chat archived since cannot open", async () => {
    const archived = fakeApi({
      openSearchSource: vi.fn(async () =>
        Promise.reject(
          new Error("Could not open the chat. It is archived; restore it in Settings, Archive."),
        ),
      ),
    });
    const { session, onOpen } = create(archived);
    await session.submit("parser");
    await session.open(message("m2"));
    expect(archived.openSearchSource).toHaveBeenCalledWith(
      expect.objectContaining({ sourceId: "m2" }),
    );
    expect(onOpen).not.toHaveBeenCalled();
    expect(session.state.sourceError).toContain("restore it in Settings, Archive");
    expect(session.state.notice).toBe("");

    const open = create();
    await open.session.submit("parser");
    await open.session.open(conversation);
    expect(open.onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "p" }),
      undefined,
    );
  });

  it("opens help and memories locally", async () => {
    const api = fakeApi();
    const { session, openPage, openSettings } = create(api);
    await session.open({ ...help, ref: "help:search" });
    expect(openPage).toHaveBeenCalledWith("search");
    await session.open({ ...help, ref: "help:orchestration-permissions" });
    expect(openSettings).toHaveBeenCalledWith("auto-approve");
    await session.open({ ...help, kind: "memory", ref: "memory:1" });
    expect(openPage).toHaveBeenCalledWith("memories");
    await session.open({ ...help, ref: "help:page-navigation" });
    expect(api.openSearchSource).not.toHaveBeenCalled();
  });

  it("explains a missing provider, retires overviews on provider change and clears", async () => {
    const api = fakeApi();
    const { session } = create(api, null);
    await session.overview();
    expect(api.summarizeSearch).not.toHaveBeenCalled();
    await session.submit("parser");
    expect(session.state.overview).toEqual({ status: "error", error: noProviderOverview });
    session.providerChanged();
    expect(session.state.overview).toBeNull();
    session.clear();
    expect(session.state).toMatchObject({ submitted: null, focus: null, overview: null });
    expect(api.cancelProjectSearch).toHaveBeenCalled();
  });

  it("retires an overview that is written or still being written when the provider changes", async () => {
    const written = create();
    await written.session.submit("parser");
    expect(written.session.state.overview).toMatchObject({ status: "complete" });
    written.session.providerChanged();
    expect(written.session.state.overview).toBeNull();

    type Summary = Awaited<ReturnType<SearchApi["summarizeSearch"]>>;
    let answer: (value: Summary) => void = () => {};
    const api = fakeApi({
      summarizeSearch: vi.fn(
        (request) =>
          new Promise<Summary>((resolve) => {
            answer = (value) => resolve({ ...value, requestId: request.requestId });
          }),
      ),
    });
    const { session } = create(api);
    const submitted = session.submit("parser");
    await vi.waitFor(() => expect(session.state.overview).toEqual({ status: "generating" }));
    const requestId = vi.mocked(api.summarizeSearch).mock.calls[0]?.[0].requestId;
    session.providerChanged();
    expect(session.state.overview).toBeNull();
    expect(api.cancelSearchSummary).toHaveBeenCalledWith(requestId);
    // The retired overview's late answer does not come back.
    answer({ requestId: "", text: "Too late [1].", sources: [message("m2")] });
    await submitted;
    expect(session.state.overview).toBeNull();
  });

  it("emits nothing for a provider change when there is no overview to retire", () => {
    const { session, states } = create();
    session.providerChanged();
    expect(states).toEqual([]);
    expect(session.state).toBe(initialSearchState);
  });

  it("drops answers for a retired submission", async () => {
    let release: (value: ProjectSearchPage) => void = () => {};
    const api = fakeApi({
      searchProjects: vi.fn(
        (request) =>
          new Promise<ProjectSearchPage>((resolve) => {
            release = (value) => resolve({ ...value, requestId: request.requestId });
          }),
      ),
    });
    const { session } = create(api);
    const pending = session.submit("parser");
    session.clear();
    release(page());
    await pending;
    expect(session.state.submitted).toBeNull();
  });
});

describe("SearchResultsView", () => {
  const noop = {
    overview: async () => {},
    showCitation: async () => {},
    clear: () => {},
    open: async () => {},
    toggle: () => {},
    loadMore: async () => {},
  };
  const render = (state: Partial<SearchState>) =>
    renderToStaticMarkup(
      <SearchResultsView
        state={{ ...initialSearchState, ...state }}
        session={noop}
        onProviders={() => {}}
      />,
    );
  const submitted = { requestId: "r", query: "parser", page: page() };

  it("renders nothing before a search is submitted or after a search error", () => {
    expect(render({})).toBe("");
    expect(render({ submitted: { ...submitted, page: null, error: "Could not search." } })).toBe(
      "",
    );
  });

  it("renders one column of results with site-link matches and inline citations", () => {
    const markup = render({
      submitted: { ...submitted, page: page({ nextCursor: "c" }) },
      expanded: ["m1"],
      focus: { id: "m1", seq: 1 },
      overview: {
        status: "complete",
        text: `It was fixed [1] and [9]. ${"More detail. ".repeat(50)}`,
        sources: [message("m2"), { ...message("x"), project: null }],
      },
      notice: "Search stopped.",
    });
    expect(markup).toContain("2 results");
    expect(markup).toContain("Conversation › app");
    expect(markup).toContain("Fix the parser");
    expect(markup).toContain("1 more match in this conversation.");
    expect(markup).toContain("Show less");
    expect(markup).toContain('data-focused="true"');
    expect(markup).toContain("Source 1: Message / m2 (app)");
    expect(markup).toMatch(/<a[^>]*href="#search-result-0"[^>]*>\[1\]<\/a>/);
    expect(markup).toContain('id="search-result-0"');
    expect(markup).toContain("[9]");
    expect(markup).toContain('data-clamped="true"');
    expect(markup).toContain("More results");
    expect(markup).toContain("Search stopped.");
    expect(markup).toContain("<mark>parser</mark>");
    expect(markup).not.toContain("overflow");
  });

  it("collapses long text to snippets with Show more", () => {
    const long = `${"Intro words. ".repeat(40)}the parser broke here. ${"Tail words. ".repeat(40)}`;
    const file: ProjectSearchResult = {
      ...message("f"),
      kind: "file",
      title: "README.md",
      path: "docs/README.md",
      text: long,
    };
    const chat: ProjectSearchResult = {
      ...conversation,
      id: "c",
      conversation: {
        title: "Long chat",
        matchCount: 3,
        matches: [message("a"), message("b"), message("c")],
      },
    };
    const results = [file, chat];
    const collapsed = render({
      submitted: {
        ...submitted,
        page: page({ results, partial: true, warnings: ["Code60 Live: unreadable"] }),
      },
    });
    expect(collapsed).toContain("Show more");
    expect(collapsed).toContain("Show all 3 matches");
    // Partial warnings are omitted; only the result count is shown, below the overview/loader.
    expect(collapsed).toContain('<p role="status">2 results</p>');
    expect(collapsed).not.toContain("some sources could not be searched");
    expect(collapsed).not.toContain("Some sources could not be searched");
    expect(collapsed).not.toContain("search-warnings");
    expect(collapsed.indexOf("search-overview")).toBeLessThan(collapsed.indexOf("search-stats"));
    expect(collapsed).not.toContain("docs/README.md");
    const open = render({
      submitted: { ...submitted, page: page({ results }) },
      expanded: ["f"],
    });
    expect(open).toContain("docs/README.md");
    expect(open).toContain('data-full="true"');
    // While searching, the spinner holds the exact same overview box so results arriving below it
    // never displace the loading indicator.
    const searching = render({ submitted: { requestId: "r", query: "parser", page: null } });
    expect(searching).toMatch(/class="search-overview-pending"><div class="piston-loading"/);
    expect(searching).toContain("Searching…");
    expect(searching).not.toContain("search-stats");
  });

  it("renders help with its destination and overview states", () => {
    const helpMarkup = render({
      submitted: { ...submitted, page: page({ nextCursor: "c" }) },
      overview: { status: "generating" },
      pageLoading: true,
    });
    expect(helpMarkup).toContain("Help › Activity bar → Search");
    expect(helpMarkup).toContain("Writing an overview");
    // The overview being written holds a clamped overview's box, so the results stay put.
    expect(helpMarkup).toMatch(/class="search-overview-pending"><div class="piston-loading"/);
    expect(helpMarkup).toContain("Loading…");
    expect(
      render({ submitted, overview: { status: "error", error: noProviderOverview } }),
    ).toContain("Open Providers");
    expect(render({ submitted })).toContain("Overview unavailable.");
    expect(render({ submitted })).toContain("Retry overview");
  });

  it("explains an empty selection, empty selected types and empty searches", () => {
    const none = Object.fromEntries(Object.keys(counts).map((key) => [key, 0])) as typeof counts;
    const elsewhere = render({
      submitted: { ...submitted, page: page({ results: [], total: 0, scopes: ["files"] }) },
    });
    expect(elsewhere).toContain("No matches in the selected types. Try another type.");
    expect(elsewhere).toContain("Clear search");
    const nowhere = render({
      submitted: { ...submitted, page: page({ results: [], total: 0, counts: none }) },
    });
    expect(nowhere).toContain("Nothing matches “parser”. Try fewer or different words.");
    // Nothing selected is a state, not a failure: one message, no rows, no error notice.
    const unselected = render({
      view: { scopes: [], sort: "relevance" },
      submitted: { ...submitted, page: page({ results: [], total: 0, scopes: [] }) },
    });
    expect(unselected).toContain('<p role="status">Select at least one result type.</p>');
    expect(unselected).not.toContain("search-result-title");
    expect(unselected).not.toContain("Try another type");
    expect(unselected).not.toContain("Clear search");
    expect(unselected).not.toMatch(/error|Could not/i);
    expect(emptyResultsMessage({ scopes: [], counts: none }, "parser")).toBe(
      "Select at least one result type.",
    );
  });

  it("shows several selected types as one list, each row naming its type", () => {
    const markup = render({
      submitted: {
        ...submitted,
        page: page({ scopes: ["conversations", "help", "thinking"] }),
      },
    });
    expect(markup.match(/<ol /g)).toHaveLength(1);
    expect(markup.match(/class="search-result"/g)).toHaveLength(2);
    expect(markup).toContain(">Conversation › app<");
    expect(markup).toContain(">Help › Activity bar → Search<");
    expect(markup).toContain('<p role="status">2 results</p>');
  });
});

describe("SearchView", () => {
  const view = () =>
    renderToStaticMarkup(
      <SearchView
        api={fakeApi()}
        provider="claude"
        database="/db.sqlite"
        databaseEpoch={1}
        hasProjects
        onProjects={() => {}}
        onOpen={() => {}}
      />,
    );

  it("renders the query and one closed Result type dropdown before any search", () => {
    const markup = view();
    expect(markup).toContain("Search conversations, memories, files and help");
    expect(markup).not.toContain("Best match");
    // No row of result-type buttons or tabs is left.
    expect(markup).not.toContain("search-scope");
    expect(markup).not.toContain("aria-pressed");
    expect(markup).not.toContain('role="tab"');
    expect(markup).not.toContain(">All<");
    // One dropdown, after the query field in the page's order, named Result type and closed.
    expect(markup.match(/role="combobox"/g)).toHaveLength(1);
    expect(markup.indexOf('role="combobox"')).toBeGreaterThan(markup.indexOf("Query"));
    const trigger = markup.match(/<button[^>]*role="combobox"[^>]*>/)?.[0] ?? "";
    expect(trigger).toContain('aria-expanded="false"');
    expect(trigger).toContain('aria-haspopup="listbox"');
    expect(trigger).not.toContain("disabled");
    const labelId = trigger.match(/aria-labelledby="([^"]+)"/)?.[1];
    expect(markup).toMatch(new RegExp(`<label[^>]*id="${labelId}"[^>]*>Result type`));
    expect(markup).toMatch(/class="cds--list-box__label"[^>]*>Result type</);
    // Closed, it shows how many types are selected (the five default ones) and no entries.
    expect(markup).toMatch(/class="cds--tag__label" title="5">5</);
    expect(markup).not.toContain('role="option"');
    for (const label of ["Conversations", "Memories", "Files", "Projects", "Thinking"])
      expect(markup).not.toContain(`>${label}<`);
  });

  it("lists six types in order, with counts only once a search has results", () => {
    const before = resultTypeOptions(undefined);
    expect(before.map((option) => option.label)).toEqual([
      "Conversations",
      "Memories",
      "Files",
      "Help",
      "Projects",
      "Thinking",
    ]);
    expect(before.every((option) => !("detail" in option) && !("name" in option))).toBe(true);
    const after = resultTypeOptions({ ...counts, memories: 12 });
    expect(after.map((option) => option.id)).toEqual(before.map((option) => option.id));
    expect(after.map((option) => option.detail)).toEqual(["1", "12", "0", "1", "0", "0"]);
    // A screen reader hears each entry's name with its count.
    expect(after.map((option) => option.name)).toEqual([
      "Conversations, 1 result",
      "Memories, 12 results",
      "Files, 0 results",
      "Help, 1 result",
      "Projects, 0 results",
      "Thinking, 0 results",
    ]);
  });

  it("is a Primary Sidebar view: a labelled region with no page title of its own", () => {
    const markup = renderToStaticMarkup(
      <SearchView
        api={fakeApi()}
        provider="claude"
        database="/db.sqlite"
        databaseEpoch={1}
        hasProjects
        onProjects={() => {}}
        onOpen={() => {}}
      />,
    );
    expect(markup).toMatch(/^<aside[^>]*id="search-view"[^>]*aria-label="Search"/);
    expect(markup).not.toContain("<main");
    expect(markup).not.toContain("page-breadcrumbs");
  });

  it("asks for a database or a project first", () => {
    const props = {
      api: fakeApi(),
      provider: null,
      databaseEpoch: 1,
      onProjects: () => {},
      onOpen: () => {},
    };
    expect(
      renderToStaticMarkup(<SearchView {...props} database={null} hasProjects={false} />),
    ).toContain("Connect to a database to search.");
    expect(
      renderToStaticMarkup(<SearchView {...props} database="/db.sqlite" hasProjects={false} />),
    ).toContain("No projects in this database");
  });
});

describe("a result's link", () => {
  const click = (extra: Partial<MouseEvent> = {}) =>
    ({ button: 0, preventDefault: vi.fn(), ...extra }) as never;

  it("opens a project source as a tab on click or middle-click", () => {
    const open = vi.fn();
    const link = resultLink(false, open);
    expect(link).not.toHaveProperty("data-page-tab-choice");
    const plain = click();
    link.onClick(plain);
    expect(open).toHaveBeenCalledTimes(1);
    expect((plain as unknown as MouseEvent).preventDefault).toHaveBeenCalled();
    const middle = click({ button: 1 });
    link.onAuxClick?.(middle);
    expect(open).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenLastCalledWith("new");
    link.onClick(click({ ctrlKey: true }));
    expect(open).toHaveBeenLastCalledWith("new");
    link.onClick(click({ metaKey: true }));
    expect(open).toHaveBeenLastCalledWith("new");
    expect((middle as unknown as MouseEvent).preventDefault).toHaveBeenCalled();
    link.onAuxClick?.(click({ button: 2 }));
    expect(open).toHaveBeenCalledTimes(4);
  });

  it("leaves a page destination to the Main Tab Area, as every page entry does", () => {
    const open = vi.fn();
    const link = resultLink(true, open);
    expect(link["data-page-tab-choice"]).toBe("");
    expect(link.onAuxClick).toBeUndefined();
    link.onClick(click());
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("marks only page destinations as page entries in the results", () => {
    const markup = renderToStaticMarkup(
      <SearchResultsView
        state={{
          ...initialSearchState,
          submitted: { requestId: "r", query: "parser", page: page() },
        }}
        session={{
          overview: async () => {},
          showCitation: async () => {},
          clear: () => {},
          open: async () => {},
          toggle: () => {},
          loadMore: async () => {},
        }}
      />,
    );
    // The help result opens the Search view's own page entry; the conversation opens a chat tab.
    expect(markup.match(/data-page-tab-choice=""/g)).toHaveLength(1);
  });
});
