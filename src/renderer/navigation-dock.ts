import { useCallback, useEffect, useState } from "react";

/**
 * A desktop-sized window: the product navigation stays docked beside the page instead of opening
 * over it. Carbon's lg breakpoint, where its own side navigation docks.
 */
export const DOCKED_NAVIGATION_QUERY = "(min-width: 66rem)";

/** The header button that hides and shows the docked navigation. */
export const NAVIGATION_DOCK_BUTTON_ID = "navigation-dock-button";

/** Where this browser remembers that the person hid the docked navigation. */
export const NAVIGATION_HIDDEN_KEY = "code60.navigation.hidden";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;

const browserStorage = (): Storage | undefined => {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

/** Whether the person hid the docked navigation; shown when the browser cannot say. */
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

type MediaWindow = Pick<Window, "matchMedia">;

const browserWindow = (): MediaWindow | undefined =>
  typeof window !== "undefined" && typeof window.matchMedia === "function" ? window : undefined;

/** Whether `query` matches the window now; false where there is no window to ask. */
export function mediaMatches(query: string, view: MediaWindow | undefined = browserWindow()) {
  return view?.matchMedia(query).matches ?? false;
}

/** Reports whether `query` matches now and each time that changes; returns how to stop. */
export function watchMedia(
  query: string,
  onChange: (matches: boolean) => void,
  view: MediaWindow | undefined = browserWindow(),
): () => void {
  if (!view) return () => {};
  const media = view.matchMedia(query);
  const update = () => onChange(media.matches);
  update();
  media.addEventListener("change", update);
  return () => media.removeEventListener("change", update);
}

/** Whether `query` matches the window now, kept current as the window changes. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => mediaMatches(query));
  useEffect(() => watchMedia(query, setMatches), [query]);
  return matches;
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

/** Whether the docked navigation is hidden, remembered in this browser across visits. */
export function useNavigationHidden(): [boolean, (hidden: boolean) => void] {
  const [hidden, setHidden] = useState(() => readNavigationHidden());
  const set = useCallback((next: boolean) => chooseNavigationHidden(next, setHidden), []);
  return [hidden, set];
}

/**
 * Hides or shows the docked navigation. Hiding it while it has focus hands focus to the button
 * that shows it again, so focus is never lost with the navigation.
 */
export function toggleDockedNavigation(
  hidden: boolean,
  setHidden: (hidden: boolean) => void,
  page: Pick<Document, "activeElement" | "getElementById">,
): void {
  if (!hidden && page.getElementById("navigation-sidebar")?.contains(page.activeElement))
    page.getElementById(NAVIGATION_DOCK_BUTTON_ID)?.focus();
  setHidden(!hidden);
}
