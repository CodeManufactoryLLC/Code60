import { createHash } from "node:crypto";
import {
  GITHUB_OVERVIEW_QUERY,
  GITHUB_PULL_REMARKS_QUERY,
  GITHUB_PULL_STATE_QUERY,
  GITHUB_PULL_STATUS_QUERY,
  GITHUB_PULL_STATUSES_QUERY,
} from "../../src/application/github-octokit.js";
import type { CredentialStorePort } from "../../src/platform/index.js";

/**
 * In-memory keychain keyed by service and account like the real one; a status other than
 * "available" simulates a missing or locked keychain.
 */
export function fakeKeychain(status: "available" | "unavailable" | "locked" = "available") {
  const secrets = new Map<string, string>();
  const state = { status };
  const port: CredentialStorePort = async (request) => {
    if (state.status !== "available") return { status: state.status };
    const key = `${request.service}:${request.account}`;
    if (request.action === "set") secrets.set(key, request.secret);
    if (request.action === "delete") secrets.delete(key);
    return request.action === "get"
      ? { status: "available", secret: secrets.get(key) ?? null }
      : { status: "available" };
  };
  /** The GitHub token as stored, or null. */
  const secret = () =>
    [...secrets].find(([key]) => key.startsWith("code60.integration.github:"))?.[1] ?? null;
  return { port, secret, secrets, state };
}

/** The keychain key of the GitHub sign-in. */
export const GITHUB_KEYCHAIN_KEY = `code60.integration.github:${createHash("sha256")
  .update("code60.integration.github.token")
  .digest("hex")}`;

/** A GitHub App sign-in as the keychain stores it, with `token` as its access token. */
export function storedSignIn(
  token: string,
  extra: {
    expiresAt?: number | null;
    refreshToken?: string | null;
    refreshExpiresAt?: number | null;
  } = {},
): string {
  return `code60-app ${JSON.stringify({
    kind: "app",
    accessToken: token,
    expiresAt: null,
    refreshToken: null,
    refreshExpiresAt: null,
    ...extra,
  })}`;
}

/** A keychain that already holds a GitHub App sign-in whose access token is `token`. */
export function signedInKeychain(token: string, extra: Parameters<typeof storedSignIn>[1] = {}) {
  const keychain = fakeKeychain();
  keychain.secrets.set(GITHUB_KEYCHAIN_KEY, storedSignIn(token, extra));
  return keychain;
}

type Route = (request: { url: URL; token: string | null }) => Response | Promise<Response>;

export const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

// biome-ignore lint/suspicious/noExplicitAny: REST fixtures are loosely shaped JSON.
type Json = Record<string, any>;

/** A check run's state as GitHub's GraphQL API names it: its conclusion once completed. */
const runState = (run: Json) => String(run.conclusion ?? run.status).toUpperCase();

/**
 * GitHub's answer to the overview query, built from the fake's REST routes, so one set of
 * fixtures serves both APIs. A failed check-run route becomes an unreadable rollup, as GitHub
 * reports one; a missing repository becomes a GraphQL `NOT_FOUND` error.
 */
async function graphqlOverview(
  body: string,
  call: (path: string) => Promise<Response>,
): Promise<Response> {
  const { variables } = JSON.parse(body) as { variables: { owner: string; name: string } };
  const base = `/repos/${variables.owner}/${variables.name}`;
  const [pulls, issues] = await Promise.all([call(`${base}/pulls`), call(`${base}/issues`)]);
  for (const answer of [pulls, issues])
    if (answer.status === 404)
      return json({
        data: { repository: null },
        errors: [{ type: "NOT_FOUND", path: ["repository"] }],
      });
    else if (answer.status !== 200) return answer;
  const errors: Json[] = [];
  const pullNodes = await Promise.all(
    ((await pulls.json()) as Json[]).map(async (pull, index) => {
      const checks = await call(`${base}/commits/${pull.head.sha}/check-runs`);
      let statusCheckRollup: Json | null = null;
      if (checks.status !== 200)
        errors.push({
          type: "FORBIDDEN",
          path: ["repository", "pullRequests", "nodes", index, "statusCheckRollup"],
        });
      else {
        const { total_count, check_runs } = (await checks.json()) as Json;
        const counts = new Map<string, number>();
        for (const run of check_runs as Json[])
          counts.set(runState(run), (counts.get(runState(run)) ?? 0) + 1);
        if (total_count)
          statusCheckRollup = {
            contexts: {
              totalCount: total_count,
              checkRunCountsByState: [...counts].map(([state, count]) => ({ state, count })),
              statusContextCountsByState: [],
            },
          };
      }
      return {
        number: pull.number,
        title: pull.title,
        isDraft: pull.draft ?? false,
        headRefName: pull.head.ref,
        headRefOid: pull.head.sha,
        baseRefName: pull.base.ref,
        updatedAt: pull.updated_at,
        author: pull.user,
        statusCheckRollup,
      };
    }),
  );
  const issueNodes = ((await issues.json()) as Json[])
    .filter((issue) => issue.pull_request === undefined)
    .map((issue) => ({
      number: issue.number,
      title: issue.title,
      updatedAt: issue.updated_at,
      author: issue.user,
      labels: {
        nodes: (issue.labels as (string | Json)[]).map((label) => ({
          name: typeof label === "string" ? label : label.name,
        })),
      },
      comments: { totalCount: issue.comments },
    }));
  return json({
    data: { repository: { pullRequests: { nodes: pullNodes }, issues: { nodes: issueNodes } } },
    ...(errors.length ? { errors } : {}),
  });
}

