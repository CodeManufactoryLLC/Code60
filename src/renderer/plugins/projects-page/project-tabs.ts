/** A project's tabs on the Projects page, in the order it shows them. */
const PROJECT_TABS = ["pulls", "issues", "chats"] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number];

export const PROJECT_TAB_LABELS: Record<ProjectTab, string> = {
  pulls: "Pull requests",
  issues: "Issues",
  chats: "Chats",
};

/** Whether the tab shows what GitHub holds, so the page reads GitHub only while it is shown. */
export const readsGithub = (tab: ProjectTab) => tab === "pulls" || tab === "issues";

/** The tabs the page can show: Chats always, Pull requests and Issues with GitHub. */
export const projectTabs = (github: boolean): readonly ProjectTab[] =>
  PROJECT_TABS.filter((tab) => github || !readsGithub(tab));
