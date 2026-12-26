import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ProjectSearchOpened } from "../bridge/index.js";
import type { SidebarSearch } from "./app-sidebar.js";
import type { TabIntent } from "./chat-tabs.js";
import type { SettingsSectionId, SidebarPageView } from "./navigation.js";
import type { FocusRequest } from "./search-page.js";
import type { SearchApi } from "./search-session.js";
import { besideSidebar, type PageTabs, updateTabs } from "./tabs.js";
import type { MainTabArea } from "./work-area-tabs.js";

/**
 * The window's page tabs. A page that is a Primary Sidebar view (Search) never fills the Main
 * Tab Area: however it was asked for (an icon, Commands, a link, a saved destination), the tabs
 * stay as they were, and `asks` goes up so `useShowSidebarPage` shows the view.
 */
export function useMainAreaTabs(initial: PageTabs) {
  const [state, setState] = useState<{
    tabs: PageTabs;
    view: SidebarPageView | undefined;
    asks: number;
  }>(() => ({ tabs: initial, view: undefined, asks: 0 }));
  const setTabs = useCallback<Dispatch<SetStateAction<PageTabs>>>(
    (update) =>
      setState((current) => {
        const asked = typeof update === "function" ? update(current.tabs) : update;
        const { tabs, view } = besideSidebar(asked, current.tabs);
        if (view) return { tabs: current.tabs, view, asks: current.asks + 1 };
        return tabs === current.tabs ? current : { ...current, tabs };
      }),
    [],
  );
  return { tabs: state.tabs, view: state.view, asks: state.asks, setTabs };
}

/** Shows the Primary Sidebar view each time a page that is one is asked for. */
export function useShowSidebarPage(
  ask: ReturnType<typeof useMainAreaTabs>,
  show: (view: SidebarPageView) => void,
) {
  const { view, asks } = ask;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new ask shows the view again.
  useLayoutEffect(() => {
    if (view && asks) show(view);
  }, [asks]);
}

/**
 * The search result the Search view asked to open, and the tab it asks for. The pages open it
 * once the window can show it (`searchResultReady`), then say which tab it takes.
 */
export interface SearchOpening {
  target: ProjectSearchOpened | null;
  setTarget: Dispatch<SetStateAction<ProjectSearchOpened | null>>;
  /** The tab the target asks for: the preview tab (undefined), kept, or new and kept. */
  how: RefObject<TabIntent | undefined>;
}

/**
 * The Search view in the Primary Sidebar, and the result it is opening. Its inputs stay the same
 * object while what it shows is unchanged, so the sidebar renders again only for a real change.
 */
export function useSidebarSearch(inputs: {
  api: SearchApi;
  provider: string | null;
  database: string | null;
  databaseEpoch: number;
  /** Names the database Search reads, so a new one starts with no query or results. */
  databaseKey: string;
  hasProjects: boolean;
  mainTabs: Pick<MainTabArea, "dispatch" | "displayed">;
  /** Puts the cursor in the Search field when Search is asked for. */
  focus: FocusRequest;
  onProjects(): void;
  /** Shows a Settings section, which help results open. */
  setSettingsSection(section: SettingsSectionId): void;
  setTabs: Dispatch<SetStateAction<PageTabs>>;
}): { opening: SearchOpening; sidebar: SidebarSearch } {
  const [target, setTarget] = useState<ProjectSearchOpened | null>(null);
  const how = useRef<TabIntent | undefined>(undefined);
  const latest = useRef({ ...inputs, target });
  latest.current = { ...inputs, target };
  const onOpen = useCallback((next: ProjectSearchOpened, intent?: TabIntent) => {
    how.current = intent;
    setTarget(next);
  }, []);
  // A double-click keeps the tab its result is opening, or the one on show once it opened.
  const onKeep = useCallback(() => {
    const { target: pending, mainTabs } = latest.current;
    if (pending) how.current = "keep";
    else if (mainTabs.displayed !== undefined)
      mainTabs.dispatch({ type: "keep", id: mainTabs.displayed });
  }, []);
  const onProjects = useCallback(() => latest.current.onProjects(), []);
  const onOpenSettings = useCallback((section: SettingsSectionId) => {
    latest.current.setSettingsSection(section);
    latest.current.setTabs((current) => updateTabs(current, { type: "open", id: "settings" }));
  }, []);
  const { api, provider, database, databaseEpoch, databaseKey, hasProjects, focus } = inputs;
  const sidebar = useMemo(
    () => ({
      key: databaseKey,
      props: {
        api,
        provider,
        database,
        databaseEpoch,
        hasProjects,
        focus,
        onProjects,
        onOpen,
        onKeep,
        onOpenSettings,
      },
    }),
    [
      api,
      provider,
      database,
      databaseEpoch,
      databaseKey,
      hasProjects,
      focus,
      onProjects,
      onOpen,
      onKeep,
      onOpenSettings,
    ],
  );
  return { opening: { target, setTarget, how }, sidebar };
}
