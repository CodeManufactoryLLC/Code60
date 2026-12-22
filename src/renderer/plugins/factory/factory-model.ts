import {
  FACTORY_CHECK_MS,
  FACTORY_DEFAULT_SETTINGS,
  FACTORY_LIMITS,
  type Factory,
  type FactoryItem,
  type FactoryRepositorySettings,
  type FactorySettings,
  type FactoryVerification,
  lineDueAt,
  lineFull,
  type ModelSettings,
} from "../../../bridge/index.js";
import type { LineGates } from "./factory-line-gates.js";

/** The settings as the form holds them: numbers stay text until they are saved. */
export interface SettingsDraft extends Omit<FactoryVerification, "maxRounds"> {
  maxRounds: string;
  baseBranch: string;
  checkCommand: string;
  prepareCommand: string;
  everyMinutes: string;
  maxMinutes: string;
  maxAttempts: string;
  buildsAtOnce: string;
  maxReviews: string;
  reviewNotes: string;
  mergeMethod: string;
  protectedPaths: string;
  autoApprove: boolean;
  autoMerge: boolean;
  requireChecks: boolean;
  holdProtectedPaths: boolean;
  /** Commit each spec as a file in its pull request (`specStorage: "repository"`). */
  specInRepository: boolean;
  /** The provider of Build with; empty for Code60's default. */
  provider: string;
  modelSettings: ModelSettings;
}

export const settingsDraft = (settings: FactorySettings): SettingsDraft => ({
  baseBranch: settings.baseBranch,
  checkCommand: settings.checkCommand,
  prepareCommand: settings.prepareCommand,
  everyMinutes: String(settings.everyMinutes),
  maxMinutes: String(settings.maxMinutes),
  maxAttempts: String(settings.maxAttempts ?? ""),
  buildsAtOnce: String(settings.buildsAtOnce),
  ...settings.verification,
  maxRounds: String(settings.verification.maxRounds),
  maxReviews: String(settings.maxReviews ?? ""),
  reviewNotes: settings.reviewNotes,
  mergeMethod: settings.mergeMethod,
  protectedPaths: settings.protectedPaths,
  autoApprove: settings.autoApprove,
  autoMerge: settings.autoMerge,
  requireChecks: settings.requireChecks,
  holdProtectedPaths: settings.holdProtectedPaths,
  specInRepository: settings.specStorage === "repository",
  provider: settings.provider ?? "",
  modelSettings: settings.modelSettings ?? [],
});

/** One choice of Build with, or of the provider a spec is queued with. */
export interface ProviderChoice {
  value: string;
  label: string;
}

/**
 * The choices of Build with: Code60's default first, then each provider, one that is not connected
 * marked so. A saved provider Code60 no longer lists stays, so the form never drops it unseen.
 */
export function buildWithChoices(
  providers: NonNullable<Factory["providers"]>,
  saved: string,
  defaultLabel = "Code60's default provider",
): ProviderChoice[] {
  const listed = providers.map(({ id, name, ready }) => ({
    value: id,
    label: ready ? name : `${name} (not connected)`,
  }));
  const kept =
    saved && !providers.some((entry) => entry.id === saved)
      ? [{ value: saved, label: `${saved} (not available)` }]
      : [];
  return [{ value: "", label: defaultLabel }, ...listed, ...kept];
}

/** The merge methods GitHub offers, in the order the form lists them. */
export const MERGE_METHODS = ["squash", "merge", "rebase"] as const;

/** The first field of a draft that the form cannot save, and what to fix in it. */
export interface SettingsProblem {
  field: keyof SettingsDraft;
  message: string;
}

export const wholeNumberMessage = (max?: number) =>
  max === undefined
    ? "Enter a whole number of 1 or more."
    : `Enter a whole number from 1 to ${max}.`;

const whole = (
  draft: SettingsDraft,
  field:
    | "everyMinutes"
    | "maxMinutes"
    | "maxAttempts"
    | "buildsAtOnce"
    | "maxReviews"
    | "maxRounds",
  max?: number,
): number | SettingsProblem => {
  const text = draft[field].trim();
  const value = Number(text);
  return /^\d+$/.test(text) &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    (max === undefined || value <= max)
    ? value
    : { field, message: wholeNumberMessage(max) };
};

const longest = (field: keyof SettingsDraft, max: number): SettingsProblem => ({
  field,
  message: `Use at most ${max} characters.`,
});

/**
 * A new Factory's draft with the base branch and merge method GitHub reports for the project's
 * repository. A field the person already changed from its built-in value is left alone.
 */
export function suggestedDraft(
  draft: SettingsDraft,
  suggested: FactoryRepositorySettings,
): SettingsDraft {
  const { baseBranch, mergeMethod } = FACTORY_DEFAULT_SETTINGS;
  return {
    ...draft,
    ...(draft.baseBranch === baseBranch ? { baseBranch: suggested.baseBranch } : {}),
    ...(draft.mergeMethod === mergeMethod ? { mergeMethod: suggested.mergeMethod } : {}),
  };
}

