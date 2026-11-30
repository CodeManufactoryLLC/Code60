import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ApplicationClient, GithubConnectionState, GithubOverview } from "../bridge/index.js";
import { type GithubView, initialGithubView } from "./github-model.js";
import { GithubContent, GithubPage } from "./github-page.js";

const connected: GithubConnectionState = {
  status: "connected",
  account: { login: "octo", name: "Octo Cat" },
  problem: null,
};
const overview: GithubOverview = {
  state: "ready",
  problem: null,
  repository: { owner: "acme", name: "widgets" },
  checkedAt: Date.now(),
  pullRequests: [
    {
      number: 7,
      title: "Add <b>widgets</b>",
      author: "octo",
      draft: true,
      branch: "feature",
      base: "main",
      updatedAt: "2026-11-05T15:00:00Z",
      checks: { state: "failure", total: 2, failed: 1, pending: 0 },
    },
    {
      number: 8,
      title: "No checks read",
      author: null,
      draft: false,
      branch: "other",
      base: "main",
      updatedAt: "2026-11-05T15:00:00Z",
      checks: null,
    },
  ],
  issues: [
    {
      number: 3,
      title: "Broken thing",
      author: "hubber",
      labels: ["bug"],
      comments: 4,
      updatedAt: "2026-11-04T15:00:00Z",
    },
  ],
};
const render = (view: Partial<GithubView>, confirmDisconnect = false) =>
  renderToStaticMarkup(
    <GithubContent
      view={{ ...initialGithubView, ...view }}
      confirmDisconnect={confirmDisconnect}
      onConnect={() => true}
      onDisconnect={() => {}}
      onRefresh={() => {}}
      onConfirmDisconnect={() => {}}
    />,
  );

it("shows only a status while the connection is unknown or could not be read", () => {
  const loading = render({});
  expect(loading).toContain("Checking…");
  expect(loading).not.toContain("<form");
  expect(render({ connection: "failed" })).toContain("Could not read the connection");
  // The container renders the same loading state before any request answers.
  expect(
    renderToStaticMarkup(<GithubPage api={{} as ApplicationClient} active={false} />),
  ).toContain("Checking…");
});

it("offers write-only token entry and no repository actions while not connected", () => {
  const html = render({ connection: { status: "missing", account: null, problem: null } });
  expect(html).toContain('aria-label="GitHub token"');
  expect(html).toContain('type="password"');
  expect(html).toContain("Not connected");
  expect(html).toContain(">Connect<");
  expect(html).not.toContain("Last checked");
  for (const status of ["locked", "unavailable"] as const) {
    const noKeychain = render({ connection: { status, account: null, problem: null } });
    expect(noKeychain).toContain("Keep until restart");
    expect(noKeychain).toContain("kept in memory until restart");
  }
});

it("shows an environment token as read-only, with the repository but nothing to type or remove", () => {
  const environment: GithubConnectionState = { ...connected, status: "environment" };
  const html = render({ connection: environment, overview });
  expect(html).toContain("Octo Cat (octo). Token set in CODE60_GITHUB_TOKEN");
  expect(html).toContain("recreate the container");
  expect(html).not.toContain("<form");
  expect(html).not.toContain("<input");
  expect(html).not.toContain("Disconnect");
  // The repository is still read and can be refreshed.
  expect(html).toContain("Last checked:");
  expect(html).toContain('href="https://github.com/acme/widgets/pull/7"');
  // A stored token keeps its Disconnect action; only the environment one loses it.
  expect(render({ connection: connected, overview })).toContain("Disconnect");
  const rejected = render({
    connection: { status: "environment", account: null, problem: "unauthorized" },
  });
  expect(rejected).toContain("GitHub rejected the token");
  expect(rejected).not.toContain("<input");
  expect(html).not.toMatch(/[—·]/);
});

it("lists pull requests and issues with links built from the validated repository", () => {
  const html = render({ connection: connected, overview });
  expect(html).toContain("Octo Cat (octo). Token saved in your system keychain");
  expect(html).toContain(">Replace<");
  expect(html).toContain("Last checked:");
  expect(html).toContain('href="https://github.com/acme/widgets"');
  expect(html).toContain('href="https://github.com/acme/widgets/pull/7"');
  expect(html).toContain('href="https://github.com/acme/widgets/issues/3"');
  expect(html).toContain('rel="noopener noreferrer"');
  // GitHub text is rendered as text, never as markup.
  expect(html).toContain("Add &lt;b&gt;widgets&lt;/b&gt;");
  expect(html).toContain("Draft, feature into main, octo, Checks failed, November 5th, 2026");
  expect(html).toMatch(/other into main, November 5th, 2026/);
  expect(html).toContain("hubber, bug, 4 comments, November 4th, 2026");
  // UX-3.2.1: no em dashes or middle dots in application prose.
  expect(html).not.toMatch(/[—·]/);
});

it("states empty lists, repository states, problems and errors in fixed text", () => {
  const empty = render({
    connection: connected,
    overview: { ...overview, pullRequests: [], issues: [] },
  });
  expect(empty).toContain("No open pull requests");
  expect(empty).toContain("No open issues");
  const states: [Partial<GithubOverview>, string][] = [
    [{ state: "no-project", repository: null }, "No project is open"],
    [{ state: "no-remote", repository: null }, "This project has no origin remote"],
    [{ state: "not-github", repository: null }, "not a github.com repository"],
    [{ state: "failed", problem: "rate-limited" }, "acme/widgets. GitHub rate limit reached"],
  ];
  for (const [change, text] of states) {
    const html = render({ connection: connected, overview: { ...overview, ...change } });
    expect(html).toContain(text);
    expect(html).not.toContain("Pull Requests");
  }
  expect(
    render({ connection: { ...connected, account: null, problem: "unauthorized" } }),
  ).toContain("GitHub rejected the token");
  expect(render({ connection: connected, refreshing: true })).toContain("Loading repository…");
  expect(render({ connection: connected, error: "Could not reach GitHub." })).toContain(
    '<p role="alert">Could not reach GitHub.</p>',
  );
  expect(
    render({
      connection: { status: "temporary", account: { login: "octo", name: null }, problem: null },
    }),
  ).toContain("octo. Token kept in memory until the backend restarts");
});