/**
 * A pull request's review state and mergeability as GitHub's GraphQL API answers them, from a
 * REST fixture: its `graphql` field holds the node's own fields (unknown mergeability and no
 * reviews when absent), and its `compare` field what comparing its base with its branch gives.
 */
const statusNode = (pull: Json) => ({
  number: pull.number,
  headRefOid: pull.head.sha,
  mergeable: "UNKNOWN",
  mergeStateStatus: "UNKNOWN",
  reviewDecision: null,
  latestOpinionatedReviews: { nodes: [] },
  reviewRequests: { nodes: [] },
  ...pull.graphql,
});

/** GitHub's answer to the pull request status queries, built from the fake's REST routes. */
async function graphqlStatus(
  query: string,
  variables: Json,
  call: (path: string) => Promise<Response>,
): Promise<Response> {
  const base = `/repos/${variables.owner}/${variables.name}`;
  const answer = await call(
    query === GITHUB_PULL_STATUS_QUERY ? `${base}/pulls/${variables.number}` : `${base}/pulls`,
  );
  if (answer.status !== 200) return json({ errors: [{ type: "NOT_FOUND", path: ["repository"] }] });
  const value = (await answer.json()) as Json;
  if (query === GITHUB_PULL_STATUSES_QUERY)
    return json({
      data: { repository: { pullRequests: { nodes: (value as Json[]).map(statusNode) } } },
    });
  return json({
    data: {
      repository: {
        pullRequest: statusNode(value),
        ref: { compare: value.compare ?? null },
      },
    },
  });
}

/**
 * The GitHub API as the integration's only replaced boundary (TEST-1.1.1). REST routes are
 * keyed by path without the query, and an unknown path answers 404 as GitHub does. `POST
 * /graphql` answers the overview query from those REST routes unless a test routes it itself.
 */
export function fakeGithub(validToken: string, routes: Record<string, Route> = {}) {
  const requests: {
    method: string;
    url: URL;
    authorization: string | null;
    headers: Headers;
    body: string | null;
  }[] = [];
  const state = { offline: false, routes };
  const network: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const authorization = headers.get("authorization");
    const body = typeof init?.body === "string" ? init.body : null;
    const method = init?.method ?? "GET";
    requests.push({ method, url, authorization, headers, body });
    if (state.offline) throw new Error("Network request failed or outcome is uncertain");
    const token = authorization?.replace(/^Bearer /, "") ?? null;
    if (token !== validToken) return json({ message: "Bad credentials" }, 401);
    const call = async (path: string) => {
      const target = new URL(path, url);
      const route = state.routes[target.pathname];
      return route ? route({ url: target, token }) : json({ message: "Not Found" }, 404);
    };
    if (method === "POST" && url.pathname === "/graphql" && !state.routes["/graphql"]) {
      const { query, variables } = JSON.parse(body ?? "{}") as { query?: string; variables: Json };
      if (query === GITHUB_PULL_STATUS_QUERY || query === GITHUB_PULL_STATUSES_QUERY)
        return graphqlStatus(query, variables, call);
      return graphqlOverview(body ?? "{}", call);
    }
    return call(url.href);
  };
  return { network, requests, state };
}

const FIXED_READS: readonly string[] = [
  GITHUB_OVERVIEW_QUERY,
  GITHUB_PULL_STATE_QUERY,
  GITHUB_PULL_REMARKS_QUERY,
  GITHUB_PULL_STATUS_QUERY,
  GITHUB_PULL_STATUSES_QUERY,
];

/** A REST `GET`, or one of the fixed read queries posted to `/graphql`. */
export const readOnlyRequest = (request: { method: string; url: URL; body: string | null }) =>
  request.method === "GET" ||
  (request.method === "POST" &&
    request.url.pathname === "/graphql" &&
    FIXED_READS.includes((JSON.parse(request.body ?? "{}") as { query?: string }).query ?? ""));

export const pullFixture = (number: number, extra: Record<string, unknown> = {}) => ({
  number,
  title: `Pull ${number}`,
  user: { login: "octo" },
  draft: false,
  head: { ref: `feature-${number}`, sha: `sha${number}` },
  base: { ref: "main", sha: "base" },
  updated_at: "2026-11-05T15:00:00Z",
  body: "Body text",
  html_url: "https://evil.example/ignored",
  ...extra,
});

export const issueFixture = (number: number, extra: Record<string, unknown> = {}) => ({
  number,
  title: `Issue ${number}`,
  user: { login: "octo" },
  labels: [{ name: "bug" }, "help"],
  comments: 2,
  updated_at: "2026-11-04T15:00:00Z",
  body: "Issue body",
  ...extra,
});