/** The settings a draft stands for, or the first field that is wrong. */
export function draftSettings(draft: SettingsDraft): FactorySettings | SettingsProblem {
  const baseBranch = draft.baseBranch.trim();
  if (!baseBranch) return { field: "baseBranch", message: "Enter a branch name." };
  if (baseBranch.length > FACTORY_LIMITS.branch)
    return longest("baseBranch", FACTORY_LIMITS.branch);
  const checkCommand = draft.checkCommand.trim();
  if (checkCommand.length > FACTORY_LIMITS.check)
    return longest("checkCommand", FACTORY_LIMITS.check);
  const prepareCommand = draft.prepareCommand.trim();
  if (prepareCommand.length > FACTORY_LIMITS.check)
    return longest("prepareCommand", FACTORY_LIMITS.check);
  const everyMinutes = whole(draft, "everyMinutes", FACTORY_LIMITS.everyMinutes);
  if (typeof everyMinutes !== "number") return everyMinutes;
  const maxMinutes = whole(draft, "maxMinutes", FACTORY_LIMITS.maxMinutes);
  if (typeof maxMinutes !== "number") return maxMinutes;
  const maxAttempts = !draft.maxAttempts.trim()
    ? null
    : whole(draft, "maxAttempts", FACTORY_LIMITS.maxAttempts);
  if (maxAttempts !== null && typeof maxAttempts !== "number") return maxAttempts;
  const buildsAtOnce = whole(draft, "buildsAtOnce");
  if (typeof buildsAtOnce !== "number") return buildsAtOnce;
  const maxRounds = whole(draft, "maxRounds");
  if (!draft.skipIndependentVerification && draft.enforceMaxRounds && typeof maxRounds !== "number")
    return maxRounds;
  const maxReviews = !draft.maxReviews.trim()
    ? null
    : whole(draft, "maxReviews", FACTORY_LIMITS.maxReviews);
  if (maxReviews !== null && typeof maxReviews !== "number") return maxReviews;
  const reviewNotes = draft.reviewNotes.trim();
  if (reviewNotes.length > FACTORY_LIMITS.reviewNotes)
    return longest("reviewNotes", FACTORY_LIMITS.reviewNotes);
  const mergeMethod = draft.mergeMethod.trim().toLowerCase();
  if (!(MERGE_METHODS as readonly string[]).includes(mergeMethod))
    return { field: "mergeMethod", message: "Choose squash, merge or rebase." };
  const protectedPaths = draft.protectedPaths.trim();
  if (protectedPaths.length > FACTORY_LIMITS.protectedPaths)
    return longest("protectedPaths", FACTORY_LIMITS.protectedPaths);
  const provider = draft.provider.trim();
  return {
    ...(provider ? { provider } : {}),
    ...(provider && draft.modelSettings.length ? { modelSettings: draft.modelSettings } : {}),
    mergeMethod: mergeMethod as FactorySettings["mergeMethod"],
    protectedPaths,
    autoMerge: draft.autoMerge,
    requireChecks: draft.requireChecks,
    holdProtectedPaths: draft.holdProtectedPaths,
    specStorage: draft.specInRepository ? "repository" : "database",
    baseBranch,
    checkCommand,
    prepareCommand,
    everyMinutes,
    maxMinutes,
    maxAttempts,
    buildsAtOnce,
    verification: {
      ...(draft.verifier ? { verifier: draft.verifier } : {}),
      skipIndependentVerification: draft.skipIndependentVerification,
      newVerifierPerRound: draft.newVerifierPerRound,
      monotonicScope: draft.monotonicScope,
      enforceMaxRounds: draft.enforceMaxRounds,
      maxRounds:
        typeof maxRounds === "number" ? maxRounds : FACTORY_DEFAULT_SETTINGS.verification.maxRounds,
      untilResolved: draft.untilResolved,
      level: draft.level,
    },
    maxReviews,
    reviewNotes,
    autoApprove: draft.autoApprove,
  };
}

/** Where the provider that builds a spec comes from. */
type ProviderSource = "build" | "spec" | "factory" | "default";

/** The provider that builds a spec, by name, and where that choice comes from. */
export interface SpecProvider {
  id: string;
  name: string;
  from: ProviderSource;
}

const PROVIDER_SOURCES: Record<ProviderSource, string> = {
  build: "",
  spec: " (chosen when queued)",
  factory: " (the Factory's Build with)",
  default: " (Code60's default)",
};

/** A spec's provider as the page words it, such as "Builds with Codex (chosen when queued)". */
export const buildsWith = ({ name, from }: SpecProvider): string =>
  `Builds with ${name}${PROVIDER_SOURCES[from]}`;

