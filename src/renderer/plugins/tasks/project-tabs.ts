/** A project's tabs on the Projects page, in the order it shows them. */
const PROJECT_TABS = ["specs", "pulls", "issues", "chats", "settings"] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number];

export const PROJECT_TAB_LABELS: Record<ProjectTab, string> = {
  specs: "Specs",
  pulls: "Pull requests",
  issues: "Issues",
  chats: "Chats",
  settings: "Settings",
};

/**
 * The tabs the page can show: Specs always, Pull requests and Issues with GitHub, Chats with
 * the window's chats, and Settings with the Factory.
 */
export function projectTabs(has: { github: boolean; chats: boolean; settings: boolean }) {
  return PROJECT_TABS.filter(
    (tab) =>
      tab === "specs" ||
      (tab === "pulls" || tab === "issues"
        ? has.github
        : tab === "chats"
          ? has.chats
          : has.settings),
  );
}

/** The chosen tab while the page has it, otherwise Specs. */
export const shownProjectTab = (tabs: readonly ProjectTab[], chosen: ProjectTab): ProjectTab =>
  tabs.includes(chosen) ? chosen : "specs";

/** Whether the tab shows what GitHub holds, so the page reads GitHub only while it is shown. */
export const readsGithub = (tab: ProjectTab) => tab === "pulls" || tab === "issues";
