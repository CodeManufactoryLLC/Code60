import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { GithubProjectOverview } from "../../../bridge/index.js";
import { ProjectChats } from "./project-chats.js";
import {
  githubTabView,
  mergedNewestFirst,
  type ProjectGithubRead,
  ProjectIssues,
  ProjectPullRequests,
  projectGithubApi,
} from "./project-github.js";
import { projectTabs, readsGithub, shownProjectTab } from "./project-tabs.js";

const overview = (extra: Partial<GithubProjectOverview> = {}): GithubProjectOverview => ({
  projectId: "p1",
  state: "ready",
  problem: null,
  repository: { owner: "acme", name: "app" },
  pullRequests: [],
  mergedPullRequests: [],
  issues: [],
  checkedAt: 1,
  ...extra,
});
const ready = (extra: Partial<GithubProjectOverview> = {}): ProjectGithubRead => ({
  state: "ready",
  overview: overview(extra),
});
const merged = (number: number, mergedAt: string) => ({
  number,
  title: `Merged ${number}`,
  author: "ana",
  branch: `topic-${number}`,
  base: "main",
  mergedAt,
});
const pulls = (read: ProjectGithubRead) =>
  renderToStaticMarkup(<ProjectPullRequests read={read} name="app" onRetry={() => {}} />);
const issues = (read: ProjectGithubRead) =>
  renderToStaticMarkup(<ProjectIssues read={read} name="app" onRetry={() => {}} />);

describe("a project's tabs", () => {
  it("shows Specs always and the rest only with what they need", () => {
    expect(projectTabs({ github: false, chats: false, settings: false })).toEqual(["specs"]);
    expect(projectTabs({ github: true, chats: true, settings: true })).toEqual([
      "specs",
      "pulls",
      "issues",
      "chats",
      "settings",
    ]);
    expect(projectTabs({ github: false, chats: true, settings: false })).toEqual([
      "specs",
      "chats",
    ]);
    expect(shownProjectTab(["specs", "chats"], "chats")).toBe("chats");
    expect(shownProjectTab(["specs"], "pulls")).toBe("specs");
    expect(["specs", "pulls", "issues", "chats", "settings"].filter(readsGithub as never)).toEqual([
      "pulls",
      "issues",
    ]);
  });
});

