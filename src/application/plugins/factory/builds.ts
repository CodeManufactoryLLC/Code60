import type {
  FactoryCheckRun,
  FactoryReview,
  FactoryReviewInput,
  FactoryStageLabel,
  FactoryTokenTurn,
  FactoryVerification,
  ModelControls,
  ModelSettings,
  outcomeTasks,
  WorkflowProviderOption,
} from "../../../bridge/index.js";

/**
 * Where a Factory build stands. `waiting` means the workflow is stopped at a question, which the
 * person answers on the spec's Building stage or Relay answers; the Factory keeps the build and
 * gives no answer itself. `missing` means no record of the workflow was
 * found.
 */
export type FactoryBuildState =
  | "running"
  | "waiting"
  | "paused"
  | "budget"
  | "completed"
  | "failed"
  | "cancelled"
  | "missing";

/**
 * What a stop question offers: the Factory's choices for the stopped step, by stable id, the
 * findings it holds, and the choice taken when the build's Work Owner gives no usable decision.
 */
export interface FactoryStopOffer {
  readonly choices: readonly { readonly id: FactoryStopChoice; readonly label: string }[];
  readonly findings?: string;
  readonly fallback?: FactoryStopChoice;
}

/**
 * The choices the Factory offers on a stopped step. `repair` also allows more reviews, which only a
 * person may. `accept` takes a review's findings as they are, `fix` sends findings or a failed
 * check to a repair, `rerun` has GitHub run failed checks again, and `finish` ends a merged spec
 * whose failed checks are not its own.
 */
type FactoryStopChoice =
  | "repair"
  | "again"
  | "leave"
  | "ready"
  | "accept"
  | "fix"
  | "rerun"
  | "finish";

/** What a person answered to a stop question: the choice's id and their note, if any. */
export interface FactoryStopAnswer {
  readonly choice?: string;
  readonly note?: string;
}

/** Everything a build is started with. The Factory takes each value from its own saved state. */
export interface FactoryBuildStart {
  modelSettings?: ModelSettings;
  verification?: FactoryVerification;
  workflowId: string;
  taskId: string;
  specId: string;
  specRevision: number;
  name: string;
  /** The project's repository root. */
  repository: string;
  baseBranch: string;
  /**
   * The tip of `baseBranch` as GitHub had it immediately before the build started, from `base`.
   * The build starts from exactly this commit, never from a local branch (KB-SUB-002).
   */
  baseCommit: string;
  branch: string;
  tasks: ReturnType<typeof outcomeTasks>;
  autoApprove: boolean;
  /** Minutes of running time before the workflow pauses and asks for more. */
  maxMinutes: number;
  /** How many of the project's builds may run at once, this one included. */
  concurrent: number;
  /**
   * The workflows of the project's other builds that take one of those places: specs the Factory
   * builds, reviews or repairs. A spec past them, at its merge or deploy, takes none, also while
   * its workflow waits on a question.
   */
  holding: readonly string[];
  /**
   * The check command a person saved in the Factory's settings, which the workflow engine runs
   * itself before accepting each task. Taken from the settings, never from the spec or a plan.
   */
  checkCommand?: string;
  /**
   * The setup command a person saved in the Factory's settings, which the workflow engine runs
   * itself once in each worktree it makes for the build. Taken from the settings only.
   */
  prepareCommand?: string;
  /**
   * The provider the build runs with: the spec's, else the Factory's. Absent for Code60's default
   * provider, which the workflow service picks as it starts.
   */
  provider?: string;
}

/** A repair: more tasks for the run that built the task. */
export interface FactoryRepairStart {
  workflowId: string;
  tasks: FactoryBuildStart["tasks"];
  /** How many of the project's builds may run at once, this one included. */
  concurrent: number;
  /** As for a start: the workflows of the project's builds that take one of those places. */
  holding: readonly string[];
}

/**
 * The workflows a Factory builds with. The gateway provides it once the workflow
 * service exists; until then the Factory starts nothing.
 */
