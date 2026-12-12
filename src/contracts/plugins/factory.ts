import { z } from "zod";
import type { PluginManifest } from "./plugin.js";
import {
  PROJECT_TASK_COLUMNS,
  PROJECT_TASK_LIMIT,
  type ProjectTaskColumn,
  type ProjectTaskStatus,
} from "./tasks.js";

z.config({ jitless: true });

/**
 * The Factory (KB-ARCH-019): one per project, off until a person turns it on. These columns of
 * every board are its own: while it is on, it is the only thing that moves a task into one.
 */
export type FactoryColumnId = Extract<ProjectTaskStatus, `factory-${string}`>;
export const isFactoryColumn = (id: string): id is FactoryColumnId =>
  id.startsWith("factory-") && PROJECT_TASK_COLUMNS.some((column) => column.id === id);
export const FACTORY_COLUMNS = PROJECT_TASK_COLUMNS.filter(
  (column): column is Extract<ProjectTaskColumn, { id: FactoryColumnId }> =>
    isFactoryColumn(column.id),
);
export const FACTORY_COLUMN_IDS: readonly FactoryColumnId[] = FACTORY_COLUMNS.map(
  (column) => column.id,
);

/** Columns where a task waits on its spec; a spec change moves a task only between these. */
export const FACTORY_SPEC_COLUMNS: readonly FactoryColumnId[] = ["factory-spec", "factory-queued"];

/** Factory columns where Write spec works: it also queues a task in Needs attention again. */
export const FACTORY_RESTART_COLUMNS: readonly FactoryColumnId[] = [
  ...FACTORY_SPEC_COLUMNS,
  "factory-attention",
];

const counter = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const FACTORY_LIMITS = {
  /** Changes sent outside Code60 that are kept for one task. */
  sent: 20,
  maxReviews: 10,
  reviewNotes: 2_000,
  protectedPaths: 2_000,
  /** Minutes without any check on a merge commit before a Factory that needs none calls it built. */
  quietMinutes: 5,
  reviewSummary: 1_000,
  findings: 20,
  finding: 1_000,
  /** The findings of one review as saved text and as a pull request comment. */
  findingsText: 12_000,
  branch: 200,
  check: 2_000,
  note: 500,
  everyMinutes: 1_440,
  maxMinutes: 10_080,
  maxAttempts: 10,
} as const;

/** Branches the Factory builds on: `code60/factory-<task id>`. Nothing else may use the prefix. */
export const FACTORY_BRANCH_PREFIX = "code60/factory-";

