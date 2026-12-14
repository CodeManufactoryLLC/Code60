import type { PageId, SettingsSectionId } from "./navigation.js";
import { NavigationHomePage } from "./navigation-home-page.js";
import { hubChildren } from "./navigation-tree.js";

/**
 * The Settings page's list of destinations: its own sections with the connections, Commands,
 * System Prompts and the contributor and experimental pages, as one plain list. Sections open
 * inside Settings; the other pages open on their own, with the Settings row selected.
 */
export function SettingsHomePage({
  database,
  onOpen,
}: {
  database: string | null;
  onOpen(id: SettingsSectionId | PageId): void;
}) {
  return (
    <NavigationHomePage
      page="settings"
      id="settings-home"
      cards={hubChildren("settings", database)}
      onOpen={({ target }) => {
        if (target.kind === "page" || target.kind === "settings") onOpen(target.id);
      }}
    />
  );
}
