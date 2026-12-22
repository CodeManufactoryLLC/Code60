import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { GithubIssue, GithubProjectOverview, ProjectTask } from "../../../bridge/index.js";
import { ProjectChats } from "./project-chats.js";
import {
  githubTabView,
  type IssueSpecs,
  issueActions,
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
    // GitHub's own words, redacted by the backend, follow the fixed reason.
    expect(
      githubTabView(
        ready({ state: "failed", problem: "forbidden", detail: "Resource not accessible" }),
        "app",
        "issues",
      ),
    ).toMatchObject({ message: expect.stringMatching(/GitHub said: Resource not accessible$/) });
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

describe("Make spec on the Issues tab", () => {
  const issue = (number: number): GithubIssue => ({
    number,
    title: `Issue ${number}`,
    author: "bo",
    labels: [],
    comments: 0,
    updatedAt: "2026-12-10T10:00:00.000Z",
  });
  const spec = { id: "t1", specId: "s1", issue: { number: 9 } } as ProjectTask;
  const specs = (extra: Partial<IssueSpecs> = {}): IssueSpecs => ({
    of: (number) => (number === 9 ? spec : undefined),
    loaded: true,
    busy: false,
    make: vi.fn(),
    open: vi.fn(),
    ...extra,
  });

  it("offers Open spec for an issue with a spec and Make spec for one without", () => {
    const handlers = specs();
    const [open] = issueActions(issue(9), handlers);
    expect(open).toMatchObject({ id: "open-spec", label: "Open spec", disabled: false });
    open?.run();
    expect(handlers.open).toHaveBeenCalledWith(spec);
    const [make] = issueActions(issue(10), handlers);
    expect(make).toMatchObject({ id: "make-spec", label: "Make spec", disabled: false });
    make?.run();
    expect(handlers.make).toHaveBeenCalledWith(issue(10));
  });

  it("waits for the project's specs, and for a pending change, before Make spec", () => {
    // Unread specs cannot tell whether the issue has one, so nothing is offered to open yet.
    expect(issueActions(issue(9), specs({ loaded: false }))).toMatchObject([
      { label: "Make spec", disabled: true },
    ]);
    expect(issueActions(issue(10), specs({ busy: true }))).toMatchObject([
      { label: "Make spec", disabled: true },
    ]);
    const { open: _open, ...unopenable } = specs();
    expect(issueActions(issue(9), unopenable)).toMatchObject([
      { label: "Open spec", disabled: true },
    ]);
  });

  it("ends each issue row in its Actions menu only when specs are given", () => {
    const read = ready({ issues: [issue(9), issue(10)] });
    const html = renderToStaticMarkup(
      <ProjectIssues read={read} name="app" onRetry={() => {}} specs={specs()} />,
    );
    expect(html).toContain('aria-label="Actions for #9"');
    expect(html).toContain('aria-label="Actions for #10"');
    expect(issues(read)).not.toContain("Actions for #9");
    expect(
      renderToStaticMarkup(
        <ProjectIssues read={ready()} name="app" onRetry={() => {}} specs={specs()} />,
      ),
    ).toContain('colSpan="6"');
  });

  it("reads one issue through the client's github-issue when it can", async () => {
    const text = { number: 9, title: "Issue 9", body: "Body", bodyTruncated: false };
    const client = {
      githubProjects: vi.fn(async () => ({ databaseEpoch: 1, projects: [] })),
      githubIssue: vi.fn(async () => text),
    };
    const api = projectGithubApi(client);
    await expect(api?.issue?.({ projectId: "p1", databaseEpoch: 1, number: 9 })).resolves.toBe(
      text,
    );
    expect(client.githubIssue).toHaveBeenCalledWith({
      projectId: "p1",
      databaseEpoch: 1,
      number: 9,
    });
    expect(projectGithubApi({ githubProjects: client.githubProjects })?.issue).toBeUndefined();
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
    expect(html).toContain("<table");
    expect(html).toContain('aria-label="Chats"');
    expect(html).toContain('scope="col"');
    expect(html).toContain(">Chat<");
    expect(html.indexOf("Chat 1")).toBeLessThan(html.indexOf("Fix login"));
    expect(html).toContain("<button");
    expect(renderToStaticMarkup(<ProjectChats chats={[]} onOpen={() => {}} />)).toContain(
      "No chats yet",
    );
    expect(renderToStaticMarkup(<ProjectChats chats={undefined} onOpen={() => {}} />)).toContain(
      "This project is not open",
    );
  });

  it("opens duplicate titles by the ID of the activated row", () => {
    const onOpen = vi.fn();
    const tree = ProjectChats({
      chats: [
        { id: "c1", title: "Same title" },
        { id: "c2", title: "Same title" },
      ],
      onOpen,
    });
    // TableContainer → Table → TableBody → rows → cell → native Carbon button.
    const rows = tree.props.children.props.children[1].props.children;
    for (const row of rows) row.props.children.props.children.props.onClick();
    expect(onOpen.mock.calls).toEqual([["c1"], ["c2"]]);
  });
});
