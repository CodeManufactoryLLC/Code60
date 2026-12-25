import {
  GITHUB_APP,
  type GithubAccount,
  type GithubBranchPull,
  type GithubChecks,
  type GithubIssue,
  type GithubMergedPullRequest,
  type GithubProblem,
  type GithubPullDraft,
  type GithubPullRemark,
  type GithubPullRequest,
  type GithubPullState,
  type GithubPullStatus,
  type GithubRepository,
  type GithubRepositoryDefaults,
  type GithubWrite,
  githubAppInstallUrl,
} from "../bridge/index.js";

const MESSAGES: Record<GithubProblem, string> = {
  unauthorized: "GitHub no longer accepts this sign-in. Sign in with GitHub again.",
  forbidden: "The GitHub token does not have permission for this request.",
  "not-found": "GitHub could not find this, or the token cannot read it.",
  "rate-limited": "GitHub rate limit reached. Try again later.",
  network: "Could not reach GitHub.",
  "invalid-response": "GitHub sent an unexpected response.",
  conflict: "GitHub refused this change in the item's current state.",
  "app-not-installed": GITHUB_APP
    ? `The Code60 GitHub App is not installed on this repository, so Code60 cannot change it. Install it at ${githubAppInstallUrl(GITHUB_APP.slug)}, then try again.`
    : "The Code60 GitHub App is not installed on this repository, so Code60 cannot change it. Install it on GitHub, then try again.",
};

/**
 * A failed GitHub read. Its message is a fixed reason, never response text or the token, and is
 * all an agent tool or a log ever gets. A rate limit carries `retryAt`, the time in
 * milliseconds when GitHub accepts this token again.
 */
