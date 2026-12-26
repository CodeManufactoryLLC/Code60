import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type {
  ApplicationClient,
  GithubConnectionState,
  GithubIssue,
  GithubOverview,
  GithubPullRequest,
  GithubRepositories,
  GithubWrite,
} from "../bridge/index.js";
import { type GithubView, initialGithubView } from "./github-model.js";
import {
  filterGithubIssues,
  filterGithubPullRequests,
  GithubContent,
  type GithubDialog,
  GithubPage,
  githubAppInstallUrl,
  githubCount,
  githubIssueActions,
  githubIssueColumns,
  githubPullRequestActions,
  githubPullRequestColumns,
  sortGithubRows,
} from "./github-page.js";
import { PRIVACY_POLICY_URL } from "./sharing-notice.js";

const connected: GithubConnectionState = {
  status: "connected",
  account: { login: "octo", name: "Octo Cat" },
  problem: null,
};
const pulls: GithubPullRequest[] = [
  {
    number: 7,
    title: "Add <b>widgets</b>",
    author: "octo",
    draft: true,
    branch: "feature",
    base: "main",
    updatedAt: "2026-11-05T15:00:00Z",
    head: "0000000000000000000000000000000000000001",
    checks: { state: "failure", total: 12, failed: 2, pending: 1 },
  },
  {
    number: 8,
    title: "No checks read",
    author: null,
    draft: false,
    branch: "other",
    base: "main",
    updatedAt: "2026-11-05T15:00:00Z",
    head: "0000000000000000000000000000000000000002",
    checks: null,
  },
  {
    number: 9,
    title: "Green build",
    author: "hubber",
    draft: false,
    branch: "green",
    base: "release",
    updatedAt: "2026-11-05T15:00:00Z",
    head: "0000000000000000000000000000000000000003",
    checks: { state: "success", total: 4, failed: 0, pending: 0 },
  },
  {
    number: 10,
    title: "Still running",
    author: "hubber",
    draft: false,
    branch: "slow",
    base: "main",
    updatedAt: "",
    head: "0000000000000000000000000000000000000004",
    checks: { state: "pending", total: 5, failed: 0, pending: 3 },
  },
  {
    number: 11,
    title: "Nothing to run",
    author: "hubber",
    draft: false,
    branch: "docs",
    base: "main",
    updatedAt: "not a date",
    head: "0000000000000000000000000000000000000005",
    checks: { state: "none", total: 0, failed: 0, pending: 0 },
  },
];
const issues: GithubIssue[] = [
  {
    number: 3,
    title: "Broken thing",
    author: "hubber",
    labels: ["bug", "help wanted"],
    comments: 4,
    updatedAt: "2026-11-04T15:00:00Z",
  },
  {
    number: 4,
    title: "Quiet one",
    author: null,
    labels: [],
    comments: 0,
    updatedAt: "2026-11-04T15:00:00Z",
  },
];
const overview: GithubOverview = {
  state: "ready",
  problem: null,
  repository: { owner: "acme", name: "widgets" },
  checkedAt: Date.now(),
  pullRequests: pulls,
  issues,
};
const WIDGETS = "11111111-1111-4111-8111-111111111111";
const one: GithubRepositories = {
  databaseEpoch: 1,
  repositories: [
    {
      repository: overview.repository as { owner: string; name: string },
      projects: [{ projectId: WIDGETS, label: "widgets" }],
    },
  ],
  otherProjects: 0,
  noRemote: [],
};
const several: GithubRepositories = {
  databaseEpoch: 1,
  repositories: [
    {
      repository: { owner: "acme", name: "api" },
      projects: [
        { projectId: "22222222-2222-4222-8222-222222222222", label: "api" },
        { projectId: "33333333-3333-4333-8333-333333333333", label: "api-hotfix" },
      ],
    },
    ...one.repositories,
  ],
  otherProjects: 1,
  noRemote: [],
};
const render = (view: Partial<GithubView>, dialog: GithubDialog = null, writes = false) =>
  renderToStaticMarkup(
    <GithubContent
      view={{ ...initialGithubView, ...view }}
      dialog={dialog}
      onDisconnect={() => {}}
      onSignIn={() => {}}
      onRefresh={() => {}}
      onSelect={() => {}}
      onDialog={() => {}}
      {...(writes ? { onWrite: async () => null, onDismissNotice: () => {} } : {})}
    />,
  );
