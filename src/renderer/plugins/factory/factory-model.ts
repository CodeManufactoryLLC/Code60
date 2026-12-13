import {
  type AllFactories,
  FACTORY_CHECK_MS,
  FACTORY_LIMITS,
  FACTORY_STATUSES,
  type Factory,
  type FactorySettings,
  type ProjectTask,
} from "../../../bridge/index.js";
import { type PluginProject, projectLabel } from "../projects.js";

/** The settings as the form holds them: numbers stay text until they are saved. */
export interface SettingsDraft {
  baseBranch: string;
  checkCommand: string;
  everyMinutes: string;
  maxMinutes: string;
  maxAttempts: string;
  maxReviews: string;
  reviewNotes: string;
  mergeMethod: string;
  protectedPaths: string;
  autoApprove: boolean;
  autoMerge: boolean;
  requireChecks: boolean;
}

export const settingsDraft = (settings: FactorySettings): SettingsDraft => ({
  baseBranch: settings.baseBranch,
  checkCommand: settings.checkCommand,
  everyMinutes: String(settings.everyMinutes),
  maxMinutes: String(settings.maxMinutes),
  maxAttempts: String(settings.maxAttempts),
  maxReviews: String(settings.maxReviews),
  reviewNotes: settings.reviewNotes,
  mergeMethod: settings.mergeMethod,
  protectedPaths: settings.protectedPaths,
  autoApprove: settings.autoApprove,
  autoMerge: settings.autoMerge,
  requireChecks: settings.requireChecks,
});

/** The merge methods GitHub offers, in the order the form lists them. */
export const MERGE_METHODS = ["squash", "merge", "rebase"] as const;

/** The first field of a draft that the form cannot save, and what to fix in it. */
export interface SettingsProblem {
  field: keyof SettingsDraft;
  message: string;
}

const whole = (
  draft: SettingsDraft,
  field: "everyMinutes" | "maxMinutes" | "maxAttempts" | "maxReviews",
  max: number,
): number | SettingsProblem => {
  const text = draft[field].trim();
  const value = Number(text);
  return /^\d+$/.test(text) && value >= 1 && value <= max
    ? value
    : { field, message: `Enter a whole number from 1 to ${max}.` };
};

const longest = (field: keyof SettingsDraft, max: number): SettingsProblem => ({
  field,
  message: `Use at most ${max} characters.`,
});

/** The settings a draft stands for, or the first field that is wrong. */
export function draftSettings(draft: SettingsDraft): FactorySettings | SettingsProblem {
  const baseBranch = draft.baseBranch.trim();
  if (!baseBranch) return { field: "baseBranch", message: "Enter a branch name." };
  if (baseBranch.length > FACTORY_LIMITS.branch)
    return longest("baseBranch", FACTORY_LIMITS.branch);
  const checkCommand = draft.checkCommand.trim();
  if (checkCommand.length > FACTORY_LIMITS.check)
    return longest("checkCommand", FACTORY_LIMITS.check);
  const everyMinutes = whole(draft, "everyMinutes", FACTORY_LIMITS.everyMinutes);
  if (typeof everyMinutes !== "number") return everyMinutes;
  const maxMinutes = whole(draft, "maxMinutes", FACTORY_LIMITS.maxMinutes);
  if (typeof maxMinutes !== "number") return maxMinutes;
  const maxAttempts = whole(draft, "maxAttempts", FACTORY_LIMITS.maxAttempts);
  if (typeof maxAttempts !== "number") return maxAttempts;
  const maxReviews = whole(draft, "maxReviews", FACTORY_LIMITS.maxReviews);
  if (typeof maxReviews !== "number") return maxReviews;
  const reviewNotes = draft.reviewNotes.trim();
  if (reviewNotes.length > FACTORY_LIMITS.reviewNotes)
    return longest("reviewNotes", FACTORY_LIMITS.reviewNotes);
  const mergeMethod = draft.mergeMethod.trim().toLowerCase();
  if (!(MERGE_METHODS as readonly string[]).includes(mergeMethod))
    return { field: "mergeMethod", message: "Choose squash, merge or rebase." };
  const protectedPaths = draft.protectedPaths.trim();
  if (protectedPaths.length > FACTORY_LIMITS.protectedPaths)
    return longest("protectedPaths", FACTORY_LIMITS.protectedPaths);
  return {
    mergeMethod: mergeMethod as FactorySettings["mergeMethod"],
    protectedPaths,
    autoMerge: draft.autoMerge,
    requireChecks: draft.requireChecks,
    baseBranch,
    checkCommand,
    everyMinutes,
    maxMinutes,
    maxAttempts,
    maxReviews,
    reviewNotes,
    autoApprove: draft.autoApprove,
  };
}

