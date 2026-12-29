import type { EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { SearchState } from "./search-session.js";

// Issue #1087: Search's first frame after a change is its final one. The hooks are stubbed so a
// test can see what holds before any effect runs, and which effects run before paint.
const hooks = vi.hoisted(() => ({
  clamp: undefined as unknown,
  layout: [] as EffectCallback[],
  effects: [] as EffectCallback[],
  scrolled: [] as unknown[],
  focused: 0,
  // The Search view's own state, which starts undefined, for a test that needs one.
  search: undefined as unknown,
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: (value: unknown) => {
      if (value === undefined && hooks.search !== undefined) return [hooks.search, vi.fn()];
      // The results view's clamp holds what the person last opened, for a new overview.
      if (hooks.clamp !== undefined && (value === false || value === null)) {
        const held = hooks.clamp;
        hooks.clamp = undefined;
        return [held, vi.fn()];
      }
      return [typeof value === "function" ? value() : value, vi.fn()];
    },
    useRef: (value: unknown) => ({
      current:
        value === null
          ? {
              scrollTo: (options: unknown) => hooks.scrolled.push(options),
              querySelector: () => null,
              focus: () => {
                hooks.focused += 1;
              },
            }
          : value,
    }),
    useLayoutEffect: (effect: EffectCallback) => {
      hooks.layout.push(effect);
    },
    useEffect: (effect: EffectCallback) => {
      hooks.effects.push(effect);
    },
    // Components can be called as plain functions, outside a render, to reach their handlers.
    useMemo: (create: () => unknown) => create(),
    useContext: (context: { _currentValue: unknown }) => context._currentValue,
  };
});

const { createFocusRequest, SearchResultsView, SearchView } = await import("./search-page.js");
const { initialSearchState } = await import("./search-session.js");

afterEach(() => {
  hooks.clamp = undefined;
  hooks.layout = [];
  hooks.effects = [];
  hooks.scrolled = [];
  hooks.focused = 0;
  hooks.search = undefined;
});

const counts = {
  conversations: 0,
  memories: 0,
  files: 1,
  help: 0,
  projects: 0,
  thinking: 0,
};
const state = (text: string): SearchState => ({
  ...initialSearchState,
  submitted: {
    requestId: "r",
    query: "cedar",
    page: {
      requestId: "r",
      scopes: ["conversations", "memories", "files", "help", "projects"],
      sort: "relevance",
      results: [],
      nextCursor: null,
      total: 0,
      counts,
      partial: false,
      warnings: [],
    },
  },
  overview: { status: "complete", text, sources: [] },
});
const session = {
  overview: async () => {},
  showCitation: async () => {},
  clear: () => {},
  open: async () => {},
  keep: () => {},
  toggle: () => {},
  loadMore: async () => {},
};

it("shows a new overview clamped in its first frame, though the last one was open", () => {
  const previous = state("Earlier. ".repeat(80)).overview;
  hooks.clamp = previous;
  const markup = renderToStaticMarkup(
    <SearchResultsView state={state("Cedar. ".repeat(80))} session={session} />,
  );
  expect(markup).toContain("Show more");
  expect(markup).not.toContain("Show less");
});

it("keeps the overview the person opened open", () => {
  const shown = state("Cedar. ".repeat(80));
  hooks.clamp = shown.overview;
  const markup = renderToStaticMarkup(<SearchResultsView state={shown} session={session} />);
  expect(markup).toContain("Show less");
});

it("moves a new page of results to the top before it paints", () => {
  renderToStaticMarkup(
    <SearchView
      api={{} as never}
      provider="claude"
      database="/db.sqlite"
      databaseEpoch={1}
      hasProjects
      onProjects={() => {}}
      onOpen={() => {}}
    />,
  );
  for (const effect of hooks.layout) effect();
  expect(hooks.scrolled).toContainEqual({ top: 0 });
});

it("focuses the query field each time Search is asked for, once it has mounted", () => {
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => run());
  const focus = createFocusRequest();
  // Asked before the view mounts: the ask waits for it.
  focus.ask();
  renderToStaticMarkup(
    <SearchView
      api={{ cancelProjectSearch: async () => {}, cancelSearchSummary: async () => {} } as never}
      provider="claude"
      database="/db.sqlite"
      databaseEpoch={1}
      hasProjects
      onProjects={() => {}}
      onOpen={() => {}}
      focus={focus}
    />,
  );
  expect(hooks.focused).toBe(0);
  const cleanups = hooks.effects.map((effect) => effect());
  expect(hooks.focused).toBe(1);
  focus.ask();
  expect(hooks.focused).toBe(2);
  // Unmounted, it stops listening; the next ask waits for the next mount.
  for (const cleanup of cleanups) if (typeof cleanup === "function") cleanup();
  focus.ask();
  expect(hooks.focused).toBe(2);
  vi.unstubAllGlobals();
});

