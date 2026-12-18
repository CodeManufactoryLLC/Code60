import { z } from "zod";
import { FACTORY_HELD_STAGES } from "./factory-line.js";
import type { PluginManifest } from "./plugin.js";
import {
  NEW_PROJECT_TASK_STATUS,
  PROJECT_TASK_LIMIT,
  PROJECT_TASK_STATUS_LIST,
  PROJECT_TASK_STATUSES,
  type ProjectTaskStatus,
  type ProjectTaskStatusEntry,
} from "./tasks.js";

z.config({ jitless: true });

/**
 * The Factory: one per project, off until a person turns it on. These task statuses
 * are its own: a person puts a task in Queued with Add to Factory queue, and only the Factory moves
 * it on from there. Needs attention also holds a manual run that did not complete.
 */
export type FactoryStatusId = Extract<ProjectTaskStatus, `factory-${string}`>;
export const isFactoryStatus = (id: string): id is FactoryStatusId =>
  id.startsWith("factory-") && PROJECT_TASK_STATUS_LIST.some((entry) => entry.id === id);
export const FACTORY_STATUSES = PROJECT_TASK_STATUS_LIST.filter(
  (entry): entry is Extract<ProjectTaskStatusEntry, { id: FactoryStatusId }> =>
    isFactoryStatus(entry.id),
);
export const FACTORY_STATUS_IDS: readonly FactoryStatusId[] = FACTORY_STATUSES.map(
  (entry) => entry.id,
);

const counter = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const FACTORY_LIMITS = {
  /** Changes sent outside Code60 that are kept for one task. */
  sent: 20,
  maxReviews: 10,
  reviewNotes: 2_000,
  protectedPaths: 2_000,
  /** Minutes without any check on a merge commit before a Factory that needs none calls it built. */
  quietMinutes: 5,
  /** Check runs of a merge commit shown on a Factory read; the first ones GitHub lists. */
  checkRuns: 50,
  /** Characters of one check run's name as shown. */
  checkRunName: 200,
  /** Merge commits whose check runs the Factory keeps in memory to show, across projects. */
  checkedCommits: 100,
  reviewSummary: 1_000,
  findings: 20,
  finding: 1_000,
  /** The findings of one review as saved text and as a pull request comment. */
  findingsText: 12_000,
  branch: 200,
  check: 2_000,
  note: 500,
  /** Git's or GitHub's own words behind a note: the bound of the backend's user error text. */
  detail: 2_048,
  everyMinutes: 1_440,
  maxMinutes: 10_080,
  maxAttempts: 10,
  /**
   * Times the Factory merges the base branch into one build's branch and leaves conflicts, before
   * it asks a person (SEC-4.5.17).
   */
  baseUpdates: 3,
  /** Times it does so without conflicts, before it asks a person: other builds merged first. */
  cleanUpdates: 10,
  /** Builds of one project that may run at once (SEC-2.3.4). */
  buildsAtOnce: 5,
  /** Files of one base update that conflict, as listed in its repair task. */
  conflictFiles: 100,
  /** Characters of a running review's reply kept in memory to watch; the latest are kept. */
  reviewStream: 20_000,
  /** A provider's id, as a workflow names it. */
  provider: 128,
} as const;

/**
 * The provider a build runs with: a spec's own, chosen when it was queued, or the Factory's. Absent
 * means the next one along: the Factory's setting, then Code60's default provider.
 */
export const factoryProviderSchema = z.string().trim().min(1).max(FACTORY_LIMITS.provider);

/**
 * What the reviewer has written so far in a review that is running now, for a person to watch.
 * Untrusted model output: shown as plain text, never as markdown or links. Kept in memory only.
 */
export const factoryReviewStreamSchema = z
  .strictObject({
    text: z.string().max(FACTORY_LIMITS.reviewStream),
    /** Earlier text was dropped to keep the stream within its limit. */
    truncated: z.boolean(),
  })
  .nullable();
export type FactoryReviewStream = z.infer<typeof factoryReviewStreamSchema>;

/**
 * Branches the Factory builds on: `code60/factory-<workflow id>`, one for each build (builds started
 * before that use `code60/factory-<task id>`). Nothing else may use the prefix.
 */
export const FACTORY_BRANCH_PREFIX = "code60/factory-";

/**
 * The one label for each stage that the Factory puts on a spec's linked issue and on its own pull
 * request (SEC-4.5.16). It changes only labels in this fixed set, and never one outside it.
 */
