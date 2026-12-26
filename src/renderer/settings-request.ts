import type { Dispatch, SetStateAction } from "react";
import type { SettingsSectionId } from "./navigation.js";
import { type PageTabs, updateTabs } from "./tabs.js";

/** The app state a link to a Settings section moves. */
export interface SettingsRequestPorts {
  setSettingsSection(section: SettingsSectionId): void;
  /** Counts page requests, so the Primary Sidebar follows a link to the page already on show. */
  setPageRequests: Dispatch<SetStateAction<number>>;
  setTabs: Dispatch<SetStateAction<PageTabs>>;
}

/**
 * Shows a Settings section as a link does (Updates, Customize in the shortcut reference): the
 * section, one more page request, so the sidebar shows the Settings list even when that section
 * already shows, and the Settings tab, selected or opened as `how` says.
 */
export function requestSettingsSection(
  ports: SettingsRequestPorts,
  section: SettingsSectionId,
  how: "select" | "open",
) {
  ports.setSettingsSection(section);
  ports.setPageRequests((count) => count + 1);
  ports.setTabs((current) => updateTabs(current, { type: how, id: "settings" }));
}
