import { useCallback, useState } from "react";

/**
 * The left sidebar: the chat history, beside every page. It is open until the person hides it
 * with its header button, and only that button (or its shortcut) hides it; no window width closes
 * it. In a very narrow window it lies over the page instead of beside it.
 */
export const SIDEBAR_ID = "navigation-sidebar";

/** The header button that hides and shows the sidebar. */
export const NAVIGATION_DOCK_BUTTON_ID = "navigation-dock-button";

/**
 * Where this browser remembers that the person hid the sidebar. It is a new key: a choice to hide
 * the retired navigation column (`code60.navigation.hidden`) does not hide the chat history.
 */
export const NAVIGATION_HIDDEN_KEY = "code60.sidebar.hidden";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;

const browserStorage = (): Storage | undefined => {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

/** Whether the person hid the sidebar; shown when the browser cannot say. */
export function readNavigationHidden(storage: Storage | undefined = browserStorage()): boolean {
  try {
    return storage?.getItem(NAVIGATION_HIDDEN_KEY) === "true";
  } catch {
    return false;
  }
}

/** Remembers the choice in this browser only; a browser that refuses keeps it for the visit. */
export function writeNavigationHidden(
  hidden: boolean,
  storage: Storage | undefined = browserStorage(),
): void {
  try {
    if (hidden) storage?.setItem(NAVIGATION_HIDDEN_KEY, "true");
    else storage?.removeItem(NAVIGATION_HIDDEN_KEY);
  } catch {
    // The choice still holds until the page reloads.
  }
}

/** Shows the new choice now and remembers it for the next visit. */
export function chooseNavigationHidden(
  hidden: boolean,
  show: (hidden: boolean) => void,
  storage: Storage | undefined = browserStorage(),
): void {
  show(hidden);
  writeNavigationHidden(hidden, storage);
}

/** Whether the sidebar is hidden, remembered in this browser across visits. */
export function useNavigationHidden(): [boolean, (hidden: boolean) => void] {
  const [hidden, setHidden] = useState(() => readNavigationHidden());
  const set = useCallback((next: boolean) => chooseNavigationHidden(next, setHidden), []);
  return [hidden, set];
}

/**
 * Hides or shows the sidebar. Hiding it while it has focus hands focus to the button that shows
 * it again, so focus is never lost with the sidebar.
 */
export function toggleDockedNavigation(
  hidden: boolean,
  setHidden: (hidden: boolean) => void,
  page: Pick<Document, "activeElement" | "getElementById">,
): void {
  if (!hidden && page.getElementById(SIDEBAR_ID)?.contains(page.activeElement))
    page.getElementById(NAVIGATION_DOCK_BUTTON_ID)?.focus();
  setHidden(!hidden);
}