export const FACTORY_STAGE_LABELS = {
  "factory-queued": "code60:queued",
  "factory-building": "code60:building",
  "factory-review": "code60:in-review",
  "factory-deploying": "code60:deploying",
  "factory-attention": "code60:needs-attention",
  done: "code60:done",
} as const satisfies Partial<Record<ProjectTaskStatus, `code60:${string}`>>;
export type FactoryStageLabel = (typeof FACTORY_STAGE_LABELS)[keyof typeof FACTORY_STAGE_LABELS];
export const FACTORY_STAGE_LABEL_SET = Object.values(FACTORY_STAGE_LABELS) as [
  FactoryStageLabel,
  ...FactoryStageLabel[],
];
/** The stage label of a status, or null for a status with none (Draft, Ready, Running). */
export const factoryStageLabel = (status: string): FactoryStageLabel | null =>
  (FACTORY_STAGE_LABELS as Record<string, FactoryStageLabel>)[status] ?? null;
/** Minutes to wait after each failed try at the labels of one stage; then it waits for the next stage. */
export const FACTORY_LABEL_BACKOFF_MINUTES = [2, 10, 60] as const;
/** Specs whose labels the Factory changes in one step of one project. */
export const FACTORY_LABELS_PER_STEP = 3;
/** How many of a task's builds the Factory remembers the workflow of. */
export const FACTORY_WORKFLOW_HISTORY = 20;
/** Pull requests the Factory reads in one step of one project, to follow them in every stage. */
export const FACTORY_PULL_READS_PER_STEP = 5;
/** Minutes between two reads of a pull request whose spec the Factory is not working on. */
export const FACTORY_PULL_IDLE_MINUTES = 5;

/** What a person lets the Factory do. Only the Factory page saves these (SEC-2.3.1). */
/** Where a project keeps its specs: in Code60's database only, or also in its repository. */
export const FACTORY_SPEC_STORAGE = ["database", "repository"] as const;

export const factorySettingsSchema = z.strictObject({
  /** The local branch each build starts from. */
  baseBranch: z.string().trim().min(1).max(FACTORY_LIMITS.branch),
  /** A command every task must pass, added to each task's checks; empty for none. */
  checkCommand: z.string().trim().max(FACTORY_LIMITS.check),
  /** Minutes between the start of one build and the start of the next. */
  everyMinutes: z.number().int().min(1).max(FACTORY_LIMITS.everyMinutes),
  /** Minutes one build may take before the Factory stops it (SEC-2.3.4). */
  maxMinutes: z.number().int().min(1).max(FACTORY_LIMITS.maxMinutes),
  /** How many times the Factory builds one task before it refuses (SEC-2.3.4). */
  maxAttempts: z.number().int().min(1).max(FACTORY_LIMITS.maxAttempts),
  /**
   * How many of the project's specs may build at once, each in its own worktree (SEC-2.3.4).
   * One unless a person raises it: a project's checks may not survive running side by side.
   */
  buildsAtOnce: z.number().int().min(1).max(FACTORY_LIMITS.buildsAtOnce).default(1),
  /** Allow what agents ask for without a person; otherwise every ask is denied (SEC-2.3.3). */
  autoApprove: z.boolean(),
  /** How many times the reviewer reads one task's pull request before the Factory stops. */
  maxReviews: z.number().int().min(1).max(FACTORY_LIMITS.maxReviews),
  /** Extra rules a person gives the reviewer; empty for none. */
  reviewNotes: z.string().trim().max(FACTORY_LIMITS.reviewNotes),
  /** Merge an approved pull request without a person (SEC-4.5.12); otherwise wait for one. */
  autoMerge: z.boolean(),
  mergeMethod: z.enum(["squash", "merge", "rebase"]),
  /** Merge only when at least one check ran on the approved commit. */
  requireChecks: z.boolean(),
  /** Paths only a person may merge, as patterns separated by commas, added to the fixed ones (SEC-4.5.13). */
  protectedPaths: z.string().trim().max(FACTORY_LIMITS.protectedPaths),
  /**
   * Leave a pull request that changes a protected path for a person to merge (SEC-4.5.13).
   * Off unless a person turns it on: the Factory then merges such a pull request like any other
   * the reviewer approved.
   */
  holdProtectedPaths: z.boolean().default(false),
  /**
   * Where the project keeps its specs. `database`: in Code60 only. `repository`: also as a file in
   * each pull request, which the Factory writes from the spec revision it built just before each
   * push (SEC-2.3.11). Database unless a person chooses the repository.
   */
  specStorage: z.enum(FACTORY_SPEC_STORAGE).default("database"),
  /** The provider every build runs with unless its spec names one; absent for Code60's default. */
  provider: factoryProviderSchema.optional(),
});
export type FactorySettings = z.infer<typeof factorySettingsSchema>;
export const FACTORY_DEFAULT_SETTINGS: FactorySettings = {
  baseBranch: "main",
  checkCommand: "",
  everyMinutes: 15,
  maxMinutes: 120,
  maxAttempts: 3,
  buildsAtOnce: 1,
  autoApprove: false,
  maxReviews: 3,
  reviewNotes: "",
  autoMerge: false,
  mergeMethod: "squash",
  requireChecks: true,
  protectedPaths: "",
  holdProtectedPaths: false,
  specStorage: "database",
};