export interface FactoryBuilds {
  modelOptions?(
    project: string,
    provider: string,
    settings?: ModelSettings,
  ): Promise<ModelControls>;
  /**
   * Reads the tip of the base branch `base` from GitHub into the project's objects and returns
   * its commit, immediately before a build starts (KB-SUB-002). Throws with words for the person.
   */
  base(repository: string, base: string): Promise<string>;
  /**
   * What GitHub reports about the project's own `origin` repository: its default branch and the
   * merge methods it allows (absent when GitHub does not say). A read, asked only for
   * a Factory nobody saved yet (KB-SUB-002). Throws when GitHub cannot be read.
   */
  repository?(project: string): Promise<{
    defaultBranch: string;
    mergeMethods?: readonly ("squash" | "merge" | "rebase")[];
  }>;
  /** Code60's providers, each marked ready once it is connected, to check one a build names. */
  providers(): readonly WorkflowProviderOption[];
  /** Code60's default provider, which a build runs with when it names none; null for none. */
  defaultProvider?(): string | null;
  /**
   * `busy` when another kind of workflow is using the project's repository, or `capacity` when `concurrent`
   * builds of it already run. Throws when it cannot start.
   */
  start(input: FactoryBuildStart): Promise<"started" | "busy" | "capacity">;
  amend?(request: {
    workflowId: string;
    specId: string;
    repository: string;
    proposal: string;
    base: number;
    revision: number;
    choice: "pending" | "approved" | "declined";
    tasks?: ReturnType<typeof outcomeTasks>;
    concurrent: number;
    holding: readonly string[];
  }): Promise<void>;
  state(workflowId: string): Promise<FactoryBuildState>;
  /** A direct build never delegates its human requests to the supervisor. */
  discussion?(
    workflowId: string,
  ): "active" | "person" | "owner" | "owner_question" | "unavailable" | undefined;
  /**
   * Whether Code60 still follows the workflow's run, and since when nothing about it changed
   * (ISO time). Lets the Factory stop a build that says it is running and is not. Undefined
   * for no record. Never throws.
   */
  health?(workflowId: string): Promise<{ quietSince: string; outOfSync: boolean } | undefined>;
  /**
   * Gives the completed build `workflowId` more tasks, worked on in the same run and checkout: the
   * repair of what a review found. `busy` when worktree isolation is uncertain, `capacity` at the build limit.
   * Throws when it cannot start.
   */
  repair(input: FactoryRepairStart): Promise<"started" | "busy" | "capacity">;
  /** Records a step taken with the build's work on its workflow, for its page. Never throws. */
  report(workflowId: string, stage: string, note: string): Promise<void>;
  /**
   * A step taken with the completed build's work stopped. The workflow decides: `continue` to take
   * the step again now, `asked` when it waits with a question for a person, `unavailable` when
   * the workflow cannot decide (it is gone or did not complete). With an `offer` the question
   * gives the person its choices and findings; `answer` reads what they chose. Never throws.
   */
  stopped(
    workflowId: string,
    stage: string,
    reason: string,
    offer?: FactoryStopOffer,
  ): Promise<"continue" | "asked" | "unavailable">;
  /**
   * The choice and note of the answer to the workflow's last question about a stopped step, once
   * a person answered it; undefined while it waits or when none was recorded, `unreadable` when
   * the workflow could not be read just now. Never throws.
   */
  answer?(workflowId: string): Promise<FactoryStopAnswer | "unreadable" | undefined>;
  cancel(workflowId: string): Promise<void>;
  /**
   * Commits what the ended workflow left in its worktree, pushes the tip of `branch` to `target`
   * on `origin`, and returns the commit. Throws with words for the person.
   */
  push(input: FactoryPush): Promise<string>;
  /** Asks GitHub once for the build's pull request. Never throws. */
  openPullRequest(repository: string, pull: FactoryPull): Promise<FactoryPullOutcome>;
  /**
   * Everything `workflowId` holds against the commit the build `from` started at, or against
   * `base`, the commit of the base branch that was merged into it since (KB-SUB-002).
   */
  diff(
    workflowId: string,
    from: string,
    base?: string,
    exclude?: readonly string[],
  ): Promise<{ text: string; head: string }>;
  /** Whether Git's ignore rules in `repository` keep `path` out of a build's commit. */
  ignored(repository: string, path: string): Promise<boolean>;
  /**
   * Brings the completed build's branch up to the base branch (KB-SUB-002): reads the tip of
   * `base` from GitHub and merges it into the branch, on this computer only. Nothing is pushed.
   * Throws with words for the person.
   */
  update(input: FactoryBaseUpdate): Promise<FactoryBaseUpdated>;
  /**
   * Brings the completed build's branch to the head its pull request has on GitHub, after someone
   * pushed to it. Returns that commit and the commit of `base` it holds. Throws with words for the
   * person.
   */
  takeHead(input: FactoryHeadTake): Promise<{ commit: string; base: string }>;
  /**
   * Asks GitHub Actions to run the failed jobs of the commit `head` of pull request `number`
   * again. Never throws.
   */
  rerun(
    repository: string,
    rerun: { number: number; head: string },
  ): Promise<{ outcome: "done" } | { outcome: "failed"; reason: string }>;
  /**
   * One review by the reviewer Code60 runs, which reads `input.diff` and the files of
   * `commit`, the commit the workflow `workflowId` is at, in a folder of its own; it may only read.
   * Throws with words for the person. `onText` sees the reviewer's reply as it streams, for a
   * person to watch; display only. `workflowId` is also recorded with the review's usage, so its
   * tokens count for the spec; it never reaches the reviewer.
   */
  review(
    input: FactoryReviewInput,
    onText: ((chunk: string) => void) | undefined,
    workflowId: string,
    commit: string,
  ): Promise<FactoryReview>;
  /**
   * Estimated tokens of every recorded agent turn on each spec the Factory built, by spec id: its
   * builds, repairs and reviews. Display only.
   */
  tokens(): Promise<ReadonlyMap<string, number>>;
  /** Live agent turns per spec, including workflows started by hand. */
  workingAgents?(
    manualSpec: (workflowId: string) => string | undefined,
  ): ReadonlyMap<string, number>;
  /** Every recorded agent turn on the spec `specId`, oldest first. Display only. */
  tokenTurns(specId: string): Promise<FactoryTokenTurn[]>;
  /** Posts one comment on the pull request the Factory opened, once. Never throws. */
  comment(repository: string, pull: number, body: string): Promise<"done" | "failed" | "unknown">;
  /** Every path `commit` changes against the commit the build `from` started at, or `base`. */
  paths(workflowId: string, from: string, commit: string, base?: string): Promise<string[]>;
  /** The pull request as GitHub has it now. Throws when GitHub cannot be read. */
  pull(repository: string, number: number): Promise<FactoryPullRead>;
  /**
   * Asks GitHub once to merge the pull request at exactly `head`, or to queue it.
   * `refused`: it was not ready, so nothing was sent. Never throws.
   */
  merge(repository: string, merge: FactoryMerge): Promise<FactoryMergeOutcome>;
  /**
   * Puts the stage label `label` on issue or pull request `number` and removes the other labels of
   * the fixed set, or removes them all when `label` is null (KB-SUB-002). Throws with words for
   * the person; `uncertain` on the error marks a change that may have reached GitHub.
   */
  label(repository: string, number: number, label: FactoryStageLabel | null): Promise<void>;
  /**
   * The checks of one commit, with the first runs GitHub lists (at most `FACTORY_LIMITS.checkRuns`).
   * Throws when GitHub cannot be read.
   */
  checks(repository: string, commit: string): Promise<FactoryCommitChecks>;
  /**
   * Removes the worktrees and local branches the task's builds left on this computer, once its
   * work is merged. Nothing on GitHub changes. Never throws.
   */
  tidy(taskId: string): Promise<void>;
}

