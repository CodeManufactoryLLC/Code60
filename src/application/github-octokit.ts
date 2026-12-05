import { Octokit } from "@octokit/core";
import { z } from "zod";
import {
  GITHUB_LIMITS,
  GITHUB_REST_API_VERSION,
  type GithubIssue,
  type GithubPullRequest,
} from "../bridge/index.js";
import { GithubError, type GithubPort, summarizeChecks } from "./github-port.js";

/** The only origin the GitHub integration ever sends the token to (SEC-4.5.3). */
const API = "https://api.github.com";

const clip = (limit: number) => z.string().transform((value) => value.slice(0, limit));
const user = z.object({ login: z.string().min(1).max(100) }).nullable();
const account = z.object({
  login: z.string().min(1).max(100),
  name: z.string().max(300).nullable().optional(),
});
const branch = z.object({ ref: z.string().max(300), sha: z.string().max(100) });
const pullRequest = z.object({
  number: z.number().int().positive(),
  title: clip(GITHUB_LIMITS.title),
  user,
  draft: z.boolean().optional(),
  head: branch,
  base: branch,
  updated_at: z.string().max(40),
  body: z.string().nullable().optional(),
});
const issue = z.object({
  number: z.number().int().positive(),
  title: clip(GITHUB_LIMITS.title),
  user,
  labels: z.array(z.union([z.string(), z.object({ name: z.string().optional() })])),
  comments: z.number().int().nonnegative(),
  updated_at: z.string().max(40),
  body: z.string().nullable().optional(),
  pull_request: z.unknown().optional(),
});
const checkRuns = z.object({
  total_count: z.number().int().nonnegative(),
  check_runs: z.array(
    z.object({
      name: clip(GITHUB_LIMITS.title),
      status: z.string().max(40),
      conclusion: z.string().max(40).nullable(),
    }),
  ),
});

const body = (value: string | null | undefined) => {
  const text = value ?? "";
  return {
    body: text.slice(0, GITHUB_LIMITS.body),
    bodyTruncated: text.length > GITHUB_LIMITS.body,
  };
};
const pull = (value: z.infer<typeof pullRequest>): GithubPullRequest & { head: string } => ({
  number: value.number,
  title: value.title,
  author: value.user?.login ?? null,
  draft: value.draft ?? false,
  branch: value.head.ref,
  base: value.base.ref,
  updatedAt: value.updated_at,
  checks: null,
  head: value.head.sha,
});
const toIssue = (value: z.infer<typeof issue>): GithubIssue => ({
  number: value.number,
  title: value.title,
  author: value.user?.login ?? null,
  labels: value.labels
    .map((label) => (typeof label === "string" ? label : (label.name ?? "")))
    .filter(Boolean)
    .slice(0, 20)
    .map((label) => label.slice(0, 100)),
  comments: value.comments,
  updatedAt: value.updated_at,
});

/**
 * The fixed problem for an Octokit failure. Octokit reports an HTTP status as `HttpError` and a
 * transport failure as status 500 without a response; its message may carry response text, so
 * only the status and the rate-limit headers are read.
 */
function problem(error: unknown): GithubError {
  const failure = error as { name?: unknown; status?: unknown; response?: { headers?: unknown } };
  const status =
    error instanceof Error && failure.name === "HttpError" && typeof failure.status === "number"
      ? failure.status
      : 500;
  const headers = (failure.response?.headers ?? {}) as Record<string, unknown>;
  const limited =
    status === 429 ||
    (status === 403 && (headers["x-ratelimit-remaining"] === "0" || "retry-after" in headers));
  if (limited) return new GithubError("rate-limited");
  if (status === 401) return new GithubError("unauthorized");
  if (status === 403) return new GithubError("forbidden");
  if (status === 404) return new GithubError("not-found");
  return new GithubError(status >= 500 ? "network" : "invalid-response");
}

const silent = { debug() {}, info() {}, warn() {}, error() {} };

/**
 * Read-only GitHub adapter on Octokit (KB-ARCH-015). Every request is a GET to the fixed API
 * origin through the injected fetch, which is the guarded network boundary (SEC-4.3.6) and the
 * only seam tests replace. Octokit retries nothing, and its log stays silent because its
 * messages can carry GitHub response text.
 */
export function octokitGithub(network: typeof fetch): GithubPort {
  const octokit = new Octokit({ baseUrl: API, log: silent, request: { fetch: network } });
  const get = async <T>(
    token: string,
    route: `GET /${string}`,
    parameters: Record<string, string | number>,
    schema: z.ZodType<T>,
    signal?: AbortSignal,
  ): Promise<T> => {
    let data: unknown;
    try {
      ({ data } = await octokit.request(route, {
        ...parameters,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "user-agent": "Code60",
          "x-github-api-version": GITHUB_REST_API_VERSION,
        },
        request: signal ? { signal } : {},
      }));
    } catch (error) {
      if (signal?.aborted) throw error;
      throw problem(error);
    }
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new GithubError("invalid-response");
    return parsed.data;
  };
  const listed = { state: "open", sort: "updated", direction: "desc" };
  return {
    async account(token, signal) {
      const value = await get(token, "GET /user", {}, account, signal);
      return { login: value.login, name: value.name ?? null };
    },
    async pullRequests(token, { owner, name }, signal) {
      const values = await get(
        token,
        "GET /repos/{owner}/{repo}/pulls",
        { owner, repo: name, ...listed, per_page: GITHUB_LIMITS.list },
        z.array(pullRequest),
        signal,
      );
      return values.slice(0, GITHUB_LIMITS.list).map(pull);
    },
    async pullRequest(token, { owner, name }, number, signal) {
      const value = await get(
        token,
        "GET /repos/{owner}/{repo}/pulls/{pull_number}",
        { owner, repo: name, pull_number: number },
        pullRequest,
        signal,
      );
      return { ...pull(value), ...body(value.body) };
    },
    async issues(token, { owner, name }, signal) {
      const values = await get(
        token,
        "GET /repos/{owner}/{repo}/issues",
        { owner, repo: name, ...listed, per_page: 100 },
        z.array(issue),
        signal,
      );
      return values
        .filter((value) => value.pull_request === undefined)
        .slice(0, GITHUB_LIMITS.list)
        .map(toIssue);
    },
    async issue(token, { owner, name }, number, signal) {
      const value = await get(
        token,
        "GET /repos/{owner}/{repo}/issues/{issue_number}",
        { owner, repo: name, issue_number: number },
        issue,
        signal,
      );
      return { ...toIssue(value), ...body(value.body) };
    },
    async checkRuns(token, { owner, name }, ref, signal) {
      // `{+ref}` keeps the slashes of a branch name; each segment is encoded here instead.
      const value = await get(
        token,
        "GET /repos/{owner}/{repo}/commits/{+ref}/check-runs",
        {
          owner,
          repo: name,
          ref: ref.split("/").map(encodeURIComponent).join("/"),
          per_page: GITHUB_LIMITS.checkRuns,
        },
        checkRuns,
        signal,
      );
      const runs = value.check_runs.slice(0, GITHUB_LIMITS.checkRuns);
      return { summary: summarizeChecks(runs, Math.max(value.total_count, runs.length)), runs };
    },
  };
}