/** Paths the Factory never merges a change to on its own; no setting removes them (SEC-4.5.13). */
export const FACTORY_PROTECTED_PATHS = [
  ".github/**",
  "CODEOWNERS",
  "SECURITY.md",
  "CONSTITUTION.md",
] as const;

const pathPattern = (pattern: string): RegExp => {
  const text = pattern
    .trim()
    .replace(/^\.?\/+/, "")
    .replace(/\/+$/, "/**");
  const source = text
    .split(/(\*\*\/|\*\*|\*)/)
    .map((part) =>
      part === "**/"
        ? "(?:.*/)?"
        : part === "**"
          ? ".*"
          : part === "*"
            ? "[^/]*"
            : part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"),
    )
    .join("");
  // As in .gitignore: a pattern with no slash matches in every folder, and a pattern that
  // names a folder covers everything in it.
  return new RegExp(`^${text.includes("/") ? "" : "(?:.*/)?"}${source}(?:/.*)?$`, "i");
};

/**
 * The first pattern that protects `path`, or undefined. Case is ignored, since some file systems
 * ignore it. `extra` holds a person's own patterns, separated by commas or line ends: `*` matches within a name,
 * `**` across folders, a pattern with no slash matches in every folder, and a folder covers
 * everything in it.
 */
export function factoryProtectedPath(path: string, extra = ""): string | undefined {
  const patterns = [
    ...FACTORY_PROTECTED_PATHS,
    ...extra
      .split(/[\n,]/)
      .map((line) => line.trim())
      .filter(Boolean),
  ];
  return patterns.find((pattern) => pathPattern(pattern).test(path));
}

/** What the reviewer answers (utility.factory-review). Keys it adds are dropped. */
export const factoryReviewSchema = z.object({
  decision: z.enum(["approve", "changes"]),
  summary: z.string().max(FACTORY_LIMITS.reviewSummary),
  findings: z
    .array(
      z.object({
        file: z.string().max(300).default(""),
        problem: z.string().trim().min(1).max(FACTORY_LIMITS.finding),
      }),
    )
    .max(FACTORY_LIMITS.findings)
    .default([]),
});
export type FactoryReview = z.infer<typeof factoryReviewSchema>;

/**
 * Reads a reviewer's reply. An approval that still lists findings counts as a request for changes,
 * and a request for changes with no finding is not a usable answer.
 */
export function parseFactoryReview(reply: string): FactoryReview {
  const review = factoryReviewSchema.parse(
    JSON.parse(reply.trim().replace(/^```(?:json)?\s*|\s*```$/g, "")),
  );
  if (review.decision === "changes" && review.findings.length === 0)
    throw new Error("The reviewer asked for changes without naming one");
  return review.findings.length ? { ...review, decision: "changes" } : review;
}

/** One change the Factory sent outside Code60 for a task, and what came of it (SEC-2.3.8). */
const factorySentSchema = z.strictObject({
  kind: z.enum(["push", "pull-request", "comment", "merge", "label"]),
  /** The commit sent; absent when a push failed before the commit was known. */
  commit: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .optional(),
  /** `unknown`: no answer came back, so it may or may not have happened. */
  outcome: z.enum(["done", "failed", "unknown"]),
  at: z.string().max(40),
  /** The pull request that was opened, or the issue or pull request that was labelled. */
  number: counter.min(1).optional(),
  /** The stage label that was set; absent when the stage labels were removed. */
  label: z.enum(FACTORY_STAGE_LABEL_SET).optional(),
});

/** One check run, or commit status, on a merge commit as the deploy step last read it. */
export const factoryCheckRunSchema = z.strictObject({
  name: z.string().max(FACTORY_LIMITS.checkRunName),
  state: z.enum(["passed", "failed", "running"]),
});
export type FactoryCheckRun = z.infer<typeof factoryCheckRunSchema>;

