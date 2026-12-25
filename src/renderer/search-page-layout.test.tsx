import type { EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { SearchState } from "./search-session.js";

// Issue #1087: Search's first frame after a change is its final one. The hooks are stubbed so a
// test can see what holds before any effect runs, and which effects run before paint.
const hooks = vi.hoisted(() => ({
  clamp: undefined as unknown,
  layout: [] as EffectCallback[],
  scrolled: [] as unknown[],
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
            }
          : value,
    }),
    useLayoutEffect: (effect: EffectCallback) => {
      hooks.layout.push(effect);
    },
    useEffect: () => {},
  };
});

const { SearchPage, SearchResultsView } = await import("./search-page.js");
const { initialSearchState } = await import("./search-session.js");

afterEach(() => {
  hooks.clamp = undefined;
  hooks.layout = [];
  hooks.scrolled = [];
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
    <SearchPage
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