/** What the Factory last said about each task, newest state first as the Factory keeps them. */
export function factoryNotes(factory: Factory): { taskId: string; name: string; note: string }[] {
  return factory.items.flatMap((item) =>
    item.note
      ? [
          {
            taskId: item.taskId,
            name: item.taskName ?? "A task that no longer exists",
            note: item.note,
          },
        ]
      : [],
  );
}

/** A spec in one of the Factory's stages, as the Factory detail page lists it. */
interface FactoryStageSpec {
  taskId: string;
  specId: string;
  name: string;
  /** Why the task is where it is, in the Factory's words. */
  note?: string | undefined;
  /** The pull request the Factory opened for it. */
  pull?: number | undefined;
  /** The workflow Open Workflow shows; absent while there is none to show. */
  workflowId?: string | undefined;
}

/** One stage of a Factory and the specs in it, in the order the page lists them. */
export interface FactoryStage {
  id: "drafting" | (typeof FACTORY_STATUSES)[number]["id"] | "done";
  name: string;
  specs: FactoryStageSpec[];
}

/**
 * The stages whose specs can show a Factory workflow: from Building on. Drafting Spec and Queued
 * never do, even when an earlier build left a workflow on the task.
 */
export const WORKFLOW_STAGES: ReadonlySet<FactoryStage["id"]> = new Set<FactoryStage["id"]>([
  "factory-building",
  "factory-review",
  "factory-deploying",
  "done",
  "factory-attention",
]);

/** Why Open Workflow is disabled on a spec with no workflow to show. */
export const OPEN_WORKFLOW_UNAVAILABLE = "Available once the Factory starts building this spec.";

/** What a spec in progress waits for, when the Factory has no note of its own on it. */
const DRAFTING_NOTES: Partial<Record<ProjectTask["status"], string>> = {
  spec: "Its steps are still being written or approved.",
  ready: "Every step is approved. Add it to the Factory queue from its spec.",
};

/**
 * The Factory's stages in pipeline order: Drafting Spec (specs still being written, and approved
 * specs not yet queued), Queued to Needs attention, then Done. Each holds the specs of its tasks
 * in queue order. Done holds only tasks the Factory itself handled, not ones a person ran by hand
 * or marked done.
 */
export function factoryStages(tasks: readonly ProjectTask[], factory: Factory): FactoryStage[] {
  const items = new Map(factory.items.map((item) => [item.taskId, item]));
  const stages: { id: FactoryStage["id"]; name: string; holds(task: ProjectTask): boolean }[] = [
    {
      id: "drafting",
      name: "Drafting Spec",
      holds: (task) => task.status === "spec" || task.status === "ready",
    },
    ...FACTORY_STATUSES.map(({ id, name }) => ({
      id,
      name,
      holds: (task: ProjectTask) => task.status === id,
    })),
    { id: "done", name: "Done", holds: (task) => task.status === "done" && items.has(task.id) },
  ];
  // Within Drafting Spec, approved specs come first: they are the next ones to queue.
  const rank = (task: ProjectTask) => (task.status === "ready" ? 0 : 1);
  return stages.map(({ id, name, holds }) => ({
    id,
    name,
    specs: tasks
      .filter(holds)
      .sort(
        (a, b) =>
          rank(a) - rank(b) || a.position - b.position || a.createdAt.localeCompare(b.createdAt),
      )
      .map((task) => {
        const item = items.get(task.id);
        return {
          taskId: task.id,
          specId: task.specId,
          name: task.name,
          note: item?.note ?? (id === "drafting" ? DRAFTING_NOTES[task.status] : undefined),
          pull: item?.pull,
          // The item's workflowId is always the latest run, a repair included; the first build's
          // buildWorkflowId is never shown.
          workflowId: WORKFLOW_STAGES.has(id) ? item?.workflowId : undefined,
        };
      }),
  }));
}

/**
 * When the Factory next pulls the first queued task, as the backend decides it: only while it is
 * on and its project is open, never while a build or its review runs, and at its first check once
 * the person's minutes between builds have passed since the last build started. `from` is the
 * earliest time it may pull (0 when it never built), and `checkedAt` its last check, if any since
 * Code60 started.
 */
export type FactoryNextPull =
  | { kind: "off" }
  | { kind: "closed" }
  | { kind: "busy" }
  | { kind: "waiting"; from: number; checkedAt?: number | undefined };