type Node = { type: unknown; props: Record<string, unknown> & { children?: unknown } };
const ownComponents = new Set(["SearchResultsView", "SearchResultItem", "MatchText", "Highlight"]);
/** Every element in the tree, calling this file's own components to reach what they render. */
function elements(node: unknown): Node[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as Node;
  if (typeof element.type === "function" && ownComponents.has(element.type.name))
    return [element, ...elements((element.type as (props: unknown) => unknown)(element.props))];
  return [
    element,
    ...elements(element.props.children),
    ...(element.props.tools ? elements(element.props.tools) : []),
  ];
}
/** Calls a handler prop of an element the tree must hold. */
function call(node: Node | undefined, name: string, ...args: unknown[]) {
  const handler = node?.props[name];
  if (typeof handler !== "function") throw new Error(`no ${name}`);
  return handler(...args);
}
const event = (extra: Partial<MouseEvent> = {}) =>
  ({ button: 0, metaKey: false, ctrlKey: false, preventDefault: () => {}, ...extra }) as never;

const source = {
  id: "m1",
  kind: "message",
  title: "Message / m1",
  text: "cedar is fixed",
  at: "",
  project: { id: "p", name: "app", path: "/app" },
  runId: "run",
} as const;

it("opens a result or a citation as a tab", () => {
  const spy = {
    ...session,
    open: vi.fn(async () => {}),
    showCitation: vi.fn(async () => {}),
  };
  const shown = state("Fixed [1].");
  const page = shown.submitted?.page;
  if (!page) throw new Error("no page");
  const tree = elements(
    SearchResultsView({
      state: {
        ...shown,
        submitted: { ...shown, ...shown.submitted, page: { ...page, results: [source] } } as never,
        overview: { status: "complete", text: "Fixed [1].", sources: [source] },
      },
      session: spy,
    }),
  );
  const title = tree.find((node) => node.props.className === "search-link");
  call(title, "onClick", event());
  expect(spy.open).toHaveBeenCalledWith(source, undefined);
  const citation = tree.find((node) => node.props.className === "search-citation");
  call(citation, "onClick", event());
  expect(spy.showCitation).toHaveBeenCalledWith(source, undefined);
  call(title, "onClick", event({ detail: 2 }));
  expect(spy.open).toHaveBeenLastCalledWith(source, "keep");
  call(citation, "onClick", event({ detail: 2 }));
  expect(spy.showCitation).toHaveBeenLastCalledWith(source, "keep");
});