/** What a person lets the Factory do. Only the Factory page saves these (SEC-2.3.1). */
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
});
export type FactorySettings = z.infer<typeof factorySettingsSchema>;
export const FACTORY_DEFAULT_SETTINGS: FactorySettings = {
  baseBranch: "main",
  checkCommand: "",
  everyMinutes: 15,
  maxMinutes: 120,
  maxAttempts: 3,
  autoApprove: false,
  maxReviews: 3,
  reviewNotes: "",
  autoMerge: false,
  mergeMethod: "squash",
  requireChecks: true,
  protectedPaths: "",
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

/** A task and the spec written for it, with the build the Factory last started for it. */
/** One change the Factory sent outside Code60 for a task, and what came of it (SEC-2.3.8). */
const factorySentSchema = z.strictObject({
  kind: z.enum(["push", "pull-request", "comment", "merge"]),
  /** The commit sent; absent when a push failed before the commit was known. */
  commit: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .optional(),
  /** `unknown`: no answer came back, so it may or may not have happened. */
  outcome: z.enum(["done", "failed", "unknown"]),
  at: z.string().max(40),
  /** The pull request that was opened. */
  number: counter.min(1).optional(),
});

export const factoryItemSchema = z.strictObject({
  taskId: z.string().uuid(),
  specId: z.string().uuid(),
  /** The spec revision a person fully approved; absent while the spec waits for approval. */
  approvedRevision: counter.min(1).optional(),
  /** The workflow building the task, or the one that last built it. */
  workflowId: z.string().uuid().optional(),
  /** The spec revision that workflow was built from. */
  builtRevision: counter.min(1).optional(),
  /** How many builds the Factory started for the task. */
  attempts: counter.optional(),
  startedAt: z.string().max(40).optional(),
  /** True while that workflow runs for the Factory. */
  building: z.boolean().optional(),
  /** The commit of the build that was pushed to `origin`. */
  commit: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .optional(),
  /** True from just before the pull request is asked for until GitHub's answer is saved. */
  opening: z.boolean().optional(),
  /** The pull request the Factory opened, and the repository as owner/name. */
  pull: counter.min(1).optional(),
  repository: z.string().max(150).optional(),
  /** What the Factory does next for a task in In review; absent when it does nothing more. */
  stage: z.enum(["review", "repair", "merge", "deploy"]).optional(),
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
  /** True from just before the findings are posted as a comment until the answer is saved. */
  commenting: z.boolean().optional(),
  /** True while a repair workflow runs. */
  repairing: z.boolean().optional(),
  /** What the Factory sent outside Code60 for the task, oldest first. */
  sent: z.array(factorySentSchema).max(FACTORY_LIMITS.sent).optional(),
  /** Why the task is where it is, in words for the person. */
  note: z.string().max(FACTORY_LIMITS.note).optional(),
  /** The task's name when the Factory was read; not saved with the item. */
  taskName: z.string().max(500).optional(),
});
export type FactoryItem = z.infer<typeof factoryItemSchema>;

/** One project's Factory. `revision` is 0 until the Factory is first saved. */
export const factorySchema = z.strictObject({
  enabled: z.boolean(),
  revision: counter,
  settings: factorySettingsSchema,
  /** When the Factory last started a build. */
  lastStartedAt: z.string().max(40).optional(),
  items: z.array(factoryItemSchema).max(PROJECT_TASK_LIMIT),
});
export type Factory = z.infer<typeof factorySchema>;

/** Saved Factories the Factory page lists at most, one per known project. */
export const ALL_FACTORIES_LIMIT = 10_000;

/** One project's Factory in the list of every project's Factory. */
const factoryOverviewSchema = z.strictObject({
  projectId: z.string().uuid(),
  enabled: z.boolean(),
  lastStartedAt: z.string().max(40).optional(),
  /** Tasks in each Factory column, in `FACTORY_COLUMNS` order; only while the Factory is on. */
  counts: z.array(counter).length(FACTORY_COLUMNS.length).optional(),
});

/** Every known project whose Factory was saved. A project that is not listed has its Factory off. */
export const allFactoriesSchema = z.strictObject({
  factories: z.array(factoryOverviewSchema).max(ALL_FACTORIES_LIMIT),
});
export type AllFactories = z.infer<typeof allFactoriesSchema>;

export const FACTORY_PLUGIN = {
  id: "factory",
  label: "Factory",
  // Off until the whole loop works (KB-ARCH-019); each project's Factory is off as well.
  defaultEnabled: false,
  page: {
    id: "factory",
    initialOrder: 40,
    label: "Factory",
    group: "apps",
    parent: "apps",
    order: 8,
    database: true,
    icon: "app-factory",
  },
  capability: {
    id: "factory",
    label: "Factory",
    purpose:
      "Build a project's approved specs unattended. Six of every board's fixed columns are its own (Spec to Needs attention). Write spec on a task creates its spec; approving the last step queues the task. On its schedule it builds the first queued task, one at a time, pushes it, opens a pull request and has a reviewer read it and repairs its findings. With merging on, it merges an approved pull request once its checks pass and follows the merge commit's checks to Done. Failures go to Needs attention.",
    access:
      "Settings → Plugins → Factory to show the page; Sidebar → Apps → Factory; a card for each project's Factory shows whether it is on and how many tasks need attention; New Factory sets one up in four steps (Project, Build, Review, Merge) and turns it on; a card's gear opens its settings and Factory switch in a dialog; Help sits below the cards; Sidebar → Projects → a task's More actions → Write spec",
    prerequisite: "database",
    agentAccess: "human-only",
    limitations:
      "One Factory per project, off by default. It works only while Code60 runs with the project open and the checkout is free. It pushes only its own branch, with your Git sign-in. Merging is off by default, never bypasses branch protection, and leaves changes to .github, CODEOWNERS, SECURITY.md, CONSTITUTION.md or saved paths to a person. Nobody answers a build: permissions are denied unless a setting allows all, and a question stops it. At most 1,440 minutes between builds, 10,080 per build, 10 builds per spec. While on, a person cannot move or create a task in its columns; moving a task out stops its work. A changed spec needs approval again. No agent can turn it on, change its settings, queue a task or approve a spec step.",
    confirmation: "None.",
    status: "experimental",
  },
} as const satisfies PluginManifest;