/**
 * The provider that builds `item`'s spec: the one its build started with once one has, and while
 * it is `queued` (or no build saved its provider) the one it would start with now: its own, else
 * the Factory's Build with, else Code60's default. Absent when there is none to name.
 */
export function specProvider(
  factory: Factory,
  item: FactoryItem | undefined,
  queued: boolean,
): SpecProvider | undefined {
  if (!item) return undefined;
  const named = (id: string, from: ProviderSource) => ({
    id,
    name: [
      factory.providers?.find((provider) => provider.id === id)?.name ?? id,
      ...((from === "factory" ? factory.settings.modelSettings : item.modelSettings) ?? []).map(
        ({ category, configId, value }) =>
          category === "model"
            ? value
            : `${category === "thought_level" ? "reasoning" : configId} ${value}`,
      ),
    ].join(", "),
    from,
  });
  if (!queued && item.builtWith) return named(item.builtWith, "build");
  if (item.provider) return named(item.provider, "spec");
  if (factory.settings.provider) return named(factory.settings.provider, "factory");
  if (factory.defaultProvider) return named(factory.defaultProvider, "default");
  return undefined;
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
  /** The project builds as many specs as its Builds at once allows. */
  | { kind: "busy"; limit: number }
  /** Building's gate is a person's: only Pull now starts a build. */
  | { kind: "manual" }
  /** Building is at its backpressure limit: the system pulls nothing until a spec leaves it. */
  | { kind: "full" }
  | { kind: "waiting"; from: number; checkedAt?: number | undefined };

/**
 * When a project's Factory next pulls from its queue. Building's gate on the line decides: a
 * person's gate pulls only on Pull now, a full Building pulls nothing, and a system gate pulls
 * its minutes after its last pull. Until the gates are read, the next check may pull.
 */
export function factoryNextPull(
  factory: Factory,
  open: boolean,
  gates?: LineGates | undefined,
  /** How many specs Building holds now, for its backpressure limit. */
  building = 0,
): FactoryNextPull {
  if (!factory.enabled) return { kind: "off" };
  if (!open) return { kind: "closed" };
  const limit = factory.settings.buildsAtOnce;
  if (
    factory.items.filter(
      (item) => item.building || item.stage === "review" || item.stage === "repair",
    ).length >= limit
  )
    return { kind: "busy", limit };
  const checked = factory.checkedAt ? Date.parse(factory.checkedAt) : Number.NaN;
  const at = Number.isNaN(checked) ? {} : { checkedAt: checked };
  // A person's Pull now skips the gate: the next check pulls.
  if (factory.pullAsked) return { kind: "waiting", from: 0, ...at };
  const gate = gates?.settings["factory-building"];
  if (gate?.control === "human") return { kind: "manual" };
  if (gate && lineFull(gate, building)) return { kind: "full" };
  return {
    kind: "waiting",
    from: gate ? lineDueAt(gate, gates?.pulledAt["factory-building"]) : 0,
    ...at,
  };
}

/**
 * The time of the Factory's next pull at `now`: its first check from `from` on. Before its first
 * check since Code60 started, only the end of the wait between builds is known.
 */
export function nextPullAt(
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
  if (next.kind === "off") return "Off";
  if (next.kind === "closed") return "Closed";
  if (next.kind === "busy") return "Waiting";
  if (next.kind === "manual") return "Pulls only when you pull now.";
  if (next.kind === "full") return "Building is at its backpressure limit.";
  const at = nextPullAt(next, now);
  return at === undefined ? undefined : `Next pull in ${countdown(at - now)}.`;
}

/** The settings groups, in the order the Factory detail page and the New Factory wizard show them. */
export const SETTINGS_GROUPS = ["build", "review", "merge"] as const;
export type SettingsGroup = (typeof SETTINGS_GROUPS)[number];

const GROUP_FIELDS: Record<SettingsGroup, readonly (keyof SettingsDraft)[]> = {
  build: [
    "baseBranch",
    "provider",
    "modelSettings",
    "checkCommand",
    "prepareCommand",
    "buildsAtOnce",
    "maxMinutes",
    "maxAttempts",
    "autoApprove",
    "specInRepository",
  ],
  review: [
    "verifier",
    "skipIndependentVerification",
    "newVerifierPerRound",
    "monotonicScope",
    "enforceMaxRounds",
    "maxRounds",
    "untilResolved",
    "level",
    "maxReviews",
    "reviewNotes",
  ],
  merge: ["mergeMethod", "holdProtectedPaths", "protectedPaths", "requireChecks"],
};

/** The group that holds a field, so a wizard can return to the step with the problem. */
export function settingsGroup(field: keyof SettingsDraft): SettingsGroup {
  return SETTINGS_GROUPS.find((group) => GROUP_FIELDS[group].includes(field)) ?? "build";
}