/** A task the Factory queued, with the build it last started for it. */
export const factoryItemSchema = z.strictObject({
  taskId: z.string().uuid(),
  specId: z.string().uuid(),
  /** The spec revision a person fully approved; absent while the spec waits for approval. */
  approvedRevision: counter.min(1).optional(),
  /** The provider chosen when the spec was queued; absent for the Factory's own. */
  provider: factoryProviderSchema.optional(),
  /**
   * The provider the latest build started with, whichever one chose it; absent before a build and
   * for builds started by an older release.
   */
  builtWith: factoryProviderSchema.optional(),
  /** The workflow building the task, or the one that last built it. */
  workflowId: z.string().uuid().optional(),
  /**
   * Every workflow that built the task, oldest first, so an earlier build's turns can still be
   * found after the spec is built again. Absent on items an older release wrote.
   */
  workflowIds: z.array(z.string().uuid()).max(FACTORY_WORKFLOW_HISTORY).optional(),
  /** The spec revision that workflow was built from. */
  builtRevision: counter.min(1).optional(),
  /** How many builds the Factory started for the task. */
  attempts: counter.optional(),
  startedAt: z.string().max(40).optional(),
  /**
   * When the first build of the spec's approved revision started. Set by the Factory alone, kept
   * while `startedAt` moves on with each step, and set again when a new revision builds; absent
   * for builds started by an older release.
   */
  firstStartedAt: z.string().max(40).optional(),
  /**
   * When the Factory itself moved the spec to Done after its merge commit's checks; absent for a
   * spec a person marked done, and cleared when a build starts again.
   */
  doneAt: z.string().max(40).optional(),
  /** True while that workflow runs for the Factory. */
  building: z.boolean().optional(),
  /** The commit of the build that was pushed to `origin`. */
  commit: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .optional(),
  /**
   * The pushed commit when the Factory wrote the spec's file itself just before pushing it
   * (SEC-2.3.11), so the reviewer may leave that one file out of what it reads. Absent when the
   * pushed commit holds no file of Code60's own.
   */
  specFileCommit: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .optional(),
  /** True from just before the pull request is asked for until GitHub's answer is saved. */
  opening: z.boolean().optional(),
  /** The pull request the Factory opened, and the repository as owner/name. */
  pull: counter.min(1).optional(),
  repository: z.string().max(150).optional(),
  /**
   * That pull request as GitHub had it when the Factory last read it. The Factory reads it in
   * every stage of the spec until it is merged; absent until the first read of an older item.
   */
  pullState: z.enum(["open", "closed", "merged"]).optional(),
  /** What the Factory does next for a task in In review; absent when it does nothing more. */
  stage: z.enum(["review", "repair", "merge", "deploy"]).optional(),
  /**
   * Where the Factory's work on a task in Needs attention stopped, so that a person can let it go
   * on from there instead of building again. Absent when there is nothing to go on with.
   */
  stoppedAt: z.enum(["build", "review", "repair", "merge", "deploy"]).optional(),
  /**
   * The task's workflow waits with a question about a step that stopped after the build; the
   * Factory takes that step again once the person answers it there.
   */
  asked: z.boolean().optional(),
  /**
   * The stage of the line whose gate holds the spec now that the Factory's work before it is done
   * (SEC-2.3.10): a person's gate waits for play, a system gate for its turn or for room under its
   * backpressure limit. Absent while nothing holds it.
   */
  heldFor: z.enum(FACTORY_HELD_STAGES).optional(),
  /** A person let the spec through that gate with play; the Factory goes on at its next step. */
  releasedFor: z.enum(FACTORY_HELD_STAGES).optional(),
  /**
   * The last of those gates this build passed, so a step taken again, after a failure or a
   * Continue, is not held again. Cleared when a new build starts.
   */
  passed: z.enum(FACTORY_HELD_STAGES).optional(),
  /** Reviews a person allowed on top of the saved limit, by continuing a task that reached it. */
  extraReviews: counter.optional(),
  /** True from just before the merge is asked for until GitHub's answer is saved. */
  merging: z.boolean().optional(),
  /** The Factory asked GitHub to merge, or to queue, this pull request. It never asks twice. */
  mergeAsked: z.boolean().optional(),
  /** The commit the merge made on the base branch; its checks are "the build" (SEC-4.5.14). */
  mergeCommit: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .optional(),
  /** The first workflow of this build; its starting commit is what a review compares against. */
  buildWorkflowId: z.string().uuid().optional(),
  /** The local branch that holds `commit`: the task's branch, or the branch of the last repair. */
  headBranch: z.string().max(FACTORY_LIMITS.branch).optional(),
  /** How many reviews the reviewer finished for this build. */
  reviews: counter.optional(),
  /** The commit the reviewer approved. Only this exact commit counts as reviewed (SEC-2.3.6). */
  approvedCommit: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .optional(),
  /** What the last review asked for, as the reviewer wrote it: untrusted text. */
  findings: z.string().max(FACTORY_LIMITS.findingsText).optional(),
  /**
   * The note a person added to the choice that starts the next repair of `findings`, passed to
   * that repair as their guidance, then dropped once it starts: untrusted text.
   */
  guidance: z.string().max(FACTORY_LIMITS.note).optional(),
  /** True from just before the findings are posted as a comment until the answer is saved. */
  commenting: z.boolean().optional(),
  /** True while a repair workflow runs. */
  repairing: z.boolean().optional(),
  /**
   * True while the Factory brings the task's branch up to its base branch (SEC-4.5.17): from just
   * before the base branch is merged in until the result is pushed. The repair that runs
   * meanwhile resolves the conflicts of that merge instead of a review's findings.
   */
  updating: z.boolean().optional(),
  /** How many times merging the base branch into this build's branch left conflicts. */
  updates: counter.optional(),
  /** How many times it merged cleanly: another build merged first (SEC-4.5.17). */
  cleanUpdates: counter.optional(),
  /** When the build's branch last took its base branch: its start, or its last base update. */
  baseAt: z.string().max(40).optional(),
  /**
   * When the spec joined its project's merge lane, once Deploying's gate let it through: the
   * earliest in the lane merges first, one at a time (SEC-4.5.12).
   */
  laneAt: z.string().max(40).optional(),
  /** When the Factory saw its pull request merged, which moves the base of every other build. */
  mergedAt: z.string().max(40).optional(),
  /**
   * The commit of the base branch that was last merged into the task's branch. A review and the
   * protected paths compare against it, so they see the task's change and not the base branch's.
   */
  baseCommit: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .optional(),
  /**
   * The stage labels on the spec's issue and pull request (SEC-4.5.16): what they last matched, as
   * the label, the issue and the pull request in one key, and the key that failed, how many
   * tries failed and when the next may start.
   */
  labels: z
    .strictObject({
      applied: z.string().max(100).optional(),
      failed: z
        .strictObject({ key: z.string().max(100), tries: counter, after: z.string().max(40) })
        .optional(),
    })
    .optional(),
  /** What the Factory sent outside Code60 for the task, oldest first. */
  sent: z.array(factorySentSchema).max(FACTORY_LIMITS.sent).optional(),
  /** Why the task is where it is, in words for the person. */
  note: z.string().max(FACTORY_LIMITS.note).optional(),
  /**
   * The words of the failure behind `note`, such as Git's output for a failed push (SEC-4.5.11),
   * redacted and bounded by the backend. For the person only: never sent to an agent, a workflow's
   * coordinator, or a log. Cleared whenever the note changes.
   */
  detail: z.string().max(FACTORY_LIMITS.detail).optional(),
  /** The task's name when the Factory was read; not saved with the item. */
  taskName: z.string().max(500).optional(),
  /**
   * The check runs of `mergeCommit` as the deploy step last read them, since Code60 started; not
   * saved with the item. Names are GitHub's, bounded and shown as plain text.
   */
  checks: z
    .strictObject({
      runs: z.array(factoryCheckRunSchema).max(FACTORY_LIMITS.checkRuns),
    })
    .optional(),
});
export type FactoryItem = z.infer<typeof factoryItemSchema>;

