import { Link, Search } from "@carbon/react";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  type ProjectSearchOpened,
  type ProjectSearchResult,
  type ProjectSearchSource,
  SEARCH_QUERY_LIMIT,
  SEARCH_SCOPES,
} from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";
import { Select as CarbonSelect } from "./carbon/fields.js";
import type { TabIntent } from "./chat-tabs.js";
import { formatDateTime } from "./date-format.js";
import { ErrorNotice } from "./error-notice.js";
import { Icon } from "./icons.js";
import type { SettingsSectionId } from "./navigation.js";
import { useOpenPage } from "./open-page.js";
import { PistonLoading } from "./piston-loader.js";
import {
  citationSelection,
  highlights,
  matchRole,
  previewMatches,
  scopeLabels,
  searchDestination,
  searchExcerpt,
  summaryParts,
} from "./search.js";
import {
  noProviderOverview,
  type SearchApi,
  type SearchView as SearchScopeView,
  SearchSession,
  type SearchState,
} from "./search-session.js";
import { SelectProjectButton } from "./select-project-button.js";

function Highlight({ text, query }: { text: string; query: string }) {
  return (
    <>
      {highlights(text, query).map((part) =>
        part.match ? <mark key={part.start}>{part.text}</mark> : part.text,
      )}
    </>
  );
}

const kindLabels = {
  file: "File",
  project: "Project",
  run: "Conversation",
  prompt: "Conversation",
  message: "Conversation",
  thought: "Thinking",
  memory: "Memory",
  help: "Help",
} satisfies Record<ProjectSearchSource["kind"], string>;
// Carbon forwards native input attributes to its search field.
const searchInput = { type: "search", maxLength: SEARCH_QUERY_LIMIT };
const sortLabels = { relevance: "Best match", newest: "Newest" };
/** Conversations list this many matches before Show more. */
const COLLAPSED_MATCHES = 2;
/** Overviews longer than this start clamped behind Show more. */
const OVERVIEW_CLAMP = 480;

/** What a click on a result asks of its tab: a Ctrl, Command or middle click opens a new kept one. */
export function clickIntent(
  event: Pick<MouseEvent, "button" | "metaKey" | "ctrlKey">,
): TabIntent | undefined {
  return event.metaKey || event.ctrlKey || event.button === 1 ? "new" : undefined;
}

type LinkEvent = Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "preventDefault">;

/**
 * The handlers of a link that opens a result, or a citation's source, as a tab: a plain click in
 * the preview tab, a double-click keeps it, a Ctrl, Command or middle click opens a new kept one.
 * A destination page (help, a memory, a Settings section) is a page entry, whose tab the Main Tab
 * Area chooses from the click itself (`data-page-tab-choice`), as for every page entry.
 */
export function resultLink(
  page: boolean,
  open: (how?: TabIntent) => void,
  keep: () => void,
): {
  "data-page-tab-choice"?: "";
  onClick(event: LinkEvent): void;
  onAuxClick?: (event: LinkEvent) => void;
  onDoubleClick?: () => void;
} {
  if (page)
    return {
      "data-page-tab-choice": "",
      onClick: (event) => {
        event.preventDefault();
        open(undefined);
      },
    };
  return {
    onClick: (event) => {
      event.preventDefault();
      open(clickIntent(event));
    },
    onAuxClick: (event) => {
      if (event.button !== 1) return;
      event.preventDefault();
      open("new");
    },
    onDoubleClick: keep,
  };
}

/** Whether a source opens a page, rather than a project's chat or file. */
function opensPage(source: Pick<ProjectSearchSource, "ref">) {
  const type = searchDestination(source)?.type;
  return type === "page" || type === "settings";
}

/** The handlers that open `source` as a tab (`resultLink`). */
function sourceLink(source: ProjectSearchSource, session: Pick<SearchSession, "open" | "keep">) {
  return resultLink(
    opensPage(source),
    (how) => void session.open(source, how),
    () => session.keep(),
  );
}

