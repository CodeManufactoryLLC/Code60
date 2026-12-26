import type { ReactNode } from "react";
import type { HistorySection } from "./chat-history-panel.js";
import { type PrimarySidebarView, shownView } from "./primary-sidebar.js";

/** What the app hands every Primary Sidebar view. A view takes only what it needs. */
export interface PrimarySidebarViewContext {
  /** The chat history, showing one of its sections. */
  history(section: HistorySection): ReactNode;
  /** The project list (`ProjectsView`). */
  projects(): ReactNode;
  /** The search field and its results (`SearchView`). */
  search(): ReactNode;
  /** Relay's chat (`SidebarRelay`). */
  relay(): ReactNode;
  /** The Settings list, whose entries open their pages as tabs. */
  settings(): ReactNode;
}

/**
 * The Primary Sidebar's views, one per Activity Bar entry that shows a list, in Activity Bar
 * order. The first is shown when another cannot be. To add a view, add its entry here and its
 * component beside it, then point its Activity Bar button at it.
 */
const views = {
  chats: { render: (context) => context.history("chats") },
  campaigns: { needsDatabase: true, render: (context) => context.history("campaigns") },
  projects: { needsDatabase: true, leavesTab: true, render: (context) => context.projects() },
  search: { needsDatabase: true, leavesTab: true, render: (context) => context.search() },
  // Relay's icon is the Activity Bar's first, but Chat History stays the view to fall back to.
  relay: { leavesTab: true, render: (context) => context.relay() },
  settings: { leavesTab: true, render: (context) => context.settings() },
} satisfies Record<string, PrimarySidebarView<PrimarySidebarViewContext>>;

export type PrimarySidebarViewId = keyof typeof views;

export const primarySidebarViews: Readonly<
  Record<PrimarySidebarViewId, PrimarySidebarView<PrimarySidebarViewContext>>
> = views;

/**
 * The view the Primary Sidebar shows for the chosen one: Campaigns, Projects and Search need a
 * database.
 */
export const shownSidebarView = (chosen: PrimarySidebarViewId, database: string | null) =>
  shownView(primarySidebarViews, chosen, database);
