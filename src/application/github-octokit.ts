import { createHash } from "node:crypto";
import { Octokit } from "@octokit/core";
import { z } from "zod";
import {
  GITHUB_COMMIT_CHECK_NAME,
  GITHUB_LIMITS,
  GITHUB_OPTIONAL_FAILED_CHECKS,
  GITHUB_REQUIRED_CHECK_RUNS,
  GITHUB_REST_API_VERSION,
  type GithubChecks,
  type GithubCommitCheckRun,
  type GithubIssue,
  type GithubMergedPullRequest,
  type GithubMergeState,
  type GithubProblem,
  type GithubPullRemark,
  type GithubPullRequest,
  type GithubPullReviews,
  type GithubRequiredChecks,
} from "../bridge/index.js";
import { userErrorMessage } from "../platform/index.js";
import {
  GithubError,
  type GithubHeadStatus,
  type GithubPort,
  summarizeChecks,
} from "./github-port.js";

/** The only origin the GitHub integration ever sends the token to. */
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
  merged_at: z.string().max(40).nullable().optional(),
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
/** The merge switches are absent when the token may not see the repository's settings. */
const repositoryDefaults = z.object({
  default_branch: z.string().min(1).max(255),
  allow_squash_merge: z.boolean().optional(),
  allow_merge_commit: z.boolean().optional(),
  allow_rebase_merge: z.boolean().optional(),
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

const installations = z.object({
  installations: z
    .array(
      z.object({
        id: z.number().int().positive(),
        account: z.object({ login: z.string().max(100) }).nullable(),
        repository_selection: z.string().max(40),
      }),
    )
    .max(100),
});
const installationRepositories = z.object({
  total_count: z.number().int().nonnegative(),
  repositories: z.array(z.object({ full_name: z.string().max(200) })).max(100),
});
/** Pages of an installation's repositories read before giving up: 1000 repositories. */
const INSTALLATION_PAGES = 10;

const body = (value: string | null | undefined) => {
  const text = value ?? "";
  return {
    body: text.slice(0, GITHUB_LIMITS.body),
    bodyTruncated: text.length > GITHUB_LIMITS.body,
  };
};
const pull = (value: z.infer<typeof pullRequest>): GithubPullRequest => ({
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
/** Closed pull requests one merged read looks through for the merged ones. */
const CLOSED_PAGE = 100;
const merged = (value: z.infer<typeof pullRequest>): GithubMergedPullRequest[] =>
  value.merged_at
    ? [
        {
          number: value.number,
          title: value.title,
          author: value.user?.login ?? null,
          branch: value.head.ref,
          base: value.base.ref,
          mergedAt: value.merged_at,
        },
      ]
    : [];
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

/** Longest pause a rate limit imposes, so a wrong reset time cannot stop reads for long. */
const MAX_PAUSE_MS = 60 * 60 * 1000;
/** Pause after a rate limit that names no reset time, as GitHub asks for secondary limits. */
const DEFAULT_PAUSE_MS = 60 * 1000;

type Headers = Record<string, unknown>;

/** When GitHub accepts this token again, from the rate-limit headers of a limited response. */
function retryAt(headers: Headers, now: number): number {
  const after = Number(headers["retry-after"]);
  const reset = Number(headers["x-ratelimit-reset"]) * 1000;
  const at =
    Number.isFinite(after) && after >= 0
      ? now + after * 1000
      : headers["x-ratelimit-remaining"] === "0" && Number.isFinite(reset) && reset > now
        ? reset
        : now + DEFAULT_PAUSE_MS;
  return Math.min(at, now + MAX_PAUSE_MS);
}

/**
 * GitHub's own words in an error response: its `message` and the messages of its `errors`, as
 * the person may see them on the GitHub page, redacted and bounded. Undefined without
 * a response from GitHub, or without words in it.
 */
function responseDetail(error: unknown): string | undefined {
  const failure = error as { name?: unknown; response?: { data?: unknown } };
  if (!(error instanceof Error) || failure.name !== "HttpError") return undefined;
  const data = failure.response?.data;
  if (typeof data === "string") return userErrorMessage(data);
  if (!data || typeof data !== "object") return undefined;
  const words: string[] = [];
  const { message, errors } = data as { message?: unknown; errors?: unknown };
  if (typeof message === "string") words.push(message);
  if (Array.isArray(errors))
    for (const entry of errors.slice(0, 20)) {
      const text =
        typeof entry === "string"
          ? entry
          : typeof entry?.message === "string"
            ? entry.message
            : typeof entry?.code === "string"
              ? [entry.resource, entry.field, entry.code]
                  .filter((part) => typeof part === "string")
                  .join(" ")
              : "";
      if (text) words.push(text);
    }
  return userErrorMessage(words.join("\n"));
}

/**
 * The fixed problem for an Octokit failure. Octokit reports an HTTP status as `HttpError` and a
 * transport failure as status 500 without a response; its message may carry response text, so
 * only the status and the rate-limit headers decide the problem. GitHub's own words ride beside
 * it as `detail`, for the person only.
 */
function problem(error: unknown, now: number): GithubError {
  const failure = error as { name?: unknown; status?: unknown; response?: { headers?: unknown } };
  const status =
    error instanceof Error && failure.name === "HttpError" && typeof failure.status === "number"
      ? failure.status
      : 500;
  const headers = (failure.response?.headers ?? {}) as Headers;
  const detail = responseDetail(error);
  const limited =
    status === 429 ||
    (status === 403 && (headers["x-ratelimit-remaining"] === "0" || "retry-after" in headers));
  if (limited) return new GithubError("rate-limited", retryAt(headers, now), false, detail);
  if (status === 401) return new GithubError("unauthorized", null, false, detail);
  if (status === 403) return new GithubError("forbidden", null, false, detail);
  if (status === 404) return new GithubError("not-found", null, false, detail);
  return new GithubError(status >= 500 ? "network" : "invalid-response", null, false, detail);
}

/**
 * The fixed problem for a failed write. GitHub answers a change it refuses because of the item's
 * state with 405, 409 or 422. A transport failure or a server error may have applied the change,
 * so it is marked uncertain and never sent again.
 */
function writeProblem(error: unknown, now: number): GithubError {
  const status = (error as { status?: unknown }).status;
  if (
    error instanceof Error &&
    error.name === "HttpError" &&
    [405, 409, 422].includes(status as number)
  )
    return new GithubError("conflict", null, false, responseDetail(error));
  const read = problem(error, now);
  return read.problem === "network" ? new GithubError("network", null, true, read.detail) : read;
}

const FAILED_CONCLUSIONS = new Set(["failure", "timed_out", "cancelled", "startup_failure"]);
const workflowRuns = z.object({
  workflow_runs: z.array(
    z.object({
      id: z.number().int().positive(),
      head_sha: z.string().max(100),
      conclusion: z.string().max(40).nullable(),
    }),
  ),
});

/** Octokit reports a 304 Not Modified as an `HttpError` too. */
const notModified = (error: unknown) =>
  error instanceof Error &&
  error.name === "HttpError" &&
  (error as { status?: unknown }).status === 304;

const FAILED_RUNS = new Set([
  "FAILURE",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
]);
const PENDING_RUNS = new Set(["QUEUED", "IN_PROGRESS", "PENDING", "WAITING", "REQUESTED"]);
const FAILED_STATUSES = new Set(["ERROR", "FAILURE"]);
const PENDING_STATUSES = new Set(["PENDING", "EXPECTED"]);

const stateCounts = z
  .array(z.object({ state: z.string().max(40), count: z.number().int().nonnegative() }))
  .max(40)
  .nullable()
  .optional();
const rollup = z
  .object({
    contexts: z.object({
      totalCount: z.number().int().nonnegative(),
      checkRunCountsByState: stateCounts,
      statusContextCountsByState: stateCounts,
    }),
  })
  .nullable();

/** Check runs and commit statuses of a pull request's head, counted as the REST summary counts runs. */
function summarizeRollup(value: z.infer<typeof rollup>): GithubChecks {
  if (!value) return { state: "none", total: 0, failed: 0, pending: 0 };
  const count = (counts: z.infer<typeof stateCounts>, states: ReadonlySet<string>): number =>
    (counts ?? []).reduce((sum, { state, count }) => sum + (states.has(state) ? count : 0), 0);
  const {
    totalCount,
    checkRunCountsByState: runs,
    statusContextCountsByState: statuses,
  } = value.contexts;
  const failed = count(runs, FAILED_RUNS) + count(statuses, FAILED_STATUSES);
  const pending = count(runs, PENDING_RUNS) + count(statuses, PENDING_STATUSES);
  return {
    state: failed ? "failure" : pending ? "pending" : totalCount ? "success" : "none",
    total: totalCount,
    failed,
    pending,
  };
}

/**
 * The overview read, one of the fixed GraphQL documents Code60 sends: one repository's
 * open pull requests with check counts, and its open issues. It holds no mutation.
 */
export const GITHUB_OVERVIEW_QUERY = `query Code60Overview($owner: String!, $name: String!, $first: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: $first, orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes {
        number
        title
        isDraft
        headRefName
        headRefOid
        baseRefName
        updatedAt
        author { login }
        statusCheckRollup {
          contexts {
            totalCount
            checkRunCountsByState { state count }
            statusContextCountsByState { state count }
          }
        }
      }
    }
    issues(states: OPEN, first: $first, orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes {
        number
        title
        updatedAt
        author { login }
        labels(first: 20) { nodes { name } }
        comments { totalCount }
      }
    }
  }
}`;

const ROLLUP_FIELDS = `statusCheckRollup {
          contexts {
            totalCount
            checkRunCountsByState { state count }
            statusContextCountsByState { state count }
          }
        }`;
/** The same counts, and each check with whether this pull request's base branch requires it. */
const REQUIRED_ROLLUP_FIELDS = `statusCheckRollup {
          contexts(first: ${GITHUB_REQUIRED_CHECK_RUNS}) {
            totalCount
            checkRunCountsByState { state count }
            statusContextCountsByState { state count }
            nodes {
              ... on CheckRun { name status conclusion isRequired(pullRequestNumber: $number) }
              ... on StatusContext { context state isRequired(pullRequestNumber: $number) }
            }
          }
        }`;

/**
 * A read of one pull request before and after its merge, with each check of
 * its head and whether the base branch requires it. No mutation.
 */
export const GITHUB_PULL_STATE_QUERY = pullStateQuery("Code60PullState", REQUIRED_ROLLUP_FIELDS);
/**
 * The same read without the checks one by one, sent only when GitHub does not answer the read
 * above: which checks are required stays unknown, and a merge then counts every check.
 */
export const GITHUB_PULL_STATE_COUNTS_QUERY = pullStateQuery(
  "Code60PullStateCounts",
  ROLLUP_FIELDS,
);
function pullStateQuery(name: string, checks: string): string {
  return `query ${name}($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id
      state
      headRefOid
      headRefName
      baseRefName
      isInMergeQueue
      isMergeQueueEnabled
      mergeable
      mergeStateStatus
      mergeCommit { oid }
      mergedAt
      ${checks}
    }
  }
}`;
}
/** A pull request's latest comments and reviews, each review with its comments on lines. */
export const GITHUB_PULL_REMARKS_QUERY = `query Code60PullRemarks($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      comments(last: ${GITHUB_LIMITS.remarks}) {
        nodes { id createdAt url body viewerDidAuthor author { __typename login } }
      }
      reviews(last: ${GITHUB_LIMITS.remarks}) {
        nodes {
          id submittedAt state url body viewerDidAuthor author { __typename login }
          comments(first: 20) { nodes { path line body } }
        }
      }
    }
  }
}`;
const remark = z.object({
  id: z.string().min(1).max(200),
  url: z.string().max(500),
  body: clip(GITHUB_LIMITS.remark),
  viewerDidAuthor: z.boolean(),
  author: z.object({ __typename: z.string().max(100), login: z.string().max(100) }).nullable(),
});
const pullRemarksData = z.object({
  repository: z.object({
    pullRequest: z.object({
      comments: z.object({ nodes: z.array(remark.extend({ createdAt: z.string().max(40) })) }),
      reviews: z.object({
        nodes: z.array(
          remark.extend({
            /** Null while its author has not submitted it. */
            submittedAt: z.string().max(40).nullable(),
            state: z.string().max(40),
            comments: z.object({
              nodes: z.array(
                z.object({
                  path: z.string().max(1_000),
                  line: z.number().int().nullable(),
                  body: clip(GITHUB_LIMITS.remark),
                }),
              ),
            }),
          }),
        ),
      }),
    }),
  }),
});
const VERDICTS: Record<string, GithubPullRemark["verdict"]> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  DISMISSED: "dismissed",
};
const toRemark = (value: z.infer<typeof remark>) => ({
  ...{ id: value.id, url: value.url, text: value.body, own: value.viewerDidAuthor },
  author: value.author?.login ?? null,
  bot: value.author?.__typename === "Bot",
});

/** What one pull request's review state and mergeability read asks GitHub for. */
const PULL_STATUS_FIELDS = `number
      headRefOid
      mergeable
      mergeStateStatus
      reviewDecision
      latestOpinionatedReviews(first: ${GITHUB_LIMITS.reviewers}) {
        nodes { state author { login } }
      }
      reviewRequests(first: ${GITHUB_LIMITS.reviewers}) {
        nodes { requestedReviewer { ... on Actor { login } ... on Team { combinedSlug } } }
      }`;
/** The open pull requests' review state and mergeability, in the order of the REST list. */
export const GITHUB_PULL_STATUSES_QUERY = `query Code60PullStatuses($owner: String!, $name: String!, $first: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: $first, orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes {
      ${PULL_STATUS_FIELDS}
      }
    }
  }
}`;
/**
 * One pull request's review state and mergeability, and its base compared with its head branch;
 * the comparison counts only when it reached the pull request's own head commit.
 */
export const GITHUB_PULL_STATUS_QUERY = `query Code60PullStatus($owner: String!, $name: String!, $number: Int!, $base: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      ${PULL_STATUS_FIELDS}
    }
    ref(qualifiedName: $base) {
      compare(headRef: $branch) { behindBy headTarget { oid } }
    }
  }
}`;
const login = z.string().min(1).max(100);
const pullStatusNode = z.object({
  number: z.number().int().positive(),
  headRefOid: z.string().max(100),
  mergeable: z.string().max(40).nullable().optional(),
  mergeStateStatus: z.string().max(40).nullable().optional(),
  reviewDecision: z.string().max(40).nullable().optional(),
  latestOpinionatedReviews: z
    .object({
      nodes: z.array(
        z.object({ state: z.string().max(40), author: z.object({ login }).nullable() }).nullable(),
      ),
    })
    .nullable()
    .optional(),
  reviewRequests: z
    .object({
      nodes: z.array(
        z
          .object({
            requestedReviewer: z
              .object({ login: login.optional(), combinedSlug: z.string().max(200).optional() })
              .nullable(),
          })
          .nullable(),
      ),
    })
    .nullable()
    .optional(),
});
const pullStatusesData = z.object({
  repository: z.object({ pullRequests: z.object({ nodes: z.array(pullStatusNode) }) }),
});
const pullStatusData = z.object({
  repository: z.object({
    pullRequest: pullStatusNode,
    ref: z
      .object({
        compare: z
          .object({
            behindBy: z.number().int().nonnegative(),
            headTarget: z.object({ oid: z.string().max(100) }).nullable(),
          })
          .nullable()
          .optional(),
      })
      .nullable(),
  }),
});
/** GitHub's merge states Code60 knows; any other is `unknown`. */
const MERGE_STATES: Record<string, GithubMergeState> = {
  CLEAN: "clean",
  HAS_HOOKS: "clean",
  BEHIND: "behind",
  BLOCKED: "blocked",
  DRAFT: "blocked",
  // Mergeable, but with checks that did not pass: not clean.
  UNSTABLE: "blocked",
  DIRTY: "conflicting",
};
const DECISIONS: Record<string, GithubPullReviews["decision"]> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  REVIEW_REQUIRED: "review_required",
};
const bounded = (values: Iterable<string>) =>
  [...new Set(values)].slice(0, GITHUB_LIMITS.reviewers);
function pullStatus(
  value: z.infer<typeof pullStatusNode>,
  behindBy: number | null,
): GithubHeadStatus {
  const mergeable =
    value.mergeable === "MERGEABLE" ? true : value.mergeable === "CONFLICTING" ? false : null;
  const reviews = value.latestOpinionatedReviews?.nodes;
  const requests = value.reviewRequests?.nodes;
  const verdicts = (state: string) =>
    bounded(
      (reviews ?? []).flatMap((review) =>
        review?.state === state && review.author ? [review.author.login] : [],
      ),
    );
  return {
    number: value.number,
    head: value.headRefOid,
    reviews:
      reviews && requests
        ? {
            decision: DECISIONS[value.reviewDecision ?? ""] ?? null,
            approvedBy: verdicts("APPROVED"),
            changesRequestedBy: verdicts("CHANGES_REQUESTED"),
            requested: bounded(
              requests.flatMap((request) => {
                const reviewer = request?.requestedReviewer;
                const name = reviewer?.login ?? reviewer?.combinedSlug;
                return name ? [name] : [];
              }),
            ),
          }
        : null,
    mergeable,
    mergeState:
      mergeable === null
        ? "unknown"
        : mergeable
          ? (MERGE_STATES[value.mergeStateStatus ?? ""] ?? "unknown")
          : "conflicting",
    behindBy,
  };
}

/**
 * The only GraphQL mutation Code60 sends: it adds a pull request
 * to the merge queue, and GitHub refuses it unless the head is still the commit named.
 */
export const GITHUB_ENQUEUE_MUTATION = `mutation Code60Enqueue($pull: ID!, $head: GitObjectID!) {
  enqueuePullRequest(input: {pullRequestId: $pull, expectedHeadOid: $head}) {
    mergeQueueEntry { id }
  }
}`;

const oid = z.string().regex(/^[0-9a-f]{40,64}$/);
const pullStateData = z.object({
  repository: z.object({
    pullRequest: z.object({
      id: z.string().min(1).max(200),
      state: z.enum(["OPEN", "CLOSED", "MERGED"]),
      headRefOid: oid,
      headRefName: z.string().max(300),
      baseRefName: z.string().max(300),
      isInMergeQueue: z.boolean(),
      isMergeQueueEnabled: z.boolean(),
      mergeable: z.string().max(40),
      mergeStateStatus: z.string().max(40),
      mergeCommit: z.object({ oid }).nullable(),
      mergedAt: z.string().max(40).nullable().optional(),
      statusCheckRollup: rollup
        .unwrap()
        .extend({
          contexts: rollup.unwrap().shape.contexts.extend({
            nodes: z.array(z.unknown()).max(GITHUB_REQUIRED_CHECK_RUNS).nullable().optional(),
          }),
        })
        .nullable(),
    }),
  }),
});
const commitCheckRun = z.union([
  z.object({
    name: clip(GITHUB_COMMIT_CHECK_NAME),
    status: z.string().max(40),
    conclusion: z.string().max(40).nullable().optional(),
  }),
  z.object({ context: clip(GITHUB_COMMIT_CHECK_NAME), state: z.string().max(40) }),
]);
const requirable = z.object({ isRequired: z.boolean() });

/**
 * Which checks of a pull request's head its base branch requires. Null, so that every check
 * counts, unless GitHub listed every check, said for each whether it is required, and the list
 * agrees with the counts in `summary`.
 */
function requiredChecks(
  summary: GithubChecks,
  nodes: readonly unknown[] | null | undefined,
): GithubRequiredChecks | null {
  if (!nodes || nodes.length !== summary.total) return null;
  const runs = commitCheckRuns(nodes);
  if (runs.length !== nodes.length) return null;
  const count = { failed: 0, pending: 0, requiredFailed: 0, requiredPending: 0, required: 0 };
  const optionalFailed: string[] = [];
  for (const [index, run] of runs.entries()) {
    const parsed = requirable.safeParse(nodes[index]);
    if (!parsed.success) return null;
    const required = parsed.data.isRequired;
    if (required) count.required += 1;
    if (run.state === "failed") {
      count.failed += 1;
      if (required) count.requiredFailed += 1;
      else if (optionalFailed.length < GITHUB_OPTIONAL_FAILED_CHECKS) optionalFailed.push(run.name);
    } else if (run.state === "running") {
      count.pending += 1;
      if (required) count.requiredPending += 1;
    }
  }
  // The list and the counts are two readings of the same checks; when they differ, neither is trusted.
  if (count.failed !== summary.failed || count.pending !== summary.pending) return null;
  return {
    state: count.requiredFailed
      ? "failure"
      : count.requiredPending
        ? "pending"
        : count.required
          ? "success"
          : "none",
    passed: summary.total - summary.failed - summary.pending > 0,
    optionalFailed,
  };
}

/** Each run or status of a commit that GitHub listed, by name; a node Code60 cannot read is left out. */
function commitCheckRuns(nodes: readonly unknown[] | null | undefined): GithubCommitCheckRun[] {
  const runs: GithubCommitCheckRun[] = [];
  for (const node of nodes ?? []) {
    const parsed = commitCheckRun.safeParse(node);
    if (!parsed.success) continue;
    const value = parsed.data;
    if ("status" in value) {
      const state =
        value.status !== "COMPLETED"
          ? "running"
          : value.conclusion && FAILED_RUNS.has(value.conclusion)
            ? "failed"
            : "passed";
      runs.push({ name: value.name, state });
    } else {
      const state = FAILED_STATUSES.has(value.state)
        ? "failed"
        : PENDING_STATUSES.has(value.state)
          ? "running"
          : "passed";
      runs.push({ name: value.context, state });
    }
  }
  return runs;
}
const enqueueData = z.object({
  enqueuePullRequest: z.object({ mergeQueueEntry: z.object({ id: z.string().min(1) }) }),
});

const author = z.object({ login: z.string().min(1).max(100) }).nullable();
const overviewData = z.object({
  repository: z.object({
    pullRequests: z.object({
      nodes: z.array(
        z.object({
          number: z.number().int().positive(),
          title: clip(GITHUB_LIMITS.title),
          isDraft: z.boolean(),
          headRefName: z.string().max(300),
          headRefOid: z.string().max(100),
          baseRefName: z.string().max(300),
          updatedAt: z.string().max(40),
          author,
          statusCheckRollup: rollup,
        }),
      ),
    }),
    issues: z.object({
      nodes: z.array(
        z.object({
          number: z.number().int().positive(),
          title: clip(GITHUB_LIMITS.title),
          updatedAt: z.string().max(40),
          author,
          labels: z
            .object({ nodes: z.array(z.object({ name: z.string() }).nullable()) })
            .nullable(),
          comments: z.object({ totalCount: z.number().int().nonnegative() }),
        }),
      ),
    }),
  }),
});
const graphqlResponse = z.object({
  data: z.unknown().optional(),
  errors: z
    .array(
      z.object({
        type: z.string().max(100).optional(),
        path: z
          .array(z.union([z.string().max(100), z.number()]))
          .max(20)
          .optional(),
      }),
    )
    // Room for one error per field of each of the 50 runs a commit checks read lists.
    .max(200)
    .optional(),
});

/** The fixed problem for a GraphQL error GitHub reports with HTTP 200. */
const GRAPHQL_PROBLEMS: Record<string, GithubProblem> = {
  NOT_FOUND: "not-found",
  FORBIDDEN: "forbidden",
  RATE_LIMITED: "rate-limited",
};

const silent = { debug() {}, info() {}, warn() {}, error() {} };

/**
 * When GitHub says the token stops working, from its `github-authentication-token-expiration`
 * header ("2026-12-31 23:59:59 UTC" or with a "+0100" style offset), as an ISO time; null for a
 * token without an expiry or a value in any other shape.
 */
function tokenExpiry(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 40) return null;
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) (UTC|[+-]\d{4})$/.exec(value.trim());
  if (!match) return null;
  const zone = match[3] === "UTC" ? "Z" : `${match[3]?.slice(0, 3)}:${match[3]?.slice(3)}`;
  const time = Date.parse(`${match[1]}T${match[2]}${zone}`);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/** REST responses remembered for conditional requests; oldest dropped first. */
const REMEMBERED = 128;

/**
 * Read-only GitHub adapter on Octokit. Every request is a REST `GET`, or a `POST`
 * of the fixed overview query to `/graphql`, to the fixed API origin through the injected fetch,
 * which is the guarded network boundary and the only seam tests replace. Octokit
 * retries nothing, and its log stays silent because its messages can carry GitHub response text.
 *
 * REST reads send the ETag of the last answer to the same request with the same token, so an
 * unchanged answer is a 304 that GitHub does not count against the rate limit. Those answers
 * stay in this process's memory, keyed by a hash of the token.
 */
export function octokitGithub(network: typeof fetch, now: () => number = Date.now): GithubPort {
  const octokit = new Octokit({ baseUrl: API, log: silent, request: { fetch: network } });
  const remembered = new Map<string, { etag: string; value: unknown }>();
  const headers = (token: string) => ({
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token}`,
    "user-agent": "Code60",
    "x-github-api-version": GITHUB_REST_API_VERSION,
  });
  const get = async <T>(
    token: string,
    route: `GET /${string}`,
    parameters: Record<string, string | number>,
    schema: z.ZodType<T>,
    signal?: AbortSignal,
  ): Promise<T> => {
    const key = createHash("sha256")
      .update(JSON.stringify([token, route, parameters]))
      .digest("hex");
    const known = remembered.get(key);
    let data: unknown;
    let etag: unknown;
    try {
      ({
        data,
        headers: { etag },
      } = await octokit.request(route, {
        ...parameters,
        headers: { ...headers(token), ...(known ? { "if-none-match": known.etag } : {}) },
        request: signal ? { signal } : {},
      }));
    } catch (error) {
      if (signal?.aborted) throw error;
      if (known && notModified(error)) {
        // Most recently used last, so the oldest answer is dropped first.
        remembered.delete(key);
        remembered.set(key, known);
        return known.value as T;
      }
      throw problem(error, now());
    }
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new GithubError("invalid-response");
    remembered.delete(key);
    if (typeof etag === "string" && etag.length <= 200) {
      remembered.set(key, { etag, value: parsed.data });
      if (remembered.size > REMEMBERED) remembered.delete(remembered.keys().next().value as string);
    }
    return parsed.data;
  };
  const listed = { state: "open", sort: "updated", direction: "desc" };
  /**
   * One fixed GraphQL document. An error GitHub reports with HTTP 200 is a definite answer; for a
   * mutation, a transport failure is marked uncertain and never sent again. `partial` names the
   * one field whose errors still leave the rest of a read usable, such as one unreadable run.
   */
  const graphql = async (
    token: string,
    query: string,
    variables: Record<string, unknown>,
    signal: AbortSignal | undefined,
    mutation = false,
    partial?: string,
  ): Promise<unknown> => {
    let data: unknown;
    let responseHeaders: Headers;
    try {
      ({ data, headers: responseHeaders } = await octokit.request("POST /graphql", {
        query,
        variables,
        headers: headers(token),
        request: signal ? { signal } : {},
      }));
    } catch (error) {
      if (signal?.aborted) throw error;
      throw mutation ? writeProblem(error, now()) : problem(error, now());
    }
    const response = graphqlResponse.safeParse(data);
    // An unreadable answer to a mutation leaves its outcome unknown.
    if (!response.success) throw new GithubError("invalid-response", null, mutation);
    const [error] = (response.data.errors ?? []).filter(
      (entry) => !partial || !entry.path?.includes(partial),
    );
    if (error) {
      const failure =
        GRAPHQL_PROBLEMS[error.type ?? ""] ?? (mutation ? "conflict" : "invalid-response");
      throw new GithubError(
        failure,
        failure === "rate-limited" ? retryAt(responseHeaders, now()) : null,
      );
    }
    return response.data.data;
  };

  /** Sends one change once. A failure becomes the fixed problem for a write. */
  const change =
    (token: string, signal: AbortSignal | undefined) =>
    async (
      route: `${"POST" | "PATCH" | "PUT" | "DELETE"} /${string}`,
      parameters: Record<string, unknown>,
    ): Promise<unknown> => {
      try {
        return (
          await octokit.request(route, {
            ...parameters,
            headers: headers(token),
            request: signal ? { signal } : {},
          })
        ).data;
      } catch (error) {
        if (signal?.aborted) throw error;
        throw writeProblem(error, now());
      }
    };

  return {
    async appInstalled(token, { owner, name }, signal) {
      const wanted = `${owner}/${name}`.toLowerCase();
      // GitHub lists only the installations this user can reach; one page of 100 is plenty.
      const { installations: found } = await get(
        token,
        "GET /user/installations",
        { per_page: 100 },
        installations,
        signal,
      );
      for (const installation of found) {
        if (installation.account?.login.toLowerCase() !== owner.toLowerCase()) continue;
        if (installation.repository_selection === "all") return true;
        for (let page = 1; ; page++) {
          // Past the bound nothing is known, and Code60 never claims the App is missing.
          if (page > INSTALLATION_PAGES) return true;
          const listed = await get(
            token,
            "GET /user/installations/{installation_id}/repositories",
            { installation_id: installation.id, per_page: 100, page },
            installationRepositories,
            signal,
          );
          if (listed.repositories.some((entry) => entry.full_name.toLowerCase() === wanted))
            return true;
          if (listed.repositories.length < 100 || page * 100 >= listed.total_count) break;
        }
      }
      return false;
    },
    // Not conditional: the expiry is in the headers, and a 304 would not carry it.
    async account(token, signal) {
      let data: unknown;
      let expiration: unknown;
      try {
        ({
          data,
          headers: { "github-authentication-token-expiration": expiration },
        } = await octokit.request("GET /user", {
          headers: headers(token),
          request: signal ? { signal } : {},
        }));
      } catch (error) {
        if (signal?.aborted) throw error;
        throw problem(error, now());
      }
      const value = account.safeParse(data);
      if (!value.success) throw new GithubError("invalid-response");
      return {
        login: value.data.login,
        name: value.data.name ?? null,
        expiresAt: tokenExpiry(expiration),
      };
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
    async mergedPullRequests(token, { owner, name }, signal) {
      // GitHub cannot list merged pull requests by merge time: the recently updated closed ones
      // hold every recent merge, since a merge updates its pull request.
      const values = await get(
        token,
        "GET /repos/{owner}/{repo}/pulls",
        {
          owner,
          repo: name,
          state: "closed",
          sort: "updated",
          direction: "desc",
          per_page: CLOSED_PAGE,
        },
        z.array(pullRequest),
        signal,
      );
      return values
        .slice(0, CLOSED_PAGE)
        .flatMap(merged)
        .sort((left, right) =>
          left.mergedAt === right.mergedAt
            ? right.number - left.number
            : left.mergedAt < right.mergedAt
              ? 1
              : -1,
        )
        .slice(0, GITHUB_LIMITS.merged);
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
    async repositoryDefaults(token, { owner, name }, signal) {
      const value = await get(
        token,
        "GET /repos/{owner}/{repo}",
        { owner, repo: name },
        repositoryDefaults,
        signal,
      );
      const switches = [
        ["squash", value.allow_squash_merge],
        ["merge", value.allow_merge_commit],
        ["rebase", value.allow_rebase_merge],
      ] as const;
      const reported = switches.some(([, allowed]) => allowed !== undefined);
      return {
        defaultBranch: value.default_branch,
        ...(reported
          ? {
              mergeMethods: switches.flatMap(([method, allowed]) =>
                allowed === true ? [method] : [],
              ),
            }
          : {}),
      };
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
    forget() {
      remembered.clear();
    },
    async pullState(token, { owner, name }, number, signal) {
      const read = async (query: string) =>
        pullStateData.safeParse(
          await graphql(token, query, { owner, name, number }, signal, false, "nodes"),
        );
      // An answer GitHub would not give with each check's requirement is asked for without it.
      const parsed = await read(GITHUB_PULL_STATE_QUERY).catch((error: unknown) => {
        if (error instanceof GithubError && error.problem === "invalid-response")
          return read(GITHUB_PULL_STATE_COUNTS_QUERY);
        throw error;
      });
      if (!parsed.success) throw new GithubError("invalid-response");
      const pull = parsed.data.repository.pullRequest;
      const checks = summarizeRollup(pull.statusCheckRollup);
      return {
        id: pull.id,
        state: pull.state === "OPEN" ? "open" : pull.state === "MERGED" ? "merged" : "closed",
        head: pull.headRefOid,
        branch: pull.headRefName,
        base: pull.baseRefName,
        queue: pull.isMergeQueueEnabled,
        inQueue: pull.isInMergeQueue,
        mergeCommit: pull.mergeCommit?.oid ?? null,
        mergedAt: pull.mergedAt ?? null,
        mergeable:
          pull.mergeable === "CONFLICTING"
            ? "conflict"
            : pull.mergeable !== "MERGEABLE"
              ? "unknown"
              : pull.mergeStateStatus === "BEHIND"
                ? "behind"
                : "yes",
        checks,
        required: requiredChecks(checks, pull.statusCheckRollup?.contexts.nodes),
      };
    },
    async pullStatuses(token, { owner, name }, signal) {
      const parsed = pullStatusesData.safeParse(
        await graphql(
          token,
          GITHUB_PULL_STATUSES_QUERY,
          { owner, name, first: GITHUB_LIMITS.list },
          signal,
        ),
      );
      if (!parsed.success) throw new GithubError("invalid-response");
      return parsed.data.repository.pullRequests.nodes
        .slice(0, GITHUB_LIMITS.list)
        .map((value) => pullStatus(value, null));
    },
    async pullStatus(token, { owner, name }, { number, base, branch }, signal) {
      // A base or branch GitHub cannot compare leaves only the count unknown.
      const parsed = pullStatusData.safeParse(
        await graphql(
          token,
          GITHUB_PULL_STATUS_QUERY,
          { owner, name, number, base, branch },
          signal,
          false,
          "ref",
        ),
      );
      if (!parsed.success) throw new GithubError("invalid-response");
      const { pullRequest: value, ref } = parsed.data.repository;
      const compared = ref?.compare;
      return pullStatus(
        value,
        compared && compared.headTarget?.oid === value.headRefOid ? compared.behindBy : null,
      );
    },
    async pullRemarks(token, { owner, name }, number, signal) {
      const parsed = pullRemarksData.safeParse(
        await graphql(token, GITHUB_PULL_REMARKS_QUERY, { owner, name, number }, signal),
      );
      if (!parsed.success) throw new GithubError("invalid-response");
      const { comments, reviews } = parsed.data.repository.pullRequest;
      return [
        ...comments.nodes.map((value) => ({
          ...toRemark(value),
          kind: "comment" as const,
          at: value.createdAt,
        })),
        ...reviews.nodes.flatMap((value) =>
          value.submittedAt === null
            ? []
            : [
                {
                  ...toRemark(value),
                  kind: "review" as const,
                  at: value.submittedAt,
                  verdict: VERDICTS[value.state] ?? ("commented" as const),
                  lines: value.comments.nodes.map(({ path, line, body: text }) => ({
                    ...{ path, line, text },
                  })),
                },
              ],
        ),
      ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    },
    async enqueue(token, pull, head, signal) {
      const parsed = enqueueData.safeParse(
        await graphql(token, GITHUB_ENQUEUE_MUTATION, { pull, head }, signal, true),
      );
      // GitHub answered without a queue entry: whether the pull request is queued is unknown.
      if (!parsed.success) throw new GithubError("invalid-response", null, true);
    },
    async branchPulls(token, { owner, name }, branch, signal) {
      const values = await get(
        token,
        "GET /repos/{owner}/{repo}/pulls",
        // The owner before the branch leaves out forks, which may use the same branch name.
        {
          owner,
          repo: name,
          head: `${owner}:${branch}`,
          state: "all",
          sort: "created",
          direction: "desc",
          per_page: 10,
        },
        z.array(pullRequest.extend({ state: z.enum(["open", "closed"]) })),
        signal,
      );
      return values
        .filter((value) => value.head.ref === branch)
        .map((value) => ({
          number: value.number,
          title: value.title,
          branch,
          base: value.base.ref,
          head: value.head.sha,
          state: value.merged_at ? ("merged" as const) : value.state,
          ...(value.merged_at ? { mergedAt: value.merged_at } : {}),
        }));
    },
    async editPullRequest(token, { owner, name }, number, { title, body }, signal) {
      await change(token, signal)("PATCH /repos/{owner}/{repo}/pulls/{pull_number}", {
        owner,
        repo: name,
        pull_number: number,
        ...(title === undefined ? {} : { title }),
        ...(body === undefined ? {} : { body }),
      });
    },
    async openPullRequest(token, { owner, name }, pull, signal) {
      const opened = z.object({ number: z.number().int().positive() }).safeParse(
        await change(token, signal)("POST /repos/{owner}/{repo}/pulls", {
          owner,
          repo: name,
          head: pull.head,
          base: pull.base,
          title: pull.title,
          body: pull.body,
        }),
      );
      // GitHub answered, but not with a pull request: whether one exists is unknown.
      if (!opened.success) throw new GithubError("invalid-response", null, true);
      return { number: opened.data.number };
    },
    async write(token, { owner, name }, write, signal) {
      const send = change(token, signal);
      const repository = { owner, repo: name };
      if (write.action === "comment") {
        // A pull request's conversation comments are its issue comments.
        await send("POST /repos/{owner}/{repo}/issues/{issue_number}/comments", {
          ...repository,
          issue_number: write.number,
          body: write.body,
        });
        return {};
      }
      if (write.action === "merge") {
        const merged = z.object({ merged: z.boolean() }).safeParse(
          await send("PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge", {
            ...repository,
            pull_number: write.number,
            merge_method: write.method,
            sha: write.head,
          }),
        );
        if (!merged.success) throw new GithubError("invalid-response");
        if (!merged.data.merged) throw new GithubError("conflict");
        return {};
      }
      if (write.action === "set-state") {
        const changed = z
          .object({ state: z.string().max(20) })
          .safeParse(
            await send(
              write.target === "pull"
                ? "PATCH /repos/{owner}/{repo}/pulls/{number}"
                : "PATCH /repos/{owner}/{repo}/issues/{number}",
              { ...repository, number: write.number, state: write.state },
            ),
          );
        if (!changed.success) throw new GithubError("invalid-response");
        if (changed.data.state !== write.state) throw new GithubError("conflict");
        return {};
      }
      const { workflow_runs: runs } = await get(
        token,
        "GET /repos/{owner}/{repo}/actions/runs",
        { ...repository, head_sha: write.head, per_page: GITHUB_LIMITS.workflowRuns },
        workflowRuns,
        signal,
      );
      // Only runs of the commit that was shown, whatever GitHub's filter returned.
      const failed = runs.filter(
        (run) =>
          run.head_sha === write.head && run.conclusion && FAILED_CONCLUSIONS.has(run.conclusion),
      );
      let rerun = 0;
      for (const run of failed) {
        await send("POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs", {
          ...repository,
          run_id: run.id,
        });
        rerun += 1;
      }
      return { rerun };
    },
    async overview(token, { owner, name }, signal) {
      let data: unknown;
      let responseHeaders: Headers;
      try {
        ({ data, headers: responseHeaders } = await octokit.request("POST /graphql", {
          query: GITHUB_OVERVIEW_QUERY,
          variables: { owner, name, first: GITHUB_LIMITS.list },
          headers: headers(token),
          request: signal ? { signal } : {},
        }));
      } catch (error) {
        if (signal?.aborted) throw error;
        throw problem(error, now());
      }
      const response = graphqlResponse.safeParse(data);
      if (!response.success) throw new GithubError("invalid-response");
      const errors = response.data.errors ?? [];
      // A token that cannot read a pull request's checks still lists it: GitHub answers with that
      // rollup null and an error at its path. Any other error fails the whole read.
      const unreadable = new Set<number>();
      for (const error of errors) {
        const [repository, pulls, nodes, index, field] = error.path ?? [];
        if (
          error.path?.length === 5 &&
          repository === "repository" &&
          pulls === "pullRequests" &&
          nodes === "nodes" &&
          typeof index === "number" &&
          field === "statusCheckRollup"
        ) {
          unreadable.add(index);
          continue;
        }
        const failure = GRAPHQL_PROBLEMS[error.type ?? ""] ?? "invalid-response";
        throw new GithubError(
          failure,
          failure === "rate-limited" ? retryAt(responseHeaders, now()) : null,
        );
      }
      const parsed = overviewData.safeParse(response.data.data);
      if (!parsed.success) throw new GithubError("invalid-response");
      const { pullRequests, issues } = parsed.data.repository;
      return {
        pullRequests: pullRequests.nodes.slice(0, GITHUB_LIMITS.list).map((pull, index) => ({
          number: pull.number,
          title: pull.title,
          author: pull.author?.login ?? null,
          draft: pull.isDraft,
          branch: pull.headRefName,
          base: pull.baseRefName,
          updatedAt: pull.updatedAt,
          head: pull.headRefOid,
          checks: unreadable.has(index) ? null : summarizeRollup(pull.statusCheckRollup),
        })),
        issues: issues.nodes.slice(0, GITHUB_LIMITS.list).map((issue) => ({
          number: issue.number,
          title: issue.title,
          author: issue.author?.login ?? null,
          labels: (issue.labels?.nodes ?? [])
            .flatMap((label) => (label?.name ? [label.name.slice(0, 100)] : []))
            .slice(0, 20),
          comments: issue.comments.totalCount,
          updatedAt: issue.updatedAt,
        })),
      };
    },
  };
}
