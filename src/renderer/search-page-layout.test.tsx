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
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: (value: unknown) => {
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
});

const counts = {
  all: 1,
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
      scope: "all",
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

it("opens a result or a citation as a tab, and a double-click keeps it", () => {
  const spy = {
    ...session,
    open: vi.fn(async () => {}),
    keep: vi.fn(),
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
  call(title, "onClick", event({ metaKey: true }));
  expect(spy.open).toHaveBeenCalledWith(source, "new");
  call(title, "onDoubleClick");
  expect(spy.keep).toHaveBeenCalledTimes(1);
  const citation = tree.find((node) => node.props.className === "search-citation");
  call(citation, "onClick", event());
  expect(spy.showCitation).toHaveBeenCalledWith(source, undefined);
  call(citation, "onDoubleClick");
  expect(spy.keep).toHaveBeenCalledTimes(2);
});

it("hands its session's opens and keeps to the app, and sorts the submitted search", async () => {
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
  const onKeep = vi.fn();
  const tree = elements(
    SearchView({
      api: api as never,
      provider: "claude",
      database: "/db.sqlite",
      databaseEpoch: 1,
      hasProjects: true,
      onProjects: () => {},
      onOpen,
      onKeep,
    }),
  );
  const results = tree.find((node) => node.type === SearchResultsView);
  const live = results?.props.session as import("./search-session.js").SearchSession;
  live.keep();
  expect(onKeep).toHaveBeenCalledTimes(1);
  await live.submit("cedar");
  await live.open(source, "new");
  expect(onOpen).toHaveBeenCalledWith(target, "new");
  const sort = elements(results?.props.tools).find((node) => node.props.labelText === "Sort by");
  call(sort, "onChange", { target: { value: "newest" } });
  await vi.waitFor(() =>
    expect(api.searchProjectsPage).toHaveBeenCalledWith(
      expect.objectContaining({ sort: "newest" }),
    ),
  );
});