export class GithubError extends Error {
  constructor(
    readonly problem: GithubProblem,
    readonly retryAt: number | null = null,
    /** A write may have reached GitHub although no answer came back. */
    readonly uncertain = false,
    /**
     * GitHub's own words for the failure, redacted and bounded, for the person on the GitHub page
     * only; never put in a tool result, a prompt or a log.
     */
    readonly detail?: string,
  ) {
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

export interface GithubCheckRun {
  name: string;
  status: string;
  conclusion: string | null;
}
interface GithubPullRequestDetail extends GithubPullRequest {
  body: string;
  bodyTruncated: boolean;
}
/** A pull request's status, with the number and head commit GitHub read it for. */
export interface GithubHeadStatus extends GithubPullStatus {
  number: number;
  head: string;
}
interface GithubIssueDetail extends GithubIssue {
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

/**
 * What Code60 does on GitHub, named for Code60 rather than for the API. Results
 * are bounded Code60 shapes; failures are `GithubError`, except that a caller's cancellation
 * passes through. Only the adapter knows HTTP or the library behind it.
 */
export interface GithubPort {
  /** The token's account, and when GitHub says the token expires (null: no expiry). */
  account(
    token: string,
    signal?: AbortSignal,
  ): Promise<GithubAccount & { expiresAt: string | null }>;
  /** Open pull requests, most recently updated first. */
  pullRequests(
    token: string,
    repository: GithubRepository,
    signal?: AbortSignal,
  ): Promise<GithubPullRequest[]>;
  pullRequest(
    token: string,
    repository: GithubRepository,
    number: number,
    signal?: AbortSignal,
  ): Promise<GithubPullRequestDetail>;
  /**
   * Review state and mergeability of the open pull requests, most recently updated first, each
   * with the head commit they describe. One GraphQL read; `behindBy` is always null here.
   */
  pullStatuses(
    token: string,
    repository: GithubRepository,
    signal?: AbortSignal,
  ): Promise<GithubHeadStatus[]>;
  /**
   * One pull request's review state and mergeability, and how far `branch` is behind `base`
   * when GitHub can compare them at the pull request's head commit.
   */
  pullStatus(
    token: string,
    repository: GithubRepository,
    pull: { number: number; base: string; branch: string },
    signal?: AbortSignal,
  ): Promise<GithubHeadStatus>;
  /**
   * Recently merged pull requests, newest merge first, at most `GITHUB_LIMITS.merged`: a REST
   * read of the most recently updated closed pull requests, keeping those GitHub reports merged.
   */
  mergedPullRequests(
    token: string,
    repository: GithubRepository,
    signal?: AbortSignal,
  ): Promise<GithubMergedPullRequest[]>;
  /** Open issues, most recently updated first. GitHub lists pull requests as issues too; those are left out. */
  issues(token: string, repository: GithubRepository, signal?: AbortSignal): Promise<GithubIssue[]>;
  issue(
    token: string,
    repository: GithubRepository,
    number: number,
    signal?: AbortSignal,
  ): Promise<GithubIssueDetail>;
  /** One REST read of the repository itself: its default branch and allowed merge methods. */
  repositoryDefaults(
    token: string,
    repository: GithubRepository,
    signal?: AbortSignal,
  ): Promise<GithubRepositoryDefaults>;
  checkRuns(
    token: string,
    repository: GithubRepository,
    ref: string,
    signal?: AbortSignal,
  ): Promise<{ summary: GithubChecks; runs: GithubCheckRun[] }>;
  /**
   * Open pull requests with check summaries, and open issues, in one read. A pull request whose
   * checks the token cannot read has `checks: null`.
   */
  overview(
    token: string,
    repository: GithubRepository,
    signal?: AbortSignal,
  ): Promise<{ pullRequests: GithubPullRequest[]; issues: GithubIssue[] }>;
  /**
   * One change from the fixed list, sent once and never retried. A failure that may
   * have reached GitHub is a `GithubError` marked `uncertain`. A rerun reports how many failed
   * GitHub Actions runs it started again.
   */
  write(
    token: string,
    repository: GithubRepository,
    write: GithubWrite,
    signal?: AbortSignal,
  ): Promise<{ rerun?: number }>;
  /**
   * Opens a pull request, sent once and never retried. A failure
   * that may have reached GitHub is a `GithubError` marked `uncertain`.
   */
  openPullRequest(
    token: string,
    repository: GithubRepository,
    pull: GithubPullDraft,
    signal?: AbortSignal,
  ): Promise<{ number: number }>;
  /** Pull requests from one branch of the repository itself, open or not, newest first. */
  branchPulls(
    token: string,
    repository: GithubRepository,
    branch: string,
    signal?: AbortSignal,
  ): Promise<GithubBranchPull[]>;
  /** Changes a pull request's title or body, sent once and never retried. */
  editPullRequest(
    token: string,
    repository: GithubRepository,
    number: number,
    change: { title?: string | undefined; body?: string | undefined },
    signal?: AbortSignal,
  ): Promise<void>;
  /** One pull request as it stands before and after a merge: a fixed GraphQL read. */
  pullState(
    token: string,
    repository: GithubRepository,
    number: number,
    signal?: AbortSignal,
  ): Promise<GithubPullState>;
  /** A pull request's latest comments and submitted reviews, oldest first: a fixed GraphQL read. */
  pullRemarks(
    token: string,
    repository: GithubRepository,
    number: number,
    signal?: AbortSignal,
  ): Promise<GithubPullRemark[]>;
  /**
   * Adds a pull request to its merge queue while its head is `head`: the one GraphQL mutation
   * Code60 sends, sent once and never retried.
   */
  enqueue(token: string, pullId: string, head: string, signal?: AbortSignal): Promise<void>;
  /**
   * Whether the Code60 GitHub App is installed on `repository` for the signed-in user: a fixed
   * REST read of the user's installations. Only meaningful for a GitHub App sign-in.
   */
  appInstalled(token: string, repository: GithubRepository, signal?: AbortSignal): Promise<boolean>;
  /** Drop every answer remembered for conditional requests, as when the token changes. */
  forget(): void;
}