function resultTitle(result: ProjectSearchResult) {
  return result.conversation?.title ?? result.title;
}

function plural(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

/** One match of a result: the snippet around the query, or the whole text when expanded. */
function MatchText({
  source,
  query,
  full,
}: {
  source: ProjectSearchSource;
  query: string;
  full: boolean;
}) {
  return (
    <span className="search-result-text" data-full={full} data-kind={source.kind}>
      <Highlight text={full ? source.text : searchExcerpt(source.text, query)} query={query} />
    </span>
  );
}

/** A result as a search engine shows one: where it lives, a title that opens it, then snippets. */
function SearchResultItem({
  result,
  index,
  query,
  expanded,
  focused,
  opening,
  session,
}: {
  result: ProjectSearchResult;
  index: number;
  query: string;
  expanded: boolean;
  focused: boolean;
  opening: boolean;
  session: Pick<SearchSession, "open" | "keep" | "toggle">;
}) {
  const conversation = result.conversation;
  const matches = previewMatches(result);
  const shown = conversation && !expanded ? matches.slice(0, COLLAPSED_MATCHES) : matches;
  const unloaded = conversation ? conversation.matchCount - matches.length : 0;
  // An expanded result can always collapse, even when a citation opened a short one.
  const expandable =
    expanded ||
    matches.length > shown.length ||
    matches.some((match) => searchExcerpt(match.text, query) !== match.text);
  const crumbs = [kindLabels[result.kind], result.project?.name, result.label].filter(Boolean);
  return (
    <li id={`search-result-${index}`} className="search-result" data-focused={focused}>
      <div className="search-result-source" title={crumbs.join(" › ")}>
        {crumbs.join(" › ")}
      </div>
      <h3 className="search-result-title">
        <button
          type="button"
          className="search-link"
          // Not `disabled`: a disabled button would swallow the double-click that keeps the tab
          // of the result being opened. The session ignores another open meanwhile.
          aria-disabled={opening || undefined}
          {...sourceLink(matches[0] ?? result, session)}
        >
          <Highlight text={resultTitle(result)} query={query} />
        </button>
      </h3>
      {conversation ? (
        <ul className="search-result-matches" aria-label={`Matches in ${resultTitle(result)}`}>
          {shown.map((match) => (
            <li key={match.id}>
              <button
                type="button"
                className="search-link search-match-link"
                aria-disabled={opening || undefined}
                {...sourceLink(match, session)}
              >
                {matchRole(match) || kindLabels[match.kind]}
                {match.at && <time dateTime={match.at}>, {formatDateTime(match.at)}</time>}
              </button>
              <MatchText source={match} query={query} full={expanded} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="search-result-snippet">
          {result.at && (
            <time className="search-result-date" dateTime={result.at}>
              {formatDateTime(result.at)},{" "}
            </time>
          )}
          {result.kind === "file" && result.path && expanded && (
            <span className="search-result-path">{result.path}</span>
          )}
          <MatchText source={result} query={query} full={expanded} />
        </p>
      )}
      {expandable && (
        <div className="search-result-actions">
          <button
            type="button"
            className="search-link search-toggle"
            aria-expanded={expanded}
            onClick={() => session.toggle(result.id)}
          >
            {expanded
              ? "Show less"
              : conversation
                ? `Show all ${plural(matches.length, "match", "matches")}`
                : "Show more"}
            <Icon name="chevron--down" />
          </button>
          {expanded && unloaded > 0 && (
            <span className="search-result-note">
              {plural(unloaded, "more match", "more matches")} in this conversation.
            </span>
          )}
        </div>
      )}
    </li>
  );
}

/** The overview and results for one state; stateless apart from the overview clamp, so every branch renders in tests. */
export function SearchResultsView({
  state,
  session,
  onProviders,
  tools,
  onClear,
}: {
  state: SearchState;
  session: Pick<
    SearchSession,
    "overview" | "showCitation" | "clear" | "open" | "keep" | "toggle" | "loadMore"
  >;
  onProviders?: (() => void) | undefined;
  /** Controls for the result count row, such as sort. */
  tools?: ReactNode;
  /** Clears the query box as well as the results. */
  onClear?: (() => void) | undefined;
}) {
  // The overview shown in full, if any. A new overview is a different object, so it starts clamped
  // in its first frame rather than after an effect resets the clamp (#1087).
  const [openOverview, setOpenOverview] = useState<SearchState["overview"]>(null);
  const overviewOpen = openOverview !== null && openOverview === state.overview;
  const list = useRef<HTMLOListElement>(null);
  const { submitted, overview, notice, focus } = state;
  const results = submitted?.page?.results;
  // A citation scrolls the page to its result, which it has already expanded.
  useEffect(() => {
    if (!focus || !results) return;
    const index = results.findIndex((result) => result.id === focus.id);
    const item = list.current?.querySelector<HTMLElement>(`#search-result-${index}`);
    item?.scrollIntoView?.({ block: "start" });
    item?.querySelector<HTMLElement>(".search-result-title button")?.focus({ preventScroll: true });
  }, [focus, results]);
  const page = submitted?.page;
  if (!submitted || !page || !results) return null;
  const counts = page.counts;
  const clamped =
    overview?.status === "complete" && overview.text.length > OVERVIEW_CLAMP && !overviewOpen;
  return (
    <>
      <div className="search-stats">
        <p role="status">
          {page.total === 0 ? "No results" : plural(page.total, "result")}
          {page.partial && " (some sources could not be searched)"}
        </p>
        {tools}
      </div>
      <section className="search-overview" aria-labelledby="search-overview-heading">
        <h2 id="search-overview-heading">AI overview</h2>
        {overview?.status === "complete" ? (
          <>
            <div className="search-overview-text" data-clamped={clamped}>
              {summaryParts(overview.text, overview.sources.length).map((part) => {
                const source =
                  part.source === undefined ? undefined : overview.sources[part.source];
                if (source === undefined) return part.text;
                const found = citationSelection(results, source.id);
                return (
                  <Link
                    inline
                    href={found ? `#search-result-${found.index}` : "#search-results"}
                    className="search-citation"
                    key={part.start}
                    aria-label={`Source ${(part.source ?? 0) + 1}: ${source.title}${source.project ? ` (${source.project.name})` : ""}`}
                    title={source.project?.name ?? source.label}
                    {...resultLink(
                      opensPage(source),
                      (how) => void session.showCitation(source, how),
                      () => session.keep(),
                    )}
                  >
                    {part.text}
                  </Link>
                );
              })}
            </div>
            {overview.text.length > OVERVIEW_CLAMP && (
              <button
                type="button"
                className="search-link search-toggle"
                aria-expanded={overviewOpen}
                onClick={() => setOpenOverview(overviewOpen ? null : overview)}
              >
                {overviewOpen ? "Show less" : "Show more"}
                <Icon name="chevron--down" />
              </button>
            )}
          </>
        ) : overview?.status === "error" ? (
          <div className="search-overview-error">
            <ErrorNotice
              message={overview.error}
              link={
                overview.error === noProviderOverview && onProviders
                  ? { label: "Open Providers", onClick: onProviders }
                  : undefined
              }
            />
            <button type="button" className="search-link" onClick={() => void session.overview()}>
              Retry overview
            </button>
          </div>
        ) : overview?.status === "generating" ? (
          // Holds the height of a clamped overview, so the results do not move when it arrives.
          <div className="search-overview-pending">
            <PistonLoading label="Writing an overview from these results…" />
          </div>
        ) : (
          <p className="search-overview-idle">
            Overview unavailable.{" "}
            <button type="button" className="search-link" onClick={() => void session.overview()}>
              Retry overview
            </button>
          </p>
        )}
      </section>
      {notice && (
        <p className="search-notice" role="status">
          {notice}
        </p>
      )}
      {!results.length && !state.pageLoading ? (
        <section className="search-empty">
          <p role="status">
            {page.total === 0 && Object.values(counts).some(Boolean)
              ? `No ${scopeLabels[page.scope].toLocaleLowerCase()} match. Try another type.`
              : `Nothing matches “${submitted.query}”. Try fewer or different words.`}
          </p>
          <AppButton onClick={onClear ?? (() => session.clear())}>Clear search</AppButton>
        </section>
      ) : (
        <>
          <ol id="search-results" className="search-results" aria-label="Search results" ref={list}>
            {results.map((result, index) => (
              <SearchResultItem
                key={result.id}
                result={result}
                index={index}
                query={submitted.query}
                expanded={state.expanded.includes(result.id)}
                focused={focus?.id === result.id}
                opening={state.opening}
                session={session}
              />
            ))}
          </ol>
          {page.nextCursor && (
            <AppButton
              type="button"
              className="search-more"
              disabled={state.pageLoading}
              onClick={() => void session.loadMore()}
            >
              {state.pageLoading ? "Loading…" : "More results"}
            </AppButton>
          )}
        </>
      )}
    </>
  );
}

/**
 * Asks the Search view to put the cursor in its field. A stable object, so asking re-renders
 * nothing: the view listens while mounted, and an ask before it mounts waits for it.
 */
export interface FocusRequest {
  ask(): void;
  listen(focus: () => void): () => void;
}

export function createFocusRequest(): FocusRequest {
  const listeners = new Set<() => void>();
  let pending = false;
  return {
    ask() {
      if (listeners.size === 0) pending = true;
      for (const focus of listeners) focus();
    },
    listen(focus) {
      listeners.add(focus);
      if (pending) {
        pending = false;
        focus();
      }
      return () => void listeners.delete(focus);
    },
  };
}

export interface SearchViewProps {
  api: SearchApi;
  provider: string | null;
  database: string | null;
  databaseEpoch: number;
  hasProjects: boolean;
  onProjects(): void;
  /** Opens a result's target as a tab, in the tab `how` asks for. */
  onOpen(result: ProjectSearchOpened, how?: TabIntent): void;
  /** Keeps the tab on show, for a double-click on a result that has opened. */
  onKeep?(): void;
  onOpenSettings?(section: SettingsSectionId): void;
  /** Each time Search is asked for, the cursor goes to its field. */
  focus?: FocusRequest | undefined;
}

/**
 * Search, a Primary Sidebar view: the query field, the result types and the results, which are
 * places to go. Each result, and each citation in the overview, opens what it found as a tab in
 * the Main Tab Area, and the results stay here.
 */
export function SearchView({
  api,
  provider,
  database,
  databaseEpoch,
  hasProjects,
  onProjects,
  onOpen,
  onKeep,
  onOpenSettings,
  focus,
}: SearchViewProps) {
  const openPage = useOpenPage();
  const [query, setQuery] = useState("");
  const providerRef = useRef(provider);
  providerRef.current = provider;
  const ports = useRef({ onOpen, onKeep, openPage, onOpenSettings });
  ports.current = { onOpen, onKeep, openPage, onOpenSettings };
  const [state, setState] = useState<SearchState>();
  const session = useMemo(
    () =>
      new SearchSession(
        {
          api,
          databaseEpoch,
          provider: () => providerRef.current,
          onOpen: (target, how) => ports.current.onOpen(target, how),
          keep: () => ports.current.onKeep?.(),
          openPage: (page) => ports.current.openPage?.(page),
          openSettings: (section) => ports.current.onOpenSettings?.(section),
        },
        setState,
      ),
    [api, databaseEpoch],
  );
  useEffect(() => () => session.cancel(), [session]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Provider changes retire only the overview.
  useEffect(() => session.providerChanged(), [session, provider]);
  const view = state ?? session.state;
  const page = view.submitted?.page;
  const searching = !!view.submitted && !view.submitted.error && !page;
  const expanded = view.submitted !== null;
  const changeView = (next: SearchScopeView) => void session.changeView(next);

  // A new search or result type starts at the top of the one scrolling column.
  const content = useRef<HTMLDivElement>(null);
  const queryBox = useRef<HTMLInputElement>(null);
  // A layout effect, so the new page never paints at the old page's scroll position (#1087).
  // Chromium's scrollTo returns a promise, which an effect must not return.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Scroll only when a new page arrives.
  useLayoutEffect(() => {
    content.current?.scrollTo?.({ top: 0 });
  }, [page?.scope, page?.sort, view.submitted?.requestId]);
  // Asking for Search (its icon, a link, Commands) puts the cursor in the field.
  // The view shows in the commit after the ask, so the field takes focus on the next frame.
  useEffect(
    () => focus?.listen(() => requestAnimationFrame(() => queryBox.current?.focus())),
    [focus],
  );

  return (
    <aside id="search-view" className="search-page" aria-label="Search" data-expanded={expanded}>
      <div className="search-entry">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (database) void session.submit(query);
          }}
        >
          <div className="search-query-action">
            <Search
              size="lg"
              ref={queryBox}
              className="search-query"
              labelText="Query"
              {...searchInput}
              value={query}
              placeholder="Search conversations, memories, files and help"
              onChange={(event) => {
                setQuery(event.target.value);
                if (!event.target.value.trim()) session.clear();
              }}
            />
            <AppButton
              className="primary search-submit"
              type="submit"
              aria-label="Search"
              disabled={!database || !hasProjects || !query.trim()}
            >
              <Icon name="search" />
            </AppButton>
          </div>
        </form>
        {/* Plain toggle buttons: Carbon Tabs observe their own size and re-render while hidden. */}
        <nav className="search-scopes" aria-label="Result type">
          {SEARCH_SCOPES.map((scope) => (
            <button
              key={scope}
              type="button"
              className="search-scope"
              aria-pressed={view.view.scope === scope}
              disabled={view.pageLoading || searching}
              onClick={() => {
                if (view.view.scope !== scope) changeView({ ...view.view, scope });
              }}
            >
              {scopeLabels[scope]}
              {/* A hidden one-digit count holds the tab's width until the counts arrive. */}
              <span
                className="search-scope-count"
                data-pending={!page || undefined}
                aria-hidden={!page || undefined}
              >
                {page ? page.counts[scope] : 0}
              </span>
            </button>
          ))}
        </nav>
      </div>
      <div className="search-content" ref={content} hidden={!expanded && !!database && hasProjects}>
        <div className="search-column">
          {!database && <p>Connect to a database to search.</p>}
          {database && !hasProjects && (
            <section>
              <h2>No projects in this database</h2>
              <SelectProjectButton onClick={onProjects} />
            </section>
          )}
          {view.submitted?.error && (
            <ErrorNotice
              title="Could not search."
              message={view.submitted.error}
              action={{ label: "Retry search", onClick: () => void session.submit(query) }}
            />
          )}
          {searching && <PistonLoading label="Searching…" />}
          {view.sourceError && <ErrorNotice message={view.sourceError} />}
          {!!page?.warnings.length && (
            <details className="search-warnings">
              <summary>Some sources could not be searched</summary>
              <ul>
                {page.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </details>
          )}
          <SearchResultsView
            state={view}
            session={session}
            onProviders={openPage ? () => openPage("providers") : undefined}
            onClear={() => {
              setQuery("");
              session.clear();
              queryBox.current?.focus();
            }}
            tools={
              <div className="search-sort">
                <CarbonSelect
                  labelText="Sort by"
                  inline
                  size="sm"
                  value={view.view.sort}
                  disabled={view.pageLoading}
                  onChange={(event) =>
                    changeView({
                      ...view.view,
                      sort: event.target.value as SearchScopeView["sort"],
                    })
                  }
                >
                  {Object.entries(sortLabels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </CarbonSelect>
              </div>
            }
          />
        </div>
      </div>
    </aside>
  );
}
