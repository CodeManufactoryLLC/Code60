import {
  type AllFactories,
  FACTORY_COLUMNS,
  FACTORY_LIMITS,
  type Factory,
  type FactorySettings,
} from "../../../bridge/index.js";
import { formatDateTime } from "../../kit.js";
import { type PluginProject, projectLabel } from "../projects.js";

/** What the page says about a project's Factory, and what its one button does. */
export interface FactorySummary {
  state: string;
  detail: string;
  action: "Turn on" | "Turn off";
  enable: boolean;
}

const names = FACTORY_COLUMNS.map((column) => column.name);
const COLUMN_LIST = `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

const count = (value: number, word: string) => (value === 1 ? `1 ${word}` : `${value} ${word}s`);

export function factorySummary(factory: Factory): FactorySummary {
  const queued = factory.items.filter((item) => item.approvedRevision !== undefined).length;
  const writing = factory.items.length - queued;
  const building = factory.items.filter((item) => item.building).length;
  if (factory.enabled)
    return {
      state: "The Factory is on for this project.",
      detail: `${count(writing, "task")} with a spec in progress, ${count(queued, "task")} with an approved spec and ${count(building, "task")} building. The board keeps the columns ${COLUMN_LIST}; only the Factory moves a task into them.`,
      action: "Turn off",
      enable: false,
    };
  return {
    state: "The Factory is off for this project.",
    // Saved settings also raise the revision, so it does not say whether the columns exist.
    detail: `Turning it on adds the columns ${COLUMN_LIST} to this project's board, or locks them again if they are there. While it is off they are ordinary columns.`,
    action: "Turn on",
    enable: true,
  };
}

/** The steps a task takes, for the page's short guide. */
export const FACTORY_STEPS: readonly string[] = [
  "Add a task to the board on the Projects page.",
  "Choose Write spec in the task's More actions. The task moves to Spec, and its spec opens in Specs.",
  "Write the spec with the spec assistant and approve each step.",
  "When you approve the last step, the task moves to Queued. A later change to the spec moves it back to Spec.",
  "On its schedule the Factory builds the first task in Queued in a worktree of its own, one task at a time. The task waits in Building.",
  "A finished build is pushed to origin with your own Git sign-in, and the Factory opens its pull request on GitHub. The task then waits in In review.",
  "A reviewer that Code60 runs reads the change against the spec. If it asks for changes, the Factory posts them on the pull request, fixes them, pushes again and has it reviewed again, up to the limit you set.",
  "An approved task waits in In review for its merge. With merging on, the Factory merges the pull request when every check passed on the approved commit and no protected path changed; otherwise it waits for you to merge.",
  "After the merge the task waits in Deploying while the Factory reads the checks of the merge commit. When they pass it moves to Done. The Factory never reverts or deploys anything itself.",
  "A build that fails, is stopped, takes too long or cannot be sent moves the task to Needs attention with the reason.",
  "To stop a build, move its task out of Building; to stop a review, a repair or a merge, move it out of In review. To build a task in Needs attention again, choose Write spec on it.",
];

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

const whole = (text: string, label: string, max: number): number | string => {
  const value = Number(text.trim());
  return /^\d+$/.test(text.trim()) && value >= 1 && value <= max
    ? value
    : `${label} must be a whole number from 1 to ${max}.`;
};

