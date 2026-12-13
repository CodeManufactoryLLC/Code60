import {
  type AllFactories,
  FACTORY_COLUMNS,
  FACTORY_LIMITS,
  type Factory,
  type FactorySettings,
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

const ATTENTION = FACTORY_COLUMNS.findIndex((column) => column.id === "factory-attention");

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

/** The settings groups, in the order the settings dialog and the New Factory wizard show them. */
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