it("hands its session's opens to the app, and sorts the submitted search", async () => {
  const target = { projectId: "p", revision: 1, databaseEpoch: 1 };
  const api = {
    searchProjects: vi.fn(async (request: { requestId: string }) => ({
      ...state("").submitted?.page,
      requestId: request.requestId,
      results: [source],
    })),
    searchProjectsPage: vi.fn(async (request: { requestId: string }) => ({
      ...state("").submitted?.page,
      requestId: request.requestId,
      sort: "newest",
    })),
    openSearchSource: vi.fn(async () => target),
    summarizeSearch: vi.fn(async () => Promise.reject(new Error("offline"))),
    cancelProjectSearch: vi.fn(async () => {}),
    cancelSearchSummary: vi.fn(async () => {}),
  };
  const onOpen = vi.fn();
  const tree = elements(
    SearchView({
      api: api as never,
      provider: "claude",
      database: "/db.sqlite",
      databaseEpoch: 1,
      hasProjects: true,
      onProjects: () => {},
      onOpen,
    }),
  );
  const results = tree.find((node) => node.type === SearchResultsView);
  const live = results?.props.session as import("./search-session.js").SearchSession;
  await live.submit("cedar");
  await live.open(source);
  expect(onOpen).toHaveBeenCalledWith(target, undefined);
  const sort = elements(results?.props.tools).find((node) => node.props.labelText === "Sort by");
  call(sort, "onChange", { target: { value: "newest" } });
  await vi.waitFor(() =>
    expect(api.searchProjectsPage).toHaveBeenCalledWith(
      expect.objectContaining({ sort: "newest" }),
    ),
  );
  // The Result type dropdown reads the submitted search again with the new selection.
  const types = tree.find((node) => node.props.label === "Result type");
  expect(types?.props).toMatchObject({
    selected: ["conversations", "memories", "files", "help", "projects"],
    disabled: false,
  });
  call(types, "onChange", ["help", "thinking"]);
  await vi.waitFor(() =>
    expect(api.searchProjectsPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ scopes: ["help", "thinking"] }),
    ),
  );
  expect(api.searchProjects).toHaveBeenCalledTimes(1);
});

const searchView = () =>
  elements(
    SearchView({
      api: {} as never,
      provider: "claude",
      database: "/db.sqlite",
      databaseEpoch: 1,
      hasProjects: true,
      onProjects: () => {},
      onOpen: () => {},
    }),
  );
const resultTypes = () => searchView().find((node) => node.props.label === "Result type");

it("disables the Result type dropdown only while a search runs", () => {
  expect(resultTypes()?.props.disabled).toBe(false);
  hooks.search = {
    ...initialSearchState,
    submitted: { requestId: "r", query: "cedar", page: null },
  };
  expect(resultTypes()?.props.disabled).toBe(true);
  // A page read in flight leaves it usable, so an open menu never disables under the cursor.
  hooks.search = { ...state(""), pageLoading: true };
  expect(resultTypes()?.props.disabled).toBe(false);
  // A failed search leaves it usable for the retry.
  hooks.search = {
    ...initialSearchState,
    submitted: { requestId: "r", query: "cedar", page: null, error: "disk gone" },
  };
  expect(resultTypes()?.props.disabled).toBe(false);
});

it("shows the selection and each type's count in the Result type dropdown", () => {
  const before = resultTypes()?.props as { options: { label: string; detail?: string }[] };
  expect(before.options.map((option) => option.label)).toEqual([
    "Conversations",
    "Memories",
    "Files",
    "Help",
    "Projects",
    "Thinking",
  ]);
  expect(before.options.some((option) => "detail" in option)).toBe(false);
  hooks.search = { ...state(""), view: { scopes: ["files", "thinking"], sort: "relevance" } };
  const after = resultTypes()?.props as { options: { detail?: string }[]; selected: string[] };
  expect(after.selected).toEqual(["files", "thinking"]);
  expect(after.options.map((option) => option.detail)).toEqual(["0", "0", "1", "0", "0", "0"]);
});

it("starts a new selection of result types at the top before it paints", () => {
  hooks.search = state("");
  searchView();
  expect(hooks.scrolled).toEqual([]);
  for (const effect of hooks.layout) effect();
  expect(hooks.scrolled).toEqual([{ top: 0 }]);
});