/** The settings a draft stands for, or the first thing wrong with it. */
export function draftSettings(draft: SettingsDraft): FactorySettings | string {
  const baseBranch = draft.baseBranch.trim();
  if (!baseBranch) return "Enter the branch each build starts from.";
  if (baseBranch.length > FACTORY_LIMITS.branch)
    return `The branch name can have at most ${FACTORY_LIMITS.branch} characters.`;
  const checkCommand = draft.checkCommand.trim();
  if (checkCommand.length > FACTORY_LIMITS.check)
    return `The check command can have at most ${FACTORY_LIMITS.check} characters.`;
  const everyMinutes = whole(
    draft.everyMinutes,
    "Minutes between builds",
    FACTORY_LIMITS.everyMinutes,
  );
  if (typeof everyMinutes === "string") return everyMinutes;
  const maxMinutes = whole(draft.maxMinutes, "Minutes for one build", FACTORY_LIMITS.maxMinutes);
  if (typeof maxMinutes === "string") return maxMinutes;
  const maxAttempts = whole(draft.maxAttempts, "Builds for one task", FACTORY_LIMITS.maxAttempts);
  if (typeof maxAttempts === "string") return maxAttempts;
  const maxReviews = whole(draft.maxReviews, "Reviews for one task", FACTORY_LIMITS.maxReviews);
  if (typeof maxReviews === "string") return maxReviews;
  const reviewNotes = draft.reviewNotes.trim();
  if (reviewNotes.length > FACTORY_LIMITS.reviewNotes)
    return `The notes for the reviewer can have at most ${FACTORY_LIMITS.reviewNotes} characters.`;
  const mergeMethod = draft.mergeMethod.trim().toLowerCase();
  if (mergeMethod !== "squash" && mergeMethod !== "merge" && mergeMethod !== "rebase")
    return "The merge method must be squash, merge or rebase.";
  const protectedPaths = draft.protectedPaths.trim();
  if (protectedPaths.length > FACTORY_LIMITS.protectedPaths)
    return `The protected paths can have at most ${FACTORY_LIMITS.protectedPaths} characters.`;
  return {
    mergeMethod,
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
      ? [{ taskId: item.taskId, name: item.taskName ?? "A deleted task", note: item.note }]
      : [],
  );
}

/** One row of the Factory page's table: a known project and its Factory. */
export interface FactoryRow {
  /** The project's stored ID. */
  id: string;
  project: string;
  factory: "On" | "Off";
  /** Tasks in each Factory column, as `FACTORY_COLUMNS` lists them; 0 while the Factory is off. */
  spec: number;
  queued: number;
  building: number;
  review: number;
  deploying: number;
  attention: number;
  /** When the Factory last started a build, or empty. */
  started: string;
}

type FactoryCount = "spec" | "queued" | "building" | "review" | "deploying" | "attention";
const COUNT_KEYS: readonly FactoryCount[] = [
  "spec",
  "queued",
  "building",
  "review",
  "deploying",
  "attention",
];

export const factoryTableColumns: {
  key: keyof Omit<FactoryRow, "id">;
  title: string;
  width: number;
  filter?: "date" | "text";
}[] = [
  { key: "project", title: "Project", width: 200, filter: "text" },
  { key: "factory", title: "Factory", width: 100, filter: "text" },
  ...COUNT_KEYS.map((key, index) => ({
    key,
    title: FACTORY_COLUMNS[index]?.name ?? key,
    width: 130,
  })),
  { key: "started", title: "Last build started", width: 220, filter: "date" },
];

/** A row for every known project; a project whose Factory was never saved has it off. */
export function factoryRows(
  projects: readonly PluginProject[],
  all: AllFactories | undefined,
): FactoryRow[] {
  const saved = new Map(all?.factories.map((factory) => [factory.projectId, factory]));
  return projects.map((project) => {
    const factory = saved.get(project.id);
    const counts = factory?.counts ?? [];
    return {
      id: project.id,
      project: projectLabel(project.path),
      factory: factory?.enabled ? "On" : "Off",
      ...(Object.fromEntries(COUNT_KEYS.map((key, index) => [key, counts[index] ?? 0])) as Record<
        FactoryCount,
        number
      >),
      started: factory?.lastStartedAt ?? "",
    };
  });
}

/** A Factory that is off holds no columns, so its counts read empty rather than 0. */
export function factoryCell(row: FactoryRow, key: keyof FactoryRow): string {
  if (key === "started") return row.started ? formatDateTime(row.started) : "";
  if ((COUNT_KEYS as readonly string[]).includes(key) && row.factory === "Off") return "";
  return String(row[key]);
}