/** How often the Factory checks every open project's queue, in milliseconds. */
export const FACTORY_CHECK_MS = 30_000;

/** One project's Factory. `revision` is 0 until the Factory is first saved. */
export const factorySchema = z.strictObject({
  enabled: z.boolean(),
  revision: counter,
  settings: factorySettingsSchema,
  /** When the Factory last started a build. */
  lastStartedAt: z.string().max(40).optional(),
  /** When the Factory last checked its queues, since Code60 started; not saved. */
  checkedAt: z.string().max(40).optional(),
  /** True while a person's Pull now waits for the next check; not saved. */
  pullAsked: z.literal(true).optional(),
  items: z.array(factoryItemSchema).max(PROJECT_TASK_LIMIT),
  /** Code60's default provider, which builds a spec when neither it nor Build with names one. Not saved. */
  defaultProvider: factoryProviderSchema.optional(),
  /**
   * Code60's providers a build can run with, each marked ready once connected, for Build with;
   * absent until the workflow service can list them. Not saved.
   */
  providers: z
    .array(
      z.strictObject({
        id: factoryProviderSchema,
        name: z.string().max(200),
        ready: z.boolean(),
      }),
    )
    .max(100)
    .optional(),
});
export type Factory = z.infer<typeof factorySchema>;

/** Saved Factories the Factory page lists at most, one per known project. */
export const ALL_FACTORIES_LIMIT = 10_000;

/** One project's Factory in the list of every project's Factory. */
const factoryOverviewSchema = z.strictObject({
  projectId: z.string().uuid(),
  enabled: z.boolean(),
  lastStartedAt: z.string().max(40).optional(),
  /** Tasks in each Factory status, in `FACTORY_STATUSES` order; only while the Factory is on. */
  counts: z.array(counter).length(FACTORY_STATUSES.length).optional(),
});

/** Every known project whose Factory was saved. A project that is not listed has its Factory off. */
export const allFactoriesSchema = z.strictObject({
  factories: z.array(factoryOverviewSchema).max(ALL_FACTORIES_LIMIT),
});
export type AllFactories = z.infer<typeof allFactoriesSchema>;

/** Specs `tokens` answers for at most: every spec the Factory has records of building. */
export const FACTORY_TOKEN_SPECS_LIMIT = 10_000;

/**
 * Estimated tokens agents spent on each spec the Factory built: its spec chat, the workers that
 * chat dispatched, and its builds, repairs and reviews, from Code60's usage records (90 days, as
 * Usage keeps them). A spec it never built is left out.
 */