/** All checks of a commit together: `none` when nothing reported on it. */
type FactoryChecks = "success" | "failure" | "pending" | "none";

/** The checks of one commit together, and the first runs GitHub lists, each by name. */
export interface FactoryCommitChecks {
  state: FactoryChecks;
  runs: FactoryCheckRun[];
}

/** Every value comes from the Factory's saved state and settings. */
export interface FactoryBaseUpdate {
  repository: string;
  workflowId: string;
  /** The base branch a person saved for the Factory. */
  base: string;
  /** Written again after the merge, so a conflict in it never reaches a repair. */
  specFile?: FactorySpecFile;
}

export interface FactoryHeadTake {
  repository: string;
  workflowId: string;
  /** The base branch a person saved for the Factory. */
  base: string;
  /** The task's branch on `origin`. */
  branch: string;
}

export interface FactoryBaseUpdated {
  /** The commit of the base branch that the task's branch now holds. */
  base: string;
  /** Files that were committed with conflicts for a repair to resolve; none for a clean merge. */
  conflicts: string[];
}

export interface FactoryPullRead {
  state: "open" | "closed" | "merged";
  head: string;
  /** The branch the pull request merges into. */
  base: string;
  /** Whether the head still merges into that branch, as GitHub has worked it out. */
  mergeable: "yes" | "conflict" | "behind" | "unknown";
  inQueue: boolean;
  mergeCommit: string | null;
  /** Every check of the head together. */
  checks: FactoryChecks;
  /**
   * The checks the base branch requires, which alone block a merge (KB-SUB-002). Absent when
   * GitHub did not say which checks are required: then every check counts.
   */
  required?: FactoryRequiredChecks;
}

interface FactoryRequiredChecks {
  /** The required checks together; `none` when no check that reported is required. */
  state: FactoryChecks;
  /** Some check, required or not, ended without failing. */
  passed: boolean;
  /** Checks that failed and are not required, by name. */
  optionalFailed: string[];
}

export interface FactoryMerge {
  number: number;
  head: string;
  method: "merge" | "squash" | "rebase";
  requireChecks: boolean;
}

export type FactoryMergeOutcome =
  | { outcome: "merged" | "queued" }
  | { outcome: "refused" | "failed" | "unknown"; reason: string };

export interface FactoryPush {
  repository: string;
  workflowId: string;
  /** The local branch of that workflow. */
  branch: string;
  /** The task's branch on `origin`. */
  target: string;
  message: string;
  /** Written into the worktree just before the commit, when the project keeps specs there. */
  specFile?: FactorySpecFile;
}

/**
 * A spec as a file in its pull request, from the revision the build was made from (KB-SUB-002).
 * `path` is relative to the repository's root.
 */
export interface FactorySpecFile {
  path: string;
  text: string;
}

/** The pull request of a build. Every value comes from the Factory's saved state. */
export interface FactoryPull {
  head: string;
  base: string;
  title: string;
  body: string;
}

/** `unknown`: GitHub did not answer, so the pull request may or may not exist. */
export type FactoryPullOutcome =
  | { outcome: "done"; repository: string; number: number }
  | { outcome: "failed" | "unknown"; reason: string };
