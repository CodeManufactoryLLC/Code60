import { memo } from "react";
import { type PageId, resolvePage, type SettingsSectionId } from "./navigation.js";
import { hubChildren, type NavigationTarget, navigationParent } from "./navigation-tree.js";
import { hubPages } from "./page-icons.js";

const listed: readonly string[] = hubPages.settings;

/**
 * The Settings entry a shown tab stands for: the Settings section on show, the page Settings
 * lists, or the listed page above it (a Data Viewer table stands for the Data Viewer). Undefined
 * for a page Settings does not list, and for Settings with no section open.
 */
export function settingsEntryOf(
  active: PageId,
  section: SettingsSectionId | null,
): string | undefined {
  const page = resolvePage(active);
  if (page === "settings") return section ?? undefined;
  for (let id: PageId | undefined = page; id; id = navigationParent(id))
    if (listed.includes(id)) return id;
  return undefined;
}

/**
 * What a shown tab asks of the Settings view: its entry, "settings" for Settings with no section
 * (which shows only that list), or undefined for a page Settings does not list.
 */
export function settingsOpening(
  active: PageId,
  section: SettingsSectionId | null,
): string | undefined {
  return resolvePage(active) === "settings" && section === null
    ? "settings"
    : settingsEntryOf(active, section);
}

export interface SettingsSidebarProps {
  database: string | null;
  /** The entry whose page shows (`settingsEntryOf`). */
  shown: string | undefined;
  onOpen(target: NavigationTarget): void;
}

/**
 * The Settings view of the Primary Sidebar: Settings' sections with the connections, Commands,
 * System Prompts and the contributor and experimental pages, as one plain list. Each entry opens
 * its page as a tab (`data-page-tab-choice`): a plain click previews, a double-click keeps, and a
 * modified or middle click opens a new tab. The entry whose page shows is marked.
 *
 * The rows are plain buttons drawn as Carbon ghost buttons, so showing the list renders one
 * component rather than one per row.
 */
export function SettingsSidebarList({ database, shown, onOpen }: SettingsSidebarProps) {
  return (
    <nav className="settings-sidebar" aria-label="Settings">
      <h2 className="settings-sidebar-title">Settings</h2>
      <ul className="navigation-list">
        {hubChildren("settings", database).map((entry) => {
          // A disabled entry says why beneath its name, and is described by that text.
          const reason = entry.available ? undefined : (entry.reason ?? "No database");
          const reasonId = reason && `settings-sidebar-reason-${entry.id}`;
          return (
            <li key={entry.id} className="navigation-list-row">
              <button
                type="button"
                className="navigation-destination cds--btn cds--btn--lg cds--layout--size-lg cds--btn--ghost"
                data-feature={entry.id}
                data-page-tab-choice=""
                aria-label={`Open ${entry.label}`}
                aria-current={entry.id === shown ? "page" : undefined}
                aria-describedby={reasonId}
                disabled={!entry.available}
                onClick={() => onOpen(entry.target)}
              >
                {entry.label}
              </button>
              {reason && (
                <p id={reasonId} className="settings-sidebar-reason">
                  {reason}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** The Settings view, rendered again only when the database, the shown entry or the opener change. */
export const SettingsSidebar = memo(SettingsSidebarList);