export const factoryTokensSchema = z.strictObject({
  specs: z
    .array(z.strictObject({ specId: z.string().uuid(), totalTokens: counter }))
    .max(FACTORY_TOKEN_SPECS_LIMIT),
});
export type FactoryTokens = z.infer<typeof factoryTokensSchema>;

/**
 * One spec's tokens by the stage of the line it was in when each agent turn started, in line order,
 * stages with none left out. A review always counts in In review. A turn from before Code60 kept a
 * spec's stages counts in Building.
 */
export const factorySpecTokensSchema = z.strictObject({
  totalTokens: counter,
  stages: z
    .array(z.strictObject({ status: z.enum(PROJECT_TASK_STATUSES), totalTokens: counter }))
    .max(PROJECT_TASK_STATUSES.length),
});
export type FactorySpecTokens = z.infer<typeof factorySpecTokensSchema>;

/** One agent turn spent on a spec: when it started, its tokens, and whether the reviewer took it. */
export interface FactoryTokenTurn {
  startedAt: string;
  tokens: number;
  review: boolean;
  /** True for a spec chat turn or a turn of a worker the spec chat dispatched. */
  chat?: boolean;
}

/**
 * Sums `turns` by the stage the spec was in when each started, given when it entered each stage,
 * oldest first. Reviews count in In review. A turn before the first known move counts in the
 * spec-writing stage when it is a chat turn, and in Building otherwise.
 */
export function factoryStageTokens(
  turns: readonly FactoryTokenTurn[],
  moves: readonly { status: ProjectTaskStatus; at: string }[],
): FactorySpecTokens {
  const sums = new Map<ProjectTaskStatus, number>();
  let totalTokens = 0;
  for (const turn of turns) {
    let status: ProjectTaskStatus = turn.chat ? NEW_PROJECT_TASK_STATUS : "factory-building";
    if (turn.review) status = "factory-review";
    else
      for (const move of moves) {
        if (Date.parse(move.at) > Date.parse(turn.startedAt)) break;
        status = move.status;
      }
    sums.set(status, (sums.get(status) ?? 0) + turn.tokens);
    totalTokens += turn.tokens;
  }
  return {
    totalTokens,
    stages: PROJECT_TASK_STATUSES.flatMap((status) => {
      const tokens = sums.get(status) ?? 0;
      return tokens > 0 ? [{ status, totalTokens: tokens }] : [];
    }),
  };
}