export function factoryNextPull(factory: Factory, open: boolean): FactoryNextPull {
  if (!factory.enabled) return { kind: "off" };
  if (!open) return { kind: "closed" };
  if (
    factory.items.some(
      (item) => item.building || item.stage === "review" || item.stage === "repair",
    )
  )
    return { kind: "busy" };
  const last = factory.lastStartedAt ? Date.parse(factory.lastStartedAt) : Number.NaN;
  const checked = factory.checkedAt ? Date.parse(factory.checkedAt) : Number.NaN;
  return {
    kind: "waiting",
    from: Number.isNaN(last) ? 0 : last + factory.settings.everyMinutes * 60_000,
    ...(Number.isNaN(checked) ? {} : { checkedAt: checked }),
  };
}

/**
 * The time of the Factory's next pull at `now`: its first check from `from` on. Before its first
 * check since Code60 started, only the end of the wait between builds is known.
 */
function nextPullAt(
  next: Extract<FactoryNextPull, { kind: "waiting" }>,
  now: number,
): number | undefined {
  const earliest = Math.max(next.from, now);
  if (next.checkedAt === undefined) return next.from > now ? next.from : undefined;
  const checks = Math.max(0, Math.ceil((earliest - next.checkedAt) / FACTORY_CHECK_MS));
  return next.checkedAt + checks * FACTORY_CHECK_MS;
}

/** A countdown as h:mm:ss, or m:ss under an hour; never below 0:00. */
export function countdown(milliseconds: number): string {
  const total = Math.max(0, Math.ceil(milliseconds / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** The line the detail page shows for the next pull at `now`; none until its time is known. */
export function nextPullText(next: FactoryNextPull, now: number): string | undefined {
  if (next.kind === "off") return "The Factory is off, so it pulls nothing from its queue.";
  if (next.kind === "closed") return "Open this project for the Factory to pull from its queue.";
  if (next.kind === "busy")
    return "The next pull waits until the current build and its review finish.";
  const at = nextPullAt(next, now);
  return at === undefined ? undefined : `Next pull in ${countdown(at - now)}.`;
}

/** One project's Factory, as its card on the page shows it. */
export interface FactoryCard {
  /** The project's stored ID. */
  id: string;
  name: string;
  path: string;
  enabled: boolean;
  /** Tasks in Needs attention; 0 while the Factory is off. */
  attention: number;
}

const ATTENTION = FACTORY_STATUSES.findIndex((entry) => entry.id === "factory-attention");

/** A card for every known project with a saved Factory, by project name. */
export function factoryCards(
  projects: readonly PluginProject[],
  all: AllFactories | undefined,
): FactoryCard[] {
  const saved = new Map(all?.factories.map((factory) => [factory.projectId, factory]));
  return projects
    .flatMap((project) => {
      const factory = saved.get(project.id);
      if (!factory) return [];
      return [
        {
          id: project.id,
          name: projectLabel(project.path),
          path: project.path,
          enabled: factory.enabled,
          attention: factory.enabled ? (factory.counts?.[ATTENTION] ?? 0) : 0,
        },
      ];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Known projects with no saved Factory: the projects New Factory can set one up for. */
export function factoryCandidates(
  projects: readonly PluginProject[],
  all: AllFactories | undefined,
): PluginProject[] {
  const saved = new Set(all?.factories.map((factory) => factory.projectId));
  return projects
    .filter((project) => !saved.has(project.id))
    .sort((a, b) => projectLabel(a.path).localeCompare(projectLabel(b.path)));
}

/** The settings groups, in the order the Factory detail page and the New Factory wizard show them. */
export const SETTINGS_GROUPS = ["build", "review", "merge"] as const;
export type SettingsGroup = (typeof SETTINGS_GROUPS)[number];

const GROUP_FIELDS: Record<SettingsGroup, readonly (keyof SettingsDraft)[]> = {
  build: ["baseBranch", "checkCommand", "everyMinutes", "maxMinutes", "maxAttempts", "autoApprove"],
  review: ["maxReviews", "reviewNotes"],
  merge: ["autoMerge", "mergeMethod", "protectedPaths", "requireChecks"],
};

/** The group that holds a field, so a wizard can return to the step with the problem. */
export function settingsGroup(field: keyof SettingsDraft): SettingsGroup {
  return SETTINGS_GROUPS.find((group) => GROUP_FIELDS[group].includes(field)) ?? "build";
}