const shown = (view: Partial<GithubView> = {}, dialog: GithubDialog = null, writes = false) =>
  render(
    { connection: connected, repositories: one, selected: "acme/widgets", overview, ...view },
    dialog,
    writes,
  );
/** UX-3.2.1: no em dashes or middle dots in application prose. */
const plain = (html: string) => expect(html).not.toMatch(/[—·]/);

it("shows only progress or a retry while the connection is unknown or could not be read", () => {
  const loading = render({});
  expect(loading).toContain("Checking connection…");
  expect(loading).not.toContain("<form");
  expect(loading).not.toContain("Last checked");
  const failed = render({ connection: "failed" });
  expect(failed).toContain("Could not read the GitHub connection");
  expect(failed).toContain(">Retry<");
  expect(failed).not.toContain("<form");
  // The container renders the same loading state before any request answers.
  expect(
    renderToStaticMarkup(<GithubPage api={{} as ApplicationClient} active={false} />),
  ).toContain("Checking connection…");
  plain(loading + failed);
});

it("offers only GitHub sign-in while not connected", () => {
  const missing = {
    status: "missing",
    account: null,
    problem: null,
    app: { slug: "code60" },
  } as const;
  const html = render({ connection: missing });
  expect(html).toContain(">Sign In with GitHub<");
  // No token is ever typed into the page.
  for (const absent of ["<form", 'type="password"', "Personal access token", "Replace Token"])
    expect(html).not.toContain(absent);
  // Nothing to refresh or remove, and no repository, before a sign-in exists.
  for (const absent of [
    "Last checked",
    ">Actions<",
    "Repository",
    "Pull Requests",
    "kept in memory",
  ])
    expect(html).not.toContain(absent);
  // The page owns its layout instead of borrowing another page's classes.
  for (const borrowed of ["providers-page", "openrouter-key", "provider-row", "navigation-list"])
    expect(html).not.toContain(borrowed);
  for (const status of ["locked", "unavailable"] as const) {
    const noKeychain = render({ connection: { ...missing, status } });
    expect(noKeychain).toContain(">Sign In Until Restart<");
    expect(noKeychain).toContain(`Keychain ${status}.`);
    expect(noKeychain).toContain("The sign-in is kept in memory until restart.");
  }
  const refused = render({
    connection: missing,
    changeError: "The system keychain is locked.",
  });
  expect(refused).toContain("The system keychain is locked.");
  // A build without the Code60 GitHub App says it cannot sign in, and offers nothing else.
  const noApp = render({ connection: { status: "missing", account: null, problem: null } });
  expect(noApp).toContain("This build of Code60 cannot sign in to GitHub");
  expect(noApp).not.toContain("Sign In with GitHub");
  plain(html + refused + noApp);
});

it("says where a Code60 container keeps the sign-in before asking for it", () => {
  const connection = {
    status: "unavailable",
    account: null,
    problem: null,
    app: { slug: "code60" },
    containerStorage: true,
  } as const;
  const html = renderToStaticMarkup(
    <GithubContent
      view={{ ...initialGithubView, connection }}
      onDisconnect={() => {}}
      onSignIn={() => {}}
      onSignInUntilRestart={() => {}}
      onRefresh={() => {}}
      onSelect={() => {}}
      onDialog={() => {}}
    />,
  );
  expect(html).toContain(">Sign In with GitHub<");
  expect(html).toContain(">Sign In Until Restart<");
  expect(html).toContain("This container has no keychain.");
  expect(html).toContain("which programs in the container, agents included, can read.");
  expect(html).not.toContain("kept in memory until restart");
  const kept = shown({ connection: { ...connected, status: "container", containerStorage: true } });
  expect(kept).toContain("Kept in this container&#x27;s private storage");
  plain(html + kept);
});

it("summarizes the connection and keeps Disconnect under Actions", () => {
  const html = shown();
  expect(html).toContain('aria-label="GitHub connection"');
  expect(html).toContain("Octo Cat (octo)");
  expect(html).toContain("Saved in the system keychain");
  expect(html).toContain("Last checked:");
  expect(html).toContain(">Actions<");
  expect(html).not.toContain("Replace Token");
  expect(html).not.toContain("<form");
  expect(html).not.toContain('type="password"');
  expect(shown({ connection: { ...connected, status: "temporary" } })).toContain(
    "Kept in memory until the backend restarts",
  );
  expect(shown({ connection: { ...connected, account: { login: "octo", name: null } } })).toContain(
    ">octo<",
  );
  plain(html);
});

