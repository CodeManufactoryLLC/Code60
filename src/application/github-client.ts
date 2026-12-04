import { z } from "zod";
import {
  GITHUB_LIMITS,
  type GithubAccount,
  type GithubChecks,
  type GithubIssue,
  type GithubProblem,
  type GithubPullRequest,
  type GithubRepository,
} from "../bridge/index.js";

/** The only origin the GitHub integration ever sends the token to (SEC-4.5.3). */
const API = "https://api.github.com";

const MESSAGES: Record<GithubProblem, string> = {
  unauthorized: "GitHub rejected the token. Connect again with a valid token.",
  forbidden: "The GitHub token does not have permission for this request.",
  "not-found": "GitHub could not find this, or the token cannot read it.",
  "rate-limited": "GitHub rate limit reached. Try again later.",
  network: "Could not reach GitHub.",
  "invalid-response": "GitHub sent an unexpected response.",
};

/** A failed GitHub read. Carries a fixed reason only, never response text or the token. */
export class GithubError extends Error {
  constructor(readonly problem: GithubProblem) {
    super(MESSAGES[problem]);
  }
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * The github.com repository an origin URL names, or null for any other host or shape. Only the
 * owner and name leave this function, so credentials embedded in a remote URL are dropped.
 */
export function parseGithubRemote(url: string): GithubRepository | null {
  const match =
    /^(?:https?:\/\/(?:[^@/\s]+@)?github\.com\/|ssh:\/\/git@github\.com(?::\d+)?\/|git@github\.com:)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(
      url.trim(),
    );
  const owner = match?.[1];
  const name = match?.[2];
  if (!owner || !name || !OWNER.test(owner) || !NAME.test(name) || name === "." || name === "..")
    return null;
  return { owner, name };
}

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

export interface GithubCheckRun {
  name: string;
  status: string;
  conclusion: string | null;
}
export interface GithubPullRequestDetail extends GithubPullRequest {
  head: string;
  body: string;
  bodyTruncated: boolean;
}
export interface GithubIssueDetail extends GithubIssue {
  body: string;
  bodyTruncated: boolean;
}

const FAILED = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure"]);
export function summarizeChecks(runs: readonly GithubCheckRun[], total: number): GithubChecks {
  const failed = runs.filter((run) => run.conclusion && FAILED.has(run.conclusion)).length;
  const pending = runs.filter((run) => run.status !== "completed").length;
  return {
    state: failed ? "failure" : pending ? "pending" : total ? "success" : "none",
    total,
    failed,
    pending,
  };
}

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
 * Read-only GitHub REST client. Every request is a GET to the fixed API origin; the injected
 * fetch is the guarded network boundary (SEC-4.3.6) and the only seam tests replace.
 */
export function githubClient(network: typeof fetch) {
  const get = async <T>(
    token: string,
    path: string,
    schema: z.ZodType<T>,
    signal?: AbortSignal,
  ): Promise<T> => {
    let response: Response;
    try {
      response = await network(`${API}${path}`, {
        method: "GET",
        ...(signal ? { signal } : {}),
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "user-agent": "Code60",
          "x-github-api-version": "2022-11-28",
        },
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new GithubError("network");
    }
    if (!response.ok) {
      const limited =
        response.status === 429 ||
        (response.status === 403 &&
          (response.headers.get("x-ratelimit-remaining") === "0" ||
            response.headers.has("retry-after")));
      await response.body?.cancel().catch(() => {});
      if (limited) throw new GithubError("rate-limited");
      if (response.status === 401) throw new GithubError("unauthorized");
      if (response.status === 403) throw new GithubError("forbidden");
      if (response.status === 404) throw new GithubError("not-found");
      throw new GithubError(response.status >= 500 ? "network" : "invalid-response");
    }
    let value: unknown;
    try {
      value = await response.json();
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new GithubError("invalid-response");
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new GithubError("invalid-response");
    return parsed.data;
  };
  const repo = ({ owner, name }: GithubRepository) => `/repos/${owner}/${name}`;
  return {
    async account(token: string, signal?: AbortSignal): Promise<GithubAccount> {
      const value = await get(token, "/user", account, signal);
      return { login: value.login, name: value.name ?? null };
    },
    async pullRequests(token: string, repository: GithubRepository, signal?: AbortSignal) {
      const values = await get(
        token,
        `${repo(repository)}/pulls?state=open&sort=updated&direction=desc&per_page=${GITHUB_LIMITS.list}`,
        z.array(pullRequest),
        signal,
      );
      return values.slice(0, GITHUB_LIMITS.list).map(pull);
    },
    async pullRequest(
      token: string,
      repository: GithubRepository,
      number: number,
      signal?: AbortSignal,
    ): Promise<GithubPullRequestDetail> {
      const value = await get(token, `${repo(repository)}/pulls/${number}`, pullRequest, signal);
      return { ...pull(value), ...body(value.body) };
    },
    /** GitHub lists pull requests as issues too; those are left out. */
    async issues(token: string, repository: GithubRepository, signal?: AbortSignal) {
      const values = await get(
        token,
        `${repo(repository)}/issues?state=open&sort=updated&direction=desc&per_page=100`,
        z.array(issue),
        signal,
      );
      return values
        .filter((value) => value.pull_request === undefined)
        .slice(0, GITHUB_LIMITS.list)
        .map(toIssue);
    },
    async issue(
      token: string,
      repository: GithubRepository,
      number: number,
      signal?: AbortSignal,
    ): Promise<GithubIssueDetail> {
      const value = await get(token, `${repo(repository)}/issues/${number}`, issue, signal);
      return { ...toIssue(value), ...body(value.body) };
    },
    async checkRuns(
      token: string,
      repository: GithubRepository,
      ref: string,
      signal?: AbortSignal,
    ): Promise<{ summary: GithubChecks; runs: GithubCheckRun[] }> {
      const path = ref.split("/").map(encodeURIComponent).join("/");
      const value = await get(
        token,
        `${repo(repository)}/commits/${path}/check-runs?per_page=${GITHUB_LIMITS.checkRuns}`,
        checkRuns,
        signal,
      );
      const runs = value.check_runs.slice(0, GITHUB_LIMITS.checkRuns);
      return { summary: summarizeChecks(runs, Math.max(value.total_count, runs.length)), runs };
    },
  };
}
export type GithubClient = ReturnType<typeof githubClient>;
