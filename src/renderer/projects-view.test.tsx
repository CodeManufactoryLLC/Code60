import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ProjectSelectorContext } from "./project-selector.js";
import {
  ListedProjectOpener,
  ProjectsList,
  ProjectsView,
  projectTabLabels,
  type SidebarProjects,
  shownProjectId,
} from "./projects-view.js";
import { SelectProjectButton } from "./select-project-button.js";

const alpha = { id: "p-1", path: "/work/alpha", active: false };
const beta = { id: "p-2", path: "C:\\work\\beta", active: true };

const view = (projects: Partial<SidebarProjects> = {}) => (
  <ProjectsView projects={{ list: [alpha, beta], shown: undefined, open: () => {}, ...projects }} />
);

/** Every element in a rendered tree that `match` picks, without rendering components. */
function find(node: ReactNode, match: (element: ReactElement) => boolean): ReactElement[] {
  if (Array.isArray(node)) return node.flatMap((child) => find(child, match));
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  return [...(match(node) ? [node] : []), ...find(node.props.children, match)];
}

describe("the Primary Sidebar's Projects view", () => {
  it("lists every project by its folder name, each a page entry that keeps or opens a new tab", () => {
    const html = renderToStaticMarkup(view({ shown: "p-2" }));
    expect(html).toMatch(/^<aside class="projects-view" aria-label="Projects list">/);
    expect(html).toContain(">Projects</h2>");
    const rows = html.match(/<button[^>]*class="projects-view-item"[^>]*>/g) ?? [];
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toContain('data-page-tab-choice=""');
    expect(rows[0]).toContain('title="/work/alpha"');
    expect(rows[0]).not.toContain("aria-current");
    // The project whose page is on show is marked.
    expect(rows[1]).toContain('aria-current="page"');
    expect(html).toContain(">alpha</span>");
    expect(html).toContain(">beta</span>");
    expect(html).toContain("Select Project");
  });

  it("says there are no projects yet, and still offers Select Project", () => {
    const html = renderToStaticMarkup(view({ list: [] }));
    expect(html).toContain("No projects yet");
    expect(html).not.toContain("projects-view-item");
    expect(html).toContain("Select Project");
  });

  it("opens a project's page when its row is chosen, and the project chosen in the selector", () => {
    const open = vi.fn();
    const select = vi.fn();
    const tree = ProjectsList({
      projects: { list: [alpha, beta], shown: "p-1", open },
      onSelectProject: select,
    });
    const rows = find(
      tree,
      (element) => (element.props as { className?: string }).className === "projects-view-item",
    ) as ReactElement<{ onClick(): void }>[];
    rows[1]?.props.onClick();
    expect(open).toHaveBeenCalledWith("p-2");
    const [button] = find(tree, (element) => element.type === SelectProjectButton) as ReactElement<{
      onClick(): void;
    }>[];
    button?.props.onClick();
    expect(select).toHaveBeenCalledWith({ selected: "p-1", onChoose: open });
  });

  it("asks the app's one Project Selector for a project", () => {
    const select = vi.fn();
    const html = renderToStaticMarkup(
      <ProjectSelectorContext.Provider value={select}>{view()}</ProjectSelectorContext.Provider>,
    );
    expect(html).toContain("Select Project");
  });

  it("names the project a page tab shows, the chosen one while listed or else the first", () => {
    expect(shownProjectId([alpha, beta], "p-2")).toBe("p-2");
    expect(shownProjectId([alpha, beta], "gone")).toBe("p-1");
    expect(shownProjectId([alpha, beta], null)).toBe("p-1");
    expect(shownProjectId([], "p-2")).toBeUndefined();
    expect(projectTabLabels([alpha, beta])).toEqual(
      new Map([
        ["page:projects:p-1", "alpha"],
        ["page:projects:p-2", "beta"],
      ]),
    );
  });

  it("opens a project chosen before the snapshot lists it only once it is listed", () => {
    const open = vi.fn();
    const opener = new ListedProjectOpener(open);
    // A listed project opens at once.
    opener.request("p-2", [alpha, beta], "db", "chat");
    expect(open).toHaveBeenLastCalledWith("p-2");
    // A project just added in the Project Selector is not listed yet: opening it now would show
    // the first project's page until the snapshot lists it, so the choice waits instead.
    opener.request("p-new", [alpha, beta], "db", "chat");
    expect(open).toHaveBeenCalledTimes(1);
    opener.listed([alpha, beta], "db", "chat");
    expect(open).toHaveBeenCalledTimes(1);
    opener.listed([alpha, beta, { id: "p-new", path: "/work/new", active: false }], "db", "chat");
    expect(open).toHaveBeenLastCalledWith("p-new");
    // It opens once: later snapshots that still list it open nothing more.
    opener.listed([alpha, beta, { id: "p-new", path: "/work/new", active: false }], "db", "chat");
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("drops a waiting project choice for another database or a later choice", () => {
    const open = vi.fn();
    const opener = new ListedProjectOpener(open);
    opener.request("p-new", [alpha], "db", "chat");
    opener.listed([alpha, { id: "p-new", path: "/n", active: false }], "other", "chat");
    opener.listed([alpha, { id: "p-new", path: "/n", active: false }], "db", "chat");
    expect(open).not.toHaveBeenCalled();
    opener.request("p-late", [alpha], "db", "chat");
    opener.request("p-1", [alpha], "db", "chat");
    opener.listed([alpha, { id: "p-late", path: "/l", active: false }], "db", "chat");
    expect(open.mock.calls).toEqual([["p-1"]]);
  });

  it("drops a waiting project choice once another page is on show, so it never pulls the user back", () => {
    const open = vi.fn();
    const opener = new ListedProjectOpener(open);
    const listed = [alpha, { id: "p-new", path: "/n", active: false }];
    // Chosen while Chats showed, then Settings was opened before the snapshot listed it.
    opener.request("p-new", [alpha], "db", "chat");
    opener.listed([alpha], "db", "settings");
    opener.listed(listed, "db", "settings");
    opener.listed(listed, "db", "chat");
    expect(open).not.toHaveBeenCalled();
    // Still on the page it was chosen from, it opens as before.
    opener.request("p-new", [alpha], "db", "chat");
    opener.listed(listed, "db", "chat");
    expect(open).toHaveBeenCalledWith("p-new");
  });
});