it("keeps a rejected sign-in removable and reads nothing with it", () => {
  const html = shown({ connection: { ...connected, account: null, problem: "unauthorized" } });
  expect(html).toContain("GitHub no longer accepts this sign-in");
  expect(html).toContain("Actions");
  expect(html).not.toContain("Replace Token");
  // It does not look healthy: no account, no repository, no lists.
  for (const absent of ["Octo Cat", "Pull Requests", "Open on GitHub", "<table"])
    expect(html).not.toContain(absent);
  const offline = shown({ connection: { ...connected, problem: "network" } });
  expect(offline).toContain("Could not reach GitHub");
  expect(offline).toContain(">Retry<");
  expect(offline).not.toContain("<table");
});

it("names the single repository, and offers a switcher only when several are open", () => {
  const single = shown();
  expect(single).toContain('<h2 class="github-repository-name">acme/widgets</h2>');
  expect(single).not.toContain("<select");
  expect(single).toContain('href="https://github.com/acme/widgets"');
  expect(single).toContain(">Open on GitHub<");

  const html = shown({ repositories: several });
  expect(html).toContain("<select");
  expect(html).toMatch(/<label[^>]*>Repository<\/label>/);
  // Projects sharing a repository are one entry that names them; the selected one is marked.
  expect(html).toContain('<option value="acme/api">acme/api (api, api-hotfix)</option>');
  expect(html).toMatch(/<option value="acme\/widgets" selected="">acme\/widgets<\/option>/);
  expect(html).not.toContain("github-repository-name");
  // No path, project identity or epoch is rendered into the page.
  expect(html).not.toContain(WIDGETS);
  // The switcher waits for the read in flight.
  expect(shown({ repositories: several, refreshing: true })).toMatch(/<select[^>]*disabled=""/);
  plain(html);
});

