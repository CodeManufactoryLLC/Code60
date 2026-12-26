import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type {
  ProjectSearchOpened,
  ProjectSearchPage,
  ProjectSearchResult,
  ProjectSearchSource,
} from "../bridge/index.js";
import { clickIntent, resultLink, SearchResultsView, SearchView } from "./search-page.js";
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
  all: 2,
  conversations: 1,
  memories: 0,
  files: 0,
  help: 1,
  projects: 0,
  thinking: 0,
};
const page = (extra: Partial<ProjectSearchPage> = {}): ProjectSearchPage => ({
  requestId: "",
  scope: "all",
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
    searchProjects: vi.fn(async (request) => page({ requestId: request.requestId })),
    searchProjectsPage: vi.fn(async (request) =>
      page({ requestId: request.requestId, scope: request.scope, sort: request.sort }),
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
  it("submits, writes an overview, and a citation opens its source and marks its result", async () => {
    const api = fakeApi();
    const { session, onOpen } = create(api);
    await session.submit("  parser ");
    expect(api.searchProjects).toHaveBeenCalledWith(
      expect.objectContaining({
        query: "parser",
        scope: "all",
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
    await session.showCitation(message("m2"), "new");
    expect(session.state).toMatchObject({ expanded: ["m1"], focus: { id: "m1", seq: 2 } });
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: "p" }), "new");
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
    await session.changeView({ scope: "help", sort: "relevance" });
    expect(session.state.expanded).toEqual([]);
    session.toggle("h");
    session.clear();
    expect(session.state.expanded).toEqual([]);
  });

  it("changes scope and sort without rescanning, and pages more results", async () => {
    const more = message("m9");
    const api = fakeApi({
      searchProjectsPage: vi.fn(async (request) =>
        request.cursor
          ? page({ requestId: request.requestId, results: [help, more], nextCursor: null })
          : page({
              requestId: request.requestId,
              scope: request.scope,
              sort: request.sort,
              nextCursor: "00000000-0000-4000-8000-000000000000",
            }),
      ),
    });
    const { session } = create(api);
    await session.changeView({ scope: "help", sort: "relevance" });
    expect(api.searchProjectsPage).not.toHaveBeenCalled();
    expect(session.state.view.scope).toBe("help");
    await session.submit("parser");
    await session.changeView({ scope: "conversations", sort: "newest" });
    expect(api.searchProjects).toHaveBeenCalledTimes(1);
    expect(session.state.submitted?.page).toMatchObject({ scope: "conversations", sort: "newest" });
    expect(session.state.pageLoading).toBe(false);
    await session.loadMore();
    expect(session.state.submitted?.page?.results.map((row) => row.id)).toEqual(["m1", "h", "m9"]);
    await session.loadMore();
    expect(api.searchProjectsPage).toHaveBeenCalledTimes(2);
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
    await session.changeView({ scope: "files", sort: "relevance" });
    expect(session.state.sourceError).toMatch(/expired/i);
    await session.open(conversation);
    expect(session.state.sourceError).toMatch(/moved/i);
    expect(session.state.opening).toBe(false);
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

  it("says how a result's tab opens, and keeps the tab a double-click asked for", async () => {
    let answer: (() => void) | undefined;
    const target: ProjectSearchOpened = {
      revision: 1,
      projectId: "p",
      databaseEpoch: 3,
      source: { ...message("m2"), project },
      conversation: true,
    };
    const api = fakeApi({
      openSearchSource: vi.fn(
        () =>
          new Promise<ProjectSearchOpened | null>((resolve) => {
            answer = () => resolve(target);
          }),
      ),
    });
    const keep = vi.fn();
    const onOpen = vi.fn();
    const session = new SearchSession({
      api,
      databaseEpoch: 3,
      provider: () => null,
      onOpen,
      keep,
    });
    await session.submit("parser");
    // A plain click opens the preview tab; the double-click that follows keeps it, though the
    // backend has not answered yet.
    const opening = session.open(conversation);
    session.keep();
    expect(keep).not.toHaveBeenCalled();
    answer?.();
    await opening;
    expect(onOpen).toHaveBeenCalledWith(target, "keep");
    // Once it opened, a double-click keeps the tab on show.
    session.keep();
    expect(keep).toHaveBeenCalledTimes(1);
    // A Ctrl, Command or middle click opens a new kept tab.
    const next = session.open(conversation, "new");
    answer?.();
    await next;
    expect(onOpen).toHaveBeenLastCalledWith(target, "new");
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
    keep: () => {},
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

  it("renders nothing before results arrive", () => {
    expect(render({})).toBe("");
    expect(render({ submitted: { ...submitted, page: null } })).toBe("");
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
      submitted: { ...submitted, page: page({ results, partial: true }) },
    });
    expect(collapsed).toContain("Show more");
    expect(collapsed).toContain("Show all 3 matches");
    expect(collapsed).toContain("(some sources could not be searched)");
    expect(collapsed).not.toContain("docs/README.md");
    const open = render({
      submitted: { ...submitted, page: page({ results }) },
      expanded: ["f"],
    });
    expect(open).toContain("docs/README.md");
    expect(open).toContain('data-full="true"');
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
    expect(helpMarkup).toMatch(/class="search-overview-pending"><div[^>]*cds--inline-loading/);
    expect(helpMarkup).toContain("Loading…");
    expect(
      render({ submitted, overview: { status: "error", error: noProviderOverview } }),
    ).toContain("Open Providers");
    expect(render({ submitted })).toContain("Overview unavailable.");
    expect(render({ submitted })).toContain("Retry overview");
  });

  it("explains empty scopes and empty searches", () => {
    expect(
      render({
        submitted: { ...submitted, page: page({ results: [], total: 0, scope: "files" }) },
      }),
    ).toContain("No files match. Try another type.");
    expect(
      render({
        submitted: {
          ...submitted,
          page: page({
            results: [],
            total: 0,
            counts: Object.fromEntries(Object.keys(counts).map((key) => [key, 0])) as typeof counts,
          }),
        },
      }),
    ).toContain("Nothing matches “parser”.");
  });
});

describe("SearchView", () => {
  it("renders the query and result-type tabs before any search", () => {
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
    expect(markup).toContain("Search conversations, memories, files and help");
    for (const label of [
      "All",
      "Conversations",
      "Memories",
      "Files",
      "Help",
      "Projects",
      "Thinking",
    ])
      expect(markup).toContain(`>${label}<`);
    expect(markup).toContain('aria-pressed="true"');
    expect(markup).not.toContain("Best match");
    // Each tab holds a hidden count until the counts arrive, so the tabs never widen.
    expect(
      markup.match(/class="search-scope-count" data-pending="true" aria-hidden="true">0</g),
    ).toHaveLength(7);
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
    ({ button: 0, metaKey: false, ctrlKey: false, preventDefault: vi.fn(), ...extra }) as never;

  it("asks for a new kept tab on a Ctrl, Command or middle click, and the preview tab otherwise", () => {
    expect(clickIntent(click())).toBeUndefined();
    expect(clickIntent(click({ ctrlKey: true }))).toBe("new");
    expect(clickIntent(click({ metaKey: true }))).toBe("new");
    expect(clickIntent(click({ button: 1 }))).toBe("new");
  });

  it("opens a project source as a tab: plain, kept by a double-click, or new", () => {
    const open = vi.fn();
    const keep = vi.fn();
    const link = resultLink(false, open, keep);
    expect(link).not.toHaveProperty("data-page-tab-choice");
    const plain = click();
    link.onClick(plain);
    expect(open).toHaveBeenLastCalledWith(undefined);
    expect((plain as unknown as MouseEvent).preventDefault).toHaveBeenCalled();
    link.onClick(click({ metaKey: true }));
    expect(open).toHaveBeenLastCalledWith("new");
    link.onDoubleClick?.();
    expect(keep).toHaveBeenCalledTimes(1);
    const middle = click({ button: 1 });
    link.onAuxClick?.(middle);
    expect(open).toHaveBeenLastCalledWith("new");
    expect((middle as unknown as MouseEvent).preventDefault).toHaveBeenCalled();
    link.onAuxClick?.(click({ button: 2 }));
    expect(open).toHaveBeenCalledTimes(3);
  });

  it("leaves a page destination to the Main Tab Area, as every page entry does", () => {
    const open = vi.fn();
    const link = resultLink(true, open, vi.fn());
    expect(link["data-page-tab-choice"]).toBe("");
    expect(link.onAuxClick).toBeUndefined();
    expect(link.onDoubleClick).toBeUndefined();
    link.onClick(click({ ctrlKey: true }));
    expect(open).toHaveBeenCalledWith(undefined);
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
          keep: () => {},
          toggle: () => {},
          loadMore: async () => {},
        }}
      />,
    );
    // The help result opens the Search view's own page entry; the conversation opens a chat tab.
    expect(markup.match(/data-page-tab-choice=""/g)).toHaveLength(1);
  });
});