export const FACTORY_PLUGIN = {
  id: "factory",
  label: "Factory",
  page: {
    id: "factory",
    initialOrder: 40,
    label: "Factory",
    group: "apps",
    parent: "apps",
    order: 8,
    // Line asks for a database itself, so the page opens without one.
    database: false,
    icon: "app-factory",
  },
  capability: {
    id: "factory",
    label: "Factory",
    purpose:
      "Build a project's approved specs unattended. Add to Factory queue (Factory line or Projects list) queues an approved spec last. On its schedule the Factory builds the first queued spec from the base branch's current commit on GitHub, on a branch of its own, up to Builds at once side by side (1 by default, at most 5), each in its own worktree, with the provider it was queued with, else the Factory's Build with setting, else Code60's default provider; while GitHub cannot be read the spec waits in Queued. It pushes, opens a pull request, has it reviewed and repairs the findings. Each of the line's ten stages has a gate, shared by every project, that a person or the system controls: the system moves one spec in every few minutes (Relay writes the next step, the Factory approves, queues, starts a build, sends it to review, merges it, marks it Done), while a person's gate holds the spec until play is pressed on it. With Deploying's gate the system's, it merges an approved pull request once its checks pass and follows the merge's checks to Done. Until a spec's pull request merges, it reads it in every stage: a merge by anyone stops its build or repair and follows the merge's checks to Done; a close ends a review or repair in Needs attention. A project's approved pull requests merge one at a time, in the order they passed Deploying's gate. At its turn, if the base branch moved (another spec merged, or it conflicts or is behind), the Factory merges it into the build's branch (never a rebase), has a repair resolve conflicts, pushes and has the new commit reviewed: up to 3 times per build with conflicts, 10 without. It labels the spec's GitHub issue and pull request with the stage (code60: then queued, building, in-review, deploying, needs-attention or done). Repairs are more tasks of the build's workflow. When a later step stops, that workflow retries it (up to three times) or asks you there with choices (at the review limit, repair with as many reviews again, else take the step again; leave it to you; back to Ready), a note reaching the repair as guidance; the rest goes to Needs attention, each an Inbox alert and a Debugger case that open the spec, where Continue retries the step without rebuilding. A build or repair that cannot go on (retries, minutes, provider, a stage check) waits with a question (a Debugger case Relay may answer): the spec keeps its stage, an Inbox alert opens its Building tab and your answer lets it go on; waiting counts toward no limit.",
    access:
      "Always on; Sidebar → Factory, or the Code60 wordmark in the header once a database is connected, opens on Line: a board of Carbon diagram cards across the page, each at most 24rem wide, one per stage of a spec's trajectory, numbered 1 Intent, 2 Requirements, 3 Design, 4 Plan, 5 Ready, 6 Queued, 7 Building, 8 In review, 9 Deploying, 10 Done, in two rows, left to right, the same numbers a spec's tabs have; a draft sits on the first step still to write, or on Plan once all four are written and it waits for approval; a spec that needs attention stays on the stage where it stopped, marked Needs attention, and a spec run by hand sits on Building; each card's gate sits at its upper right: a person icon for a human-controlled gate or a robot icon for a system-controlled one, which opens the gate's settings (Human or System; for System, pull a spec every so many minutes, 5 by default; and, apart from that, Backpressure with a limit of specs; Intent's gate stays a person's); each card's title shows its count of specs, as (5/7) with its limit while backpressure is on, in red past it; each card lists every project's specs newest first as rounded cards titled with their title (hover names the project), each title opens the spec, its pull request's number opens it on GitHub after you confirm the address, each with play at its upper right, the spec's one next step (write the next step, which opens the spec and has Relay write it; Approve spec; Add to Factory queue; Pull now for a project's first queued spec; Continue for one that needs attention; Send to review, Merge or Mark done for a spec a person's gate holds), which first asks for confirmation when it would pull a spec into a stage at its backpressure limit, off with the reason as its hover text while the Factory works on the spec, another spec is ahead of it, or it is done, each spec from Queued on naming under its title the provider that builds it (hover says why), each card's Actions as on the Projects list, each card's estimate of tokens spent on it (its spec chat, the workers that chat dispatched, builds, repairs and reviews; read every 15 seconds), which opens a dialog with them by the stage each turn began in (reviews: In review; spec writing: Draft) and their total, Watch on each spec from Building on (opens a dialog with the live view of the workflow that built it: its tasks and activity, and the Factory's review, repair, merge and check steps after the build; while the spec's review runs, the reviewer's text so far streams above it as plain text, its latest 20,000 characters, kept in memory only until the review ends or stops), and New spec on Intent's + button (asks for the project, then opens the new spec); Queued's card counts down to the soonest next pull, or shows Waiting while a spec builds, By hand while Building's gate is a person's, Full while Building is at its backpressure limit, Closed while the project is not open, or Off while its Factory is off; Building's Pull now button asks for confirmation (warning first when Building is at its backpressure limit), then has each Factory with a queued spec pull at its next check without waiting for Building's gate (off while nothing queued can start, its hover text saying why); Sidebar → Projects → a project → Settings shows that project's Factory, or New Factory (Project, Build, Review, Merge) when it has none, which turns it on; there a timer counts down to its next pull from the queue (the first of its checks, every 30 seconds, after Building's gate's minutes), or says why it pulls nothing (off, project closed, build or review still running); its switch and settings with Save come next; Stages lists each stage (Draft for specs being written or approved but not queued, then Queued, Building, In review, Deploying, Needs attention, Done) as a flowchart of cards (down arrows through the pipeline, arrows across to Needs attention from Building, In review and Deploying) with each spec as a collapsed row showing its title, which opens to show its note, the provider that builds it and why (its build's, else the one it was queued with, else the default) and its pull request, Open spec (the spec on the Specs page, with its build, pull request and activity) and Open Workflow (the spec's Building tab); a Ready spec's Actions on the Line or the Projects list → Add to Factory queue, which asks which provider builds it (the Factory's own or a connected one) when more than one is connected; Build with in a project's Factory settings picks the Factory's own; Back to Ready takes a spec out of the queue or stops its build",
    prerequisite: "database",
    agentAccess: "existing-tools",
    limitations:
<<<<<<< HEAD
      "One Factory per project, each off until a person turns it on. It works only while Code60 runs with the project open and the checkout is free. It pushes only its own branch, with your Git sign-in, and never builds from a local branch. It changes only its own code60: stage labels; a label it cannot set is tried up to four times and never stops a build. Deploying's gate is a person's by default (the system's where a person had turned merging on before), so merging waits for Merge; it never bypasses branch protection, and leaves changes to .github, CODEOWNERS, SECURITY.md, CONSTITUTION.md or saved paths to a person only where a setting says so. Permissions a build asks for are denied unless a setting allows all. A system gate pulls at most one spec every 1 to 1,440 minutes; backpressure limits run from 1 to 999 specs; at most 10,080 minutes per build, 10 builds per spec. Gates act only for open projects. A system gate asks an idle Relay to write a step once per spec change; an unchanged spec shows Waits for a change. Only a person saves the gates or lets a held spec through. A spec queued while its Factory is off waits until it is on. A spec can be queued only with a connected provider; while the provider it names is not connected it waits in Queued, uncounted, and the next spec may build first. The reviewer always uses Code60's default provider. Only the Factory moves a spec out of Queued, except Back to Ready, which also stops a build. A spec rewritten after it was queued goes back to Draft, to be approved and queued again. No agent can turn it on or change its settings or limits. Relay alone answers for its result: it may approve a fully written spec, queue an approved one (with a connected provider when you ask it for one), continue or move back to Ready a stopped one, pull now and answer a waiting build's question, with the same checks as the page, and the spec's note says when Relay acted. Custom Assistants and project chats cannot. With Retry failed work on, the Debugger's repair may also queue a stopped spec again. A spec's tokens are Usage's estimates, kept 90 days; tokens spent writing the spec in a chat, and reviews from before Code60 recorded which build they read, are not counted, and turns from before Code60 kept a spec's stages count in Building.",
||||||| 7d10a41a
      "One Factory per project, each off until a person turns it on. It works only while Code60 runs with the project open and the checkout is free. It pushes only its own branch, with your Git sign-in, and never builds from a local branch. It changes only its own code60: stage labels; a label it cannot set is tried up to four times and never stops a build. Deploying's gate is a person's by default (the system's where a person had turned merging on before), so merging waits for Merge; it never bypasses branch protection, and leaves changes to .github, CODEOWNERS, SECURITY.md, CONSTITUTION.md or saved paths to a person only where a setting says so. Permissions a build asks for are denied unless a setting allows all. A system gate pulls at most one spec every 1 to 1,440 minutes; backpressure limits run from 1 to 999 specs; at most 10,080 minutes per build, 10 builds per spec. Gates take effect only for open projects, and A system gate asks an idle Relay to write a step once per spec change; an unchanged spec shows Waits for a change. Only a person saves the gates or lets a held spec through. A spec can be queued while the project's Factory is off; it waits until the Factory is on. A spec can be queued only with a connected provider; while the provider it names is not connected it waits in Queued, uncounted, and the next spec may build first. The reviewer always uses Code60's default provider. Only the Factory moves a spec out of Queued, except Back to Ready, which also stops a build. A spec written again after it was queued goes back to Draft, to be approved and queued again. No agent can turn it on or change its settings or limits. Relay alone answers for its result: it may approve a fully written spec, queue an approved one (with a connected provider when you ask it for one), continue or move back to Ready a stopped one, pull now and answer a waiting build's question, with the same checks as the page, and the spec's note says when Relay acted. Custom Assistants and project chats cannot. With Retry failed work on, the Debugger's repair may also queue a stopped spec again. A spec's tokens are Usage's estimates, kept 90 days; tokens spent writing the spec in a chat, and reviews from before Code60 recorded which build they read, are not counted, and turns from before Code60 kept a spec's stages count in Building.",
=======
      "One Factory per project, each off until a person turns it on. It works only while Code60 runs with the project open and the checkout is free. It pushes only its own branch, with your Git sign-in, and never builds from a local branch. It changes only its own code60: stage labels; a label it cannot set is tried up to four times and never stops a build. Deploying's gate is a person's by default (the system's where a person had turned merging on before), so merging waits for Merge; it never bypasses branch protection, and leaves changes to .github, CODEOWNERS, SECURITY.md, CONSTITUTION.md or saved paths to a person only where a setting says so. Permissions a build asks for are denied unless a setting allows all. A system gate pulls at most one spec every 1 to 1,440 minutes; backpressure limits run from 1 to 999 specs; at most 10,080 minutes per build, 10 builds per spec. Gates take effect only for open projects, and A system gate asks an idle Relay to write a step once per spec change; an unchanged spec shows Waits for a change. Only a person saves the gates or lets a held spec through. A spec can be queued while the project's Factory is off; it waits until the Factory is on. A spec can be queued only with a connected provider; while the provider it names is not connected it waits in Queued, uncounted, and the next spec may build first. The reviewer always uses Code60's default provider. Only the Factory moves a spec out of Queued, except Back to Ready, which also stops a build. A spec written again after it was queued goes back to Draft, to be approved and queued again. No agent can turn it on or change its settings or limits. Relay alone answers for its result: it may approve a fully written spec, queue an approved one (with a connected provider when you ask it for one), continue or move back to Ready a stopped one, pull now and answer a waiting build's question, with the same checks as the page, and the spec's note says when Relay acted. Custom Assistants and project chats cannot. With Retry failed work on, the Debugger's repair may also queue a stopped spec again. A spec's tokens are Usage's estimates, kept 90 days; reviews from before Code60 recorded which build they read are not counted, and turns from before Code60 kept a spec's stages count in Building.",
>>>>>>> f727dcf729f5b6da725e55d0587407467a3a833c
    confirmation: "None.",
    status: "experimental",
  },
} as const satisfies PluginManifest;