describe("a project's GitHub tabs", () => {
  it("gives each state without a repository the GitHub page's line", () => {
    expect(githubTabView({ state: "loading" }, "app", "issues")).toEqual({ kind: "loading" });
    expect(githubTabView(ready({ state: "not-connected" }), "app", "pull requests")).toEqual({
      kind: "line",
      text: "GitHub is not connected",
    });
    expect(githubTabView(ready({ state: "no-remote" }), "app", "issues")).toEqual({
      kind: "line",
      text: "This project has no origin remote",
    });
    expect(githubTabView(ready({ state: "not-github" }), "app", "issues")).toEqual({
      kind: "line",
      text: "The origin remote is not a github.com repository",
    });
    expect(pulls(ready({ state: "not-connected" }))).toContain(
      '<p class="project-tab-line" role="status">GitHub is not connected</p>',
    );
    expect(pulls({ state: "loading" })).toContain("Reading GitHub…");
  });

  it("names the project and the problem when a read fails", () => {
    expect(
      githubTabView(ready({ state: "failed", problem: "rate-limited" }), "app", "pull requests"),
    ).toEqual({
      kind: "failed",
      title: "Could not read app's pull requests.",
      message: "GitHub rate limit reached",
    });
    expect(githubTabView(ready({ state: "no-project" }), "app", "issues")).toEqual({
      kind: "failed",
      title: "Could not read app's issues.",
      message: undefined,
    });
    expect(
      githubTabView({ state: "failed", error: "The backend stopped." }, "app", "issues"),
    ).toEqual({
      kind: "failed",
      title: "Could not read app's issues.",
      message: "The backend stopped.",
    });
    // A ready read without a repository is a failure too.
    expect(githubTabView(ready({ repository: null }), "app", "issues").kind).toBe("failed");
    const html = pulls(ready({ state: "failed", problem: "network" }));
    expect(html).toContain("Could not read app&#x27;s pull requests.");
    expect(html).toContain("Could not reach GitHub");
    expect(html).toContain("Retry");
  });

  it("lists open pull requests with checks, then merged ones newest first, each linking to GitHub", () => {
    const html = pulls(
      ready({
        pullRequests: [
          {
            number: 7,
            title: "Add search",
            author: null,
            draft: false,
            branch: "search",
            base: "main",
            updatedAt: "2026-12-10T10:00:00.000Z",
            head: "a".repeat(40),
            checks: { state: "failure", total: 3, failed: 1, pending: 1 },
          },
        ],
        mergedPullRequests: [
          merged(5, "2026-12-01T00:00:00.000Z"),
          merged(6, "2026-12-09T00:00:00.000Z"),
        ],
      }),
    );
    expect(html).toContain('href="https://github.com/acme/app/pull/7"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain(">Add search</a>");
    expect(html).toContain("search into main");
    expect(html).toContain("Unknown");
    expect(html).toContain("1 of 3, 1 running");
    expect(html).toContain("Open pull requests");
    expect(html).toContain("Merged pull requests");
    expect(html.indexOf("Merged 6")).toBeLessThan(html.indexOf("Merged 5"));
    expect(html).toContain('href="https://github.com/acme/app/pull/5"');
    expect(html).not.toContain("No open pull requests");

    const empty = pulls(ready());
    expect(empty).toContain("No open pull requests");
    expect(empty).toContain("No merged pull requests");
  });

  it("sorts merged pull requests newest first, an unreadable date last", () => {
    expect(
      mergedNewestFirst([
        merged(1, "bad"),
        merged(2, "2026-12-01T00:00:00.000Z"),
        merged(3, "2026-12-05T00:00:00.000Z"),
      ]).map((pull) => pull.number),
    ).toEqual([3, 2, 1]);
  });

  it("lists open issues, each title linking to GitHub", () => {
    const html = issues(
      ready({
        issues: [
          {
            number: 9,
            title: "Crash on start",
            author: "bo",
            labels: ["bug", "p1"],
            comments: 2,
            updatedAt: "2026-12-10T10:00:00.000Z",
          },
          {
            number: 10,
            title: "Docs",
            author: "cy",
            labels: [],
            comments: 0,
            updatedAt: "2026-12-10T10:00:00.000Z",
          },
        ],
      }),
    );
    expect(html).toContain('href="https://github.com/acme/app/issues/9"');
    expect(html).toContain(">Crash on start</a>");
    expect(html).toContain("bug, p1");
    expect(html).toContain("None");
    expect(issues(ready())).toContain("No open issues");
    expect(issues(ready({ state: "no-remote" }))).toContain("This project has no origin remote");
  });

  it("reads through the client's github-projects, one adapter per client", async () => {
    expect(projectGithubApi({})).toBeUndefined();
    const result = { databaseEpoch: 1, projects: [] };
    const client = { githubProjects: vi.fn(async () => result) };
    const api = projectGithubApi(client);
    expect(projectGithubApi(client)).toBe(api);
    await expect(api?.read({ projectIds: ["p1"], databaseEpoch: 1 })).resolves.toBe(result);
    expect(client.githubProjects).toHaveBeenCalledWith({ projectIds: ["p1"], databaseEpoch: 1 });
  });
});

describe("a project's Chats tab", () => {
  it("lists the project's chats as rows, or says why there are none", () => {
    const html = renderToStaticMarkup(
      <ProjectChats
        chats={[
          { id: "c1", title: "Chat 1" },
          { id: "c2", title: "Fix login" },
        ]}
        onOpen={() => {}}
      />,
    );
    expect(html).toContain("Chat 1");
    expect(html).toContain("Fix login");
    expect(html).toContain("<button");
    expect(renderToStaticMarkup(<ProjectChats chats={[]} onOpen={() => {}} />)).toContain(
      "No chats yet",
    );
    expect(renderToStaticMarkup(<ProjectChats chats={undefined} onOpen={() => {}} />)).toContain(
      "This project is not open",
    );
  });

  it("opens a chat from its row", () => {
    const onOpen = vi.fn();
    const tree = ProjectChats({ chats: [{ id: "c1", title: "Chat 1" }], onOpen }) as {
      props: { children: { props: { onClick(): void } }[] };
    };
    tree.props.children[0]?.props.onClick();
    expect(onOpen).toHaveBeenCalledWith("c1");
  });
});
