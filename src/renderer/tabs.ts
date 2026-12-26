import {
  openedPage,
  type PageId,
  renderedPages,
  resolvePage,
  type SidebarPageView,
  sidebarViewOfPage,
} from "./navigation.js";

export type { PageId, SettingsSectionId } from "./navigation.js";

export interface PageTabs {
  open: PageId[];
  active: PageId;
  /** The page last asked for, when it is a tab of `active` (`pageTabs`). */
  requested?: PageId;
  /**
   * The Main Tab Area's last tab was closed: no page is on show and the area shows its default
   * page. Every page stays mounted with its state; choosing any page shows it again.
   */
  empty?: true;
}

export const initialTabs: PageTabs = {
  open: [...renderedPages].sort((a, b) => a.initialOrder - b.initialOrder).map((page) => page.id),
  active: "chat",
};

/**
 * The tabs as they open: Home, when active, shows the page it opens (`openedPage`), so every path
 * that names it (sidebar history, saved destinations, alerts, Commands) lands on the same page.
 */
export function openedTabs(tabs: PageTabs, database: string | null): PageTabs {
  const active = openedPage(tabs.active, database);
  return active === tabs.active ? tabs : { ...tabs, active };
}

/** The page a person sees: the tab page asked for, when it is a tab of the active page. */
export function shownPage(tabs: PageTabs): PageId {
  return tabs.requested && resolvePage(tabs.requested) === tabs.active
    ? tabs.requested
    : tabs.active;
}

/** The same tabs showing `requested`, a tab page of the active page, or the page itself. */
export function withRequested(tabs: PageTabs, requested: PageId | undefined): PageTabs {
  return {
    open: tabs.open,
    active: tabs.active,
    ...(requested ? { requested } : {}),
    ...(tabs.empty ? { empty: tabs.empty } : {}),
  };
}

export type TabAction = { type: "open" | "select" | "close"; id: PageId } | { type: "clear" };

export function updateTabs(state: PageTabs, action: TabAction): PageTabs {
  if (action.type === "clear")
    return state.empty ? state : { open: state.open, active: state.active, empty: true };
  const asked = action.id;
  action = { ...action, id: resolvePage(action.id) };
  const requested = asked === action.id ? undefined : asked;
  const unchanged =
    state.active === action.id && state.requested === requested && state.empty === undefined;
  const suffix = requested === undefined ? {} : { requested };
  switch (action.type) {
    case "open": {
      const has = state.open.includes(action.id);
      if (has && unchanged) return state;
      return {
        open: has ? state.open : [...state.open, action.id],
        active: action.id,
        ...suffix,
      };
    }
    case "select":
      if (!state.open.includes(action.id) || unchanged) return state;
      return { open: state.open, active: action.id, ...suffix };
    case "close":
      return state;
  }
}

/**
 * The tabs once `asked` is applied. A page that is a Primary Sidebar view (Search) never fills
 * the Main Tab Area: asking for it leaves the tabs as they were (`before`) and names the view to
 * show instead, however it was asked for (an icon, Commands, a link, a saved destination).
 */
export function besideSidebar(
  asked: PageTabs,
  before: PageTabs,
): { tabs: PageTabs; view: SidebarPageView | undefined } {
  const view = sidebarViewOfPage(asked.active);
  return view ? { tabs: before, view } : { tabs: asked, view: undefined };
}