it("lists pull requests with status, branch, check counts and links built from the repository", () => {
  const html = shown();
  expect(html).toContain("Pull Requests (5)");
  expect(html).toContain("Issues (2)");
  expect(html).toContain('aria-label="Open pull requests"');
  for (const header of [
    "Number",
    "Pull Request",
    "Status",
    "Branch",
    "Author",
    "Checks",
    "Updated",
  ])
    expect(html).toContain(`>${header}<`);
  expect(html).toContain('href="https://github.com/acme/widgets/pull/7"');
  expect(html).toContain('rel="noopener noreferrer"');
  expect(html).toContain('target="_blank"');
  // GitHub text is rendered as text, never as markup.
  expect(html).toContain(">Add &lt;b&gt;widgets&lt;/b&gt;</a>");
  // The number has its own column and is not part of the link.
  expect(html).toMatch(/<td[^>]*github-cell-id[^>]*>#7<\/td>/);
  expect(html).toContain(">Draft<");
  expect(html).toContain(">Open<");
  expect(html).toContain("feature into main");
  expect(html).toContain("green into release");
  // Checks say what happened in words with counts, not by color alone.
  expect(html).toMatch(/Failed.*2 of 12, 1 running/s);
  expect(html).toMatch(/Passed.*4 of 4/s);
  expect(html).toMatch(/Running.*3 of 5/s);
  expect(html).toContain("No checks");
  expect(html).toContain("Not read");
  expect(html).toContain('<time dateTime="2026-11-05T15:00:00Z">November 5th, 2026');
  // A missing author or date is said in words (the date helper's default is an em dash).
  expect(html.match(/>Unknown</g)?.length).toBeGreaterThanOrEqual(3);
  // UX-4.1.4: attributes are text, never tag pills.
  expect(html).not.toContain("cds--tag");
  plain(html);
});

it("lists issues with labels as text and comment counts", () => {
  const html = shown();
  expect(html).toContain('aria-label="Open issues"');
  for (const header of ["Number", "Issue", "Labels", "Comments"])
    expect(html).toContain(`>${header}<`);
  expect(html).toContain('href="https://github.com/acme/widgets/issues/3"');
  expect(html).toContain(">Broken thing</a>");
  expect(html).toMatch(/<td[^>]*github-cell-id[^>]*>#3<\/td>/);
  expect(html).toContain(">bug, help wanted<");
  expect(html).toContain(">None<");
  expect(html).toContain('<time dateTime="2026-11-04T15:00:00Z">November 4th, 2026');
  expect(html).toContain("Filter issues");
  expect(html).toContain("Filter pull requests");
});

it("says so in the table when a list is empty, and marks a count at the read limit", () => {
  const empty = shown({ overview: { ...overview, pullRequests: [], issues: [] } });
  expect(empty).toContain("Pull Requests (0)");
  expect(empty).toContain("No open pull requests");
  expect(empty).toContain("No open issues");
  expect(githubCount(0)).toBe("0");
  expect(githubCount(29)).toBe("29");
  // One read returns at most 30, so a full list may be longer.
  expect(githubCount(30)).toBe("30+");
  const full = shown({
    overview: {
      ...overview,
      issues: Array.from({ length: 30 }, (_, index) => ({
        ...issues[1],
        number: index + 1,
      })) as GithubIssue[],
    },
  });
  expect(full).toContain("Issues (30+)");
});

it("filters pull requests and issues by what their rows show", () => {
  const numbers = (rows: readonly { number: number }[]) => rows.map((row) => row.number);
  expect(numbers(filterGithubPullRequests(pulls, ""))).toEqual([7, 8, 9, 10, 11]);
  expect(numbers(filterGithubPullRequests(pulls, "  WIDGETS "))).toEqual([7]);
  expect(numbers(filterGithubPullRequests(pulls, "#9"))).toEqual([9]);
  expect(numbers(filterGithubPullRequests(pulls, "release"))).toEqual([9]);
  expect(numbers(filterGithubPullRequests(pulls, "octo"))).toEqual([7]);
  expect(numbers(filterGithubPullRequests(pulls, "draft"))).toEqual([7]);
  expect(numbers(filterGithubPullRequests(pulls, "nothing matches"))).toEqual([]);
  expect(numbers(filterGithubIssues(issues, "help"))).toEqual([3]);
  expect(numbers(filterGithubIssues(issues, "QUIET"))).toEqual([4]);
  expect(numbers(filterGithubIssues(issues, "#4"))).toEqual([4]);
  expect(numbers(filterGithubIssues(issues, "hubber"))).toEqual([3]);
  expect(numbers(filterGithubIssues(issues, "zzz"))).toEqual([]);
});

it("sorts by any column in either direction, with unknown values last", () => {
  const order = (column: string, descending = false) =>
    sortGithubRows(pulls, githubPullRequestColumns, { column, descending }).map(
      (pull) => pull.number,
    );
  expect(order("Number")).toEqual([7, 8, 9, 10, 11]);
  expect(order("Number", true)).toEqual([11, 10, 9, 8, 7]);
  // Text ignores case; "Add", "Green", "No", "Nothing", "Still".
  expect(order("Pull Request")).toEqual([7, 9, 8, 11, 10]);
  expect(order("Pull Request", true)).toEqual([10, 11, 8, 9, 7]);
  // Equal values keep the order GitHub returned them in.
  expect(order("Status")).toEqual([7, 8, 9, 10, 11]);
  expect(order("Status", true)).toEqual([8, 9, 10, 11, 7]);
  expect(order("Branch")).toEqual([11, 7, 9, 8, 10]);
  // An unknown author is last in both directions.
  expect(order("Author")).toEqual([9, 10, 11, 7, 8]);
  expect(order("Author", true)).toEqual([7, 9, 10, 11, 8]);
  // Ascending puts what needs attention first; checks that were not read are last either way.
  expect(order("Checks")).toEqual([7, 10, 9, 11, 8]);
  expect(order("Checks", true)).toEqual([11, 9, 10, 7, 8]);
  // Rows without a usable date are last either way.
  expect(order("Updated", true)).toEqual([7, 8, 9, 10, 11]);
  expect(order("Updated")).toEqual([7, 8, 9, 10, 11]);
  // An unknown column leaves the order alone and never mutates the list.
  expect(order("Nope")).toEqual([7, 8, 9, 10, 11]);
  expect(pulls.map((pull) => pull.number)).toEqual([7, 8, 9, 10, 11]);

  const dated = [
    { ...pulls[0], number: 1, updatedAt: "2026-11-01T00:00:00Z" },
    { ...pulls[0], number: 2, updatedAt: "2026-11-03T00:00:00Z" },
    { ...pulls[0], number: 3, updatedAt: "2026-11-02T00:00:00Z" },
  ] as GithubPullRequest[];
  const byDate = (descending: boolean) =>
    sortGithubRows(dated, githubPullRequestColumns, { column: "Updated", descending }).map(
      (pull) => pull.number,
    );
  expect(byDate(true)).toEqual([2, 3, 1]);
  expect(byDate(false)).toEqual([1, 3, 2]);

  const issueOrder = (column: string, descending = false) =>
    sortGithubRows(issues, githubIssueColumns, { column, descending }).map((issue) => issue.number);
  expect(issueOrder("Number", true)).toEqual([4, 3]);
  expect(issueOrder("Issue")).toEqual([3, 4]);
  expect(issueOrder("Comments")).toEqual([4, 3]);
  expect(issueOrder("Comments", true)).toEqual([3, 4]);
  // An issue without labels is last in both directions.
  expect(issueOrder("Labels")).toEqual([3, 4]);
  expect(issueOrder("Labels", true)).toEqual([3, 4]);
  // Numbers inside text sort as numbers, not character by character.
  const numbered = ["Fix 10", "Fix 9", "fix 2"].map((title, index) => ({
    ...issues[0],
    number: index,
    title,
  })) as GithubIssue[];
  expect(
    sortGithubRows(numbered, githubIssueColumns, { column: "Issue", descending: false }).map(
      (issue) => issue.title,
    ),
  ).toEqual(["fix 2", "Fix 9", "Fix 10"]);
});

it("offers every column as a sort and starts unsorted, in the order GitHub returns", () => {
  const html = shown();
  // Each column header is a sort control.
  expect(html.match(/cds--table-sort"|cds--table-sort /g)?.length).toBe(
    githubPullRequestColumns.length + githubIssueColumns.length,
  );
  // No column claims a direction until one is chosen, and the rows keep GitHub's order.
  expect(html.match(/aria-sort="none"/g)).toHaveLength(
    githubPullRequestColumns.length + githubIssueColumns.length,
  );
  expect(html).not.toMatch(/aria-sort="(ascending|descending)"/);
  expect([...html.matchAll(/github-cell-id[^>]*>#(\d+)</g)].map((match) => match[1])).toEqual([
    "7",
    "8",
    "9",
    "10",
    "11",
    "3",
    "4",
  ]);
});

it("states every repository state, read failure and listing failure in fixed text with a retry", () => {
  const base = { ...overview, repository: null, pullRequests: [], issues: [] };
  for (const [state, text] of [
    ["no-project", "No project is open"],
    ["no-remote", "This project has no origin remote"],
    ["not-github", "The origin remote is not a github.com repository"],
    ["not-connected", "GitHub is not connected"],
  ] as const) {
    const html = shown({ repositories: null, selected: null, overview: { ...base, state } });
    expect(html).toContain(text);
    expect(html).not.toContain("<table");
  }
  const none = shown({
    repositories: { databaseEpoch: 1, repositories: [], otherProjects: 2, noRemote: [] },
    selected: null,
    overview: null,
  });
  expect(none).toContain("No project has a github.com origin remote");
  expect(none).not.toContain("<table");

  const failed = shown({ overview: { ...overview, state: "failed", problem: "rate-limited" } });
  expect(failed).toContain("GitHub rate limit reached");
  expect(failed).toContain(">Retry<");
  expect(failed).not.toContain("<table");
  // The repository that failed is still named.
  expect(failed).toContain("acme/widgets");

  const thrown = shown({ overview: null, error: "Backend unavailable" });
  expect(thrown).toContain("Could not read the repository");
  expect(thrown).toContain("Backend unavailable");
  const listing = shown({
    repositories: null,
    selected: null,
    overview: null,
    listError: "Backend unavailable",
  });
  expect(listing).toContain("Could not read the projects");
  expect(listing).toContain(">Retry<");

  const reading = shown({ overview: null, refreshing: true });
  expect(reading).toContain("Reading repository…");
  // A refresh keeps the last lists on screen while it reads.
  const refreshing = shown({ refreshing: true });
  expect(refreshing).toContain("Reading repository…");
  expect(refreshing).toContain(">Add &lt;b&gt;widgets");
  plain(none + failed + thrown + listing + reading);
});

it("confirms a disconnect in a dialog", () => {
  const disconnect = shown({}, "disconnect");
  expect(disconnect).toContain("Disconnect GitHub?");
  expect(disconnect).toContain("cds--btn--danger");
  // A failed disconnect is reported on the page once its dialog has closed.
  expect(shown({ changeError: "Could not remove the GitHub sign-in" })).toContain(
    "Could not remove the GitHub sign-in",
  );
  plain(disconnect);
});

it("offers changes on each row only when the backend can make them", () => {
  expect(shown()).not.toContain("Actions for #7");
  const html = shown({}, null, true);
  expect(html).toContain('aria-label="Actions for #7"');
  expect(html).toContain('aria-label="Actions for #9"');
  expect(html).toContain('class="cds--visually-hidden">Actions<');
  // Busy while a change is under way or the connection is changing.
  expect(shown({ writing: true }, null, true)).toContain("Sending the change to GitHub…");
  plain(html);
});

it("lets each pull request and issue be commented on, merged, rerun or closed, as it allows", () => {
  const dialogs: unknown[] = [];
  const writes: GithubWrite[] = [];
  const onWrite = async (write: GithubWrite) => {
    writes.push(write);
    return null;
  };
  const [draft, unread] = pulls as [GithubPullRequest, GithubPullRequest];
  const actions = githubPullRequestActions(draft, false, (dialog) => dialogs.push(dialog), onWrite);
  expect(actions.map((action) => action.label)).toEqual([
    "Comment",
    "Merge",
    "Rerun Failed Checks",
    "Close",
  ]);
  const byId = (id: string, list = actions) => list.find((action) => action.id === id);
  expect(byId("merge")).toMatchObject({
    disabled: true,
    reason: "A draft pull request cannot be merged",
  });
  expect(byId("close")?.danger).toBe(true);
  // A rerun is one click on the head commit the list showed; nothing else is sent.
  byId("rerun-failed")?.run();
  expect(writes).toEqual([{ action: "rerun-failed", number: 7, head: draft.head }]);
  byId("comment")?.run();
  byId("close")?.run();
  expect(dialogs).toEqual([
    { kind: "comment", target: "pull", number: 7, title: draft.title },
    { kind: "close", target: "pull", number: 7, title: draft.title },
  ]);

  const other = githubPullRequestActions(unread, false, (dialog) => dialogs.push(dialog), onWrite);
  expect(byId("rerun-failed", other)).toMatchObject({
    disabled: true,
    reason: "No check has failed",
  });
  byId("merge", other)?.run();
  expect(dialogs.at(-1)).toEqual({
    kind: "merge",
    number: 8,
    title: unread.title,
    head: unread.head,
    branch: "other",
    base: "main",
  });
  const busy = githubPullRequestActions(unread, true, () => {}, onWrite);
  expect(busy.every((action) => action.disabled)).toBe(true);

  const issue = issues[0] as GithubIssue;
  const issueActions = githubIssueActions(issue, false, (dialog) => dialogs.push(dialog));
  expect(issueActions.map((action) => action.label)).toEqual(["Comment", "Close"]);
  byId("close", issueActions)?.run();
  expect(dialogs.at(-1)).toEqual({
    kind: "close",
    target: "issue",
    number: issue.number,
    title: issue.title,
  });
});

it("finishes a comment and confirms a merge or close in a dialog that names the item", () => {
  const comment = shown(
    {},
    { kind: "comment", target: "issue", number: 20, title: "Broken <i>thing</i>" },
    true,
  );
  expect(comment).toContain("Comment on Issue #20");
  expect(comment).toContain("Broken &lt;i&gt;thing&lt;/i&gt;");
  expect(comment).toContain("<textarea");
  expect(comment).not.toContain("Posted on GitHub");
  // Nothing typed yet: the submit waits for text.
  expect(comment).toMatch(/<button[^>]*disabled=""[^>]*>Comment<\/button>/);

  const merge = shown(
    {},
    {
      kind: "merge",
      number: 8,
      title: "No checks read",
      head: "0000000000000000000000000000000000000002",
      branch: "other",
      base: "main",
    },
    true,
  );
  expect(merge).toContain("Merge Pull Request #8?");
  expect(merge).toContain("Merges other into main at commit 0000000.");
  expect(merge).toContain("Squash and merge");
  expect(merge).toContain(">Merge<");

  const close = shown(
    {
      writeNotice: {
        kind: "error",
        text: "Could not close pull request #8: Could not reach GitHub",
      },
    },
    { kind: "close", target: "pull", number: 8, title: "No checks read" },
    true,
  );
  expect(close).toContain("Close Pull Request #8?");
  expect(close).toContain("cds--btn--danger");
  // A refusal shows in the open dialog, not twice.
  expect(close.match(/Could not close pull request #8/g)).toHaveLength(1);
  plain(comment + merge + close);
});

it("sends an open dialog's change through the write bound to the repository it opened for", () => {
  const onWrite = async () => null;
  const onDialogWrite = async () => null;
  const props = {
    view: {
      ...initialGithubView,
      connection: connected,
      repositories: one,
      selected: "acme/widgets",
      overview,
    },
    dialog: { kind: "close", target: "issue", number: 12, title: "Stale" } as GithubDialog,
    onDisconnect: () => {},
    onRefresh: () => {},
    onSelect: () => {},
    onDialog: () => {},
    onWrite,
  };
  const dialogWrite = (tree: ReactNode): unknown => {
    if (!isValidElement(tree)) return undefined;
    const element = tree as ReactElement<{
      dialog?: unknown;
      onWrite?: unknown;
      children?: ReactNode;
    }>;
    if (element.props.dialog && element.props.onWrite) return element.props.onWrite;
    for (const child of Children.toArray(element.props.children)) {
      const found = dialogWrite(child);
      if (found) return found;
    }
    return undefined;
  };
  expect(dialogWrite(GithubContent({ ...props, onDialogWrite }))).toBe(onDialogWrite);
  // Without a bound write the dialog uses the page's.
  expect(dialogWrite(GithubContent(props))).toBe(onWrite);
});

it("reports a change's outcome above the lists once no dialog is open", () => {
  const done = shown(
    { writeNotice: { kind: "success", text: "Merged pull request #8" } },
    null,
    true,
  );
  expect(done).toContain("Merged pull request #8");
  expect(done).toContain('role="status"');
  const unknown = shown(
    { writeNotice: { kind: "warning", text: "No answer came back from GitHub" } },
    null,
    true,
  );
  expect(unknown).toContain('role="alert"');
  expect(unknown).toContain("cds--inline-notification--warning");
});

it("links to installing the Code60 app when GitHub refused a change because it is missing", () => {
  const refused = {
    kind: "error",
    text: "Could not comment on issue #5: The Code60 GitHub App is not installed on this repository",
    install: true,
  } as const;
  const signedIn = { ...connected, app: { slug: "code60" } };
  const page = shown({ connection: signedIn, writeNotice: refused }, null, true);
  expect(page).toMatch(
    new RegExp(
      `<a href="${githubAppInstallUrl("code60")}"[^>]*>Install the Code60 app on this repository</a>`,
    ),
  );
  plain(page);
  // Without the app in this build there is nothing to link to; other refusals never link.
  expect(shown({ writeNotice: refused }, null, true)).not.toContain("Install the Code60 app");
  expect(
    shown(
      { connection: signedIn, writeNotice: { kind: "error", text: "Could not reach GitHub" } },
      null,
      true,
    ),
  ).not.toContain("Install the Code60 app");
});

it("shows when the sign-in ends and warns a week ahead", () => {
  const now = Date.parse("2026-12-05T12:00:00Z");
  const page = (token: NonNullable<GithubConnectionState["token"]>) =>
    renderToStaticMarkup(
      <GithubContent
        view={{
          ...initialGithubView,
          connection: { ...connected, app: { slug: "code60" }, token },
        }}
        now={now}
        onDisconnect={() => {}}
        onSignIn={() => {}}
        onRefresh={() => {}}
        onSelect={() => {}}
        onDialog={() => {}}
      />,
    );
  const lasting = page({ expiresAt: "2027-03-01T00:00:00.000Z" });
  expect(lasting).toContain("Ends");
  expect(lasting).not.toContain("Token type");
  expect(lasting).not.toContain("The GitHub sign-in ends");
  const soon = page({ expiresAt: "2026-12-10T00:00:00.000Z" });
  expect(soon).toContain("The GitHub sign-in ends");
  expect(soon).toContain(">Sign In Again<");
  expect(soon).not.toContain("Replace Token");
  expect(page({ expiresAt: null })).toContain(">Never<");
  plain(lasting + soon);
});

it("offers GitHub sign-in only when the backend has the Code60 app, then shows the code to enter", () => {
  const signInPage = (
    connection: GithubConnectionState,
    handlers: { onSignIn?: () => void; onCancelSignIn?: () => void } = {
      onSignIn: () => {},
      onCancelSignIn: () => {},
    },
  ) =>
    renderToStaticMarkup(
      <GithubContent
        view={{ ...initialGithubView, connection }}
        now={Date.parse("2026-12-05T12:00:00Z")}
        onDisconnect={() => {}}
        onRefresh={() => {}}
        onSelect={() => {}}
        onDialog={() => {}}
        {...handlers}
      />,
    );
  const missing = { status: "missing", account: null, problem: null } as const;
  const app = { slug: "code60" };
  // Without the app, or without a backend that can sign in, there is nothing to sign in with.
  expect(signInPage(missing)).toContain("This build of Code60 cannot sign in to GitHub");
  expect(signInPage({ ...missing, app }, {})).not.toContain("Sign In with GitHub");

  const offer = signInPage({ ...missing, app });
  expect(offer).toContain(">Sign In with GitHub<");
  expect(offer).toContain(`href="${githubAppInstallUrl("code60")}"`);
  expect(offer).not.toContain('aria-label="GitHub token"');

  const waiting = signInPage({
    ...missing,
    app,
    signIn: { state: "waiting", userCode: "WDJB-MJHT", expiresAt: "2026-12-05T12:15:00.000Z" },
  });
  expect(waiting).toContain(">WDJB-MJHT<");
  expect(waiting).toContain('href="https://github.com/login/device"');
  expect(waiting).toContain(">Open GitHub<");
  expect(waiting).toContain(">Cancel<");
  expect(waiting).not.toContain("Sign In with GitHub");

  const denied = signInPage({ ...missing, app, signIn: { state: "failed", reason: "denied" } });
  expect(denied).toContain("GitHub sign-in was cancelled on GitHub");
  expect(denied).toContain(">Sign In with GitHub<");

  const signedIn = signInPage({
    ...connected,
    app,
    token: { expiresAt: "2026-12-08T00:00:00.000Z" },
  });
  expect(signedIn).toContain(">Choose repositories<");
  expect(signedIn).toContain("The GitHub sign-in ends");
  expect(signedIn).toContain(">Sign In Again<");
  expect(signedIn).not.toContain(">Sign In with GitHub<");
  expect(signedIn).not.toContain("The GitHub token expires");

  const rejected = signInPage({ ...connected, account: null, problem: "unauthorized", app });
  expect(rejected).toContain(">Sign In Again<");
  plain(offer + waiting + denied + signedIn + rejected);
});

it("tells the user what GitHub receives before they connect, and how to disconnect", () => {
  const html = render({ connection: { status: "missing", account: null, problem: null } });
  const notice = html.match(/<p class="sharing-notice">([\s\S]*?)<\/p>/)?.[1] ?? "";
  expect(notice).toContain("reads your pull requests, issues and checks from GitHub");
  expect(notice).toContain("sends it the comments and changes you make");
  expect(notice).toContain("Disconnect any time from Actions on this page.");
  expect(notice).toContain(`href="${PRIVACY_POLICY_URL}"`);
  plain(notice);
  // Once connected, the page has Disconnect under Actions instead.
  expect(shown()).not.toContain("sharing-notice");
});

it("keeps the shown lists while another picked repository is read", () => {
  const html = shown({ repositories: several, selected: "acme/api", refreshing: true }, null, true);
  expect(html).toContain("Reading repository…");
  expect(html).toContain("Open pull requests");
  expect(html).not.toContain("No open pull requests");
  // Its rows belong to the repository being replaced, so they take no changes meanwhile.
  const menu = (markup: string) =>
    markup.match(/<button[^>]*aria-label="Actions for #7"[^>]*>/)?.[0];
  expect(menu(html)).toMatch(/disabled/);
  expect(menu(shown({ repositories: several }, null, true))).not.toMatch(/disabled/);
});

it("takes no changes on kept rows while a read moves the selection to none", () => {
  const menu = (markup: string) =>
    markup.match(/<button[^>]*aria-label="Actions for #7"[^>]*>/)?.[0];
  // The selection moved to none and the read is still running: the rows are about to go.
  expect(menu(shown({ selected: null, refreshing: true }, null, true))).toMatch(/disabled/);
  // With no listing at all (an older backend) the rows on show stay usable once read.
  expect(menu(shown({ repositories: null, selected: null }, null, true))).not.toMatch(/disabled/);
});
