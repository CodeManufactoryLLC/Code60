import {
  FACTORY_CHECK_MS,
  FACTORY_LIMITS,
  FACTORY_STATUSES,
  type Factory,
  type FactoryItem,
  type FactorySettings,
  lineDueAt,
  lineFull,
  type ProjectTask,
  type SavedEscalation,
} from "../../../bridge/index.js";
import type { LineGates } from "./factory-line-gates.js";

/** The settings as the form holds them: numbers stay text until they are saved. */
export interface SettingsDraft {
  baseBranch: string;
  checkCommand: string;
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
}

export const settingsDraft = (settings: FactorySettings): SettingsDraft => ({
  baseBranch: settings.baseBranch,
  checkCommand: settings.checkCommand,
  everyMinutes: String(settings.everyMinutes),
  maxMinutes: String(settings.maxMinutes),
  maxAttempts: String(settings.maxAttempts),
  buildsAtOnce: String(settings.buildsAtOnce),
  maxReviews: String(settings.maxReviews),
  reviewNotes: settings.reviewNotes,
  mergeMethod: settings.mergeMethod,
  protectedPaths: settings.protectedPaths,
  autoApprove: settings.autoApprove,
  autoMerge: settings.autoMerge,
  requireChecks: settings.requireChecks,
  holdProtectedPaths: settings.holdProtectedPaths,
  specInRepository: settings.specStorage === "repository",
  provider: settings.provider ?? "",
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
): ProviderChoice[] {
  const listed = providers.map(({ id, name, ready }) => ({
    value: id,
    label: ready ? name : `${name} (not connected)`,
  }));
  const kept =
    saved && !providers.some((entry) => entry.id === saved)
      ? [{ value: saved, label: `${saved} (not available)` }]
      : [];
  return [{ value: "", label: "Code60's default provider" }, ...listed, ...kept];
}

/** The merge methods GitHub offers, in the order the form lists them. */
export const MERGE_METHODS = ["squash", "merge", "rebase"] as const;

/** The first field of a draft that the form cannot save, and what to fix in it. */
export interface SettingsProblem {
  field: keyof SettingsDraft;
  message: string;
}

const whole = (
  draft: SettingsDraft,
  field: "everyMinutes" | "maxMinutes" | "maxAttempts" | "buildsAtOnce" | "maxReviews",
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
  const buildsAtOnce = whole(draft, "buildsAtOnce", FACTORY_LIMITS.buildsAtOnce);
  if (typeof buildsAtOnce !== "number") return buildsAtOnce;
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
  const provider = draft.provider.trim();
  return {
    ...(provider ? { provider } : {}),
    mergeMethod: mergeMethod as FactorySettings["mergeMethod"],
    protectedPaths,
    autoMerge: draft.autoMerge,
    requireChecks: draft.requireChecks,
    holdProtectedPaths: draft.holdProtectedPaths,
    specStorage: draft.specInRepository ? "repository" : "database",
    baseBranch,
    checkCommand,
    everyMinutes,
    maxMinutes,
    maxAttempts,
    buildsAtOnce,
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
  /** The failure's own words behind the note, such as Git's for a failed push; redacted. */
  detail?: string | undefined;
  /** Who holds its Needs attention stop now and when it moves on; absent when it has none. */
  holder?: Pick<SavedEscalation, "holder" | "movesAt"> | undefined;
  /** The pull request the Factory opened for it. */
  pull?: number | undefined;
  /** The workflow Open Workflow shows; absent while there is none to show. */
  workflowId?: string | undefined;
  /** Which provider builds the spec and why, as `buildsWith` words it; absent in Draft. */
  buildsWith?: string | undefined;
}

/** Where the provider that builds a spec comes from. */
type ProviderSource = "build" | "spec" | "factory" | "default";

/** The provider that builds a spec, by name, and where that choice comes from. */
export interface SpecProvider {
  name: string;
  from: ProviderSource;
}

const PROVIDER_SOURCES: Record<ProviderSource, string> = {
  build: "",
  spec: " (chosen when queued)",
  factory: " (the Factory's Build with)",
  default: " (Code60's default)",
};

const buildsWithOf = (provider: SpecProvider | undefined) => provider && buildsWith(provider);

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
  const names = new Map((factory.providers ?? []).map(({ id, name }) => [id, name]));
  const named = (id: string, from: ProviderSource) => ({ name: names.get(id) ?? id, from });
  if (!queued && item.builtWith) return named(item.builtWith, "build");
  if (item.provider) return named(item.provider, "spec");
  if (factory.settings.provider) return named(factory.settings.provider, "factory");
  if (factory.defaultProvider) return named(factory.defaultProvider, "default");
  return undefined;
}

/** One stage of a Factory and the specs in it, in the order the page lists them. */
export interface FactoryStage {
  id: "drafting" | (typeof FACTORY_STATUSES)[number]["id"] | "done";
  name: string;
  specs: FactoryStageSpec[];
}

/**
 * The stages whose specs can show a Factory workflow: from Building on. Draft and Queued
 * never do, even when an earlier build left a workflow on the task.
 */
export const WORKFLOW_STAGES: ReadonlySet<FactoryStage["id"]> = new Set<FactoryStage["id"]>([
  "factory-building",
  "factory-review",
  "factory-deploying",
  "done",
  "factory-attention",
]);

/** What a spec in progress waits for, when the Factory has no note of its own on it. */
const DRAFTING_NOTES: Partial<Record<ProjectTask["status"], string>> = {
  spec: "Being written",
  ready: "Ready",
};

/**
 * The Factory's stages in pipeline order: Draft (specs still being written, and approved
 * specs not yet queued), Queued to Needs attention, then Done. Each holds the specs of its tasks
 * in queue order. Done holds only tasks the Factory itself handled, not ones a person ran by hand
 * or marked done.
 */
export function factoryStages(tasks: readonly ProjectTask[], factory: Factory): FactoryStage[] {
  const items = new Map(factory.items.map((item) => [item.taskId, item]));
  const stages: { id: FactoryStage["id"]; name: string; holds(task: ProjectTask): boolean }[] = [
    {
      id: "drafting",
      name: "Draft",
      holds: (task) => task.status === "spec" || task.status === "ready",
    },
    ...FACTORY_STATUSES.map(({ id, name }) => ({
      id,
      name,
      holds: (task: ProjectTask) => task.status === id,
    })),
    { id: "done", name: "Done", holds: (task) => task.status === "done" && items.has(task.id) },
  ];
  // Within Draft, approved specs come first: they are the next ones to queue.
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
          detail: item?.note ? item.detail : undefined,
          // Only a stopped spec has a holder; one that left Needs attention shows none.
          holder: id === "factory-attention" ? item?.escalation : undefined,
          pull: item?.pull,
          // The item's workflowId is always the latest run, a repair included; the first build's
          // buildWorkflowId is never shown.
          workflowId: WORKFLOW_STAGES.has(id) ? item?.workflowId : undefined,
          buildsWith: buildsWithOf(
            id === "drafting" ? undefined : specProvider(factory, item, id === "factory-queued"),
          ),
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
    "checkCommand",
    "buildsAtOnce",
    "maxMinutes",
    "maxAttempts",
    "autoApprove",
    "specInRepository",
  ],
  review: ["maxReviews", "reviewNotes"],
  merge: ["mergeMethod", "holdProtectedPaths", "protectedPaths", "requireChecks"],
};

/** The group that holds a field, so a wizard can return to the step with the problem. */
export function settingsGroup(field: keyof SettingsDraft): SettingsGroup {
  return SETTINGS_GROUPS.find((group) => GROUP_FIELDS[group].includes(field)) ?? "build";
}
