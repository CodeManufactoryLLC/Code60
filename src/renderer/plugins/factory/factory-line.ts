import type {
  AllProjectTasks,
  Factory,
  FactoryGateAsk,
  FactoryItem,
  FactorySettings,
  ProjectSpecSummary,
  ProjectTask,
  SpecSteps,
  WorkflowRecord,
} from "../../../bridge/index.js";
import { type PluginProject, projectLabel } from "../projects.js";
import {
  type AdvanceOffer,
  nextPullOf,
  pullBlock,
  specAdvance,
  TRAJECTORY,
  type TrajectoryStage,
  trajectoryPlace,
} from "../spec-trajectory.js";
import { type SpecPull, specPull } from "../specs/spec-overview-model.js";
import type { LineGates } from "./factory-line-gates.js";
import { type SpecProvider, specProvider } from "./factory-model.js";

/** One spec on the line: its title, its project and when it last changed. */
export interface LineRow {
  projectId: string;
  project: string;
  specId: string;
  title: string;
  updatedAt: string;
  /** The spec's task, which its Actions change. */
  task: ProjectTask;
  /** The workflow building or running the spec, once read; its progress shows on the card. */
  run?: WorkflowRecord | undefined;
  /**
   * The spec's latest workflow while it is in review, once read: who holds a question it asked
   * shows on the card. Not `run`, so the card keeps its stage's own progress and stream.
   */
  asking?: WorkflowRecord | undefined;
  /** The provider that builds the spec, once its project's Factory is read. */
  provider?: SpecProvider | undefined;
  /** The spec as the list of every spec has it: its steps and revision. Absent until read. */
  spec?: ProjectSpecSummary | undefined;
  /** The spec needs attention: its work stopped in the stage its card is in. */
  stalled?: boolean | undefined;
  /** A person started the spec's workflow by hand. */
  byHand?: boolean | undefined;
  /** The pull request the Factory opened for the spec, once its project's Factory is read. */
  pull?: SpecPull | undefined;
  /** What the card's play button does, or why it is off; absent, the card has no play button. */
  advance?: AdvanceOffer | undefined;
  /** The stage the line shows the spec on. */
  stage?: TrajectoryStage | undefined;
  /** The spec's item in its project's Factory, once read; its progress strip reads it. */
  item?: FactoryItem | undefined;
  /** The settings of the spec's project's Factory, once read. */
  settings?: FactorySettings | undefined;
  /** The spec's four step states, once every spec is read. */
  steps?: SpecSteps | undefined;
  /** The first queued spec of a project whose Factory is read and on: the one it builds next. */
  next?: true | undefined;
  /**
   * A system gate had the spec's Work Owner write a step of it, and the spec has not changed since, so the
   * gate does not ask again until it does.
   */
  asked?: FactoryGateAsk | undefined;
}

/** The most characters of a spec's title a card of the line shows before its ellipsis. */
const LINE_TITLE_LIMIT = 25;

/**
 * A spec's title as its card shows it: whole when it fits in `LINE_TITLE_LIMIT` characters,
 * otherwise its first `LINE_TITLE_LIMIT` characters and an ellipsis. Characters are counted as
 * code points, so an emoji is never split.
 */
export function lineTitle(title: string): string {
  const characters = Array.from(title);
  if (characters.length <= LINE_TITLE_LIMIT) return title;
  return `${characters.slice(0, LINE_TITLE_LIMIT).join("").trimEnd()}…`;
}

/** A stage with more specs than this shows them as a stack that opens on hover or focus. */
export const LINE_STACK_AFTER = 1;

/** One stage of the line and its specs. */
export interface LineGroup {
  stage: TrajectoryStage;
  name: string;
  rows: LineRow[];
}

/** What the line reads besides every project's tasks; each may still be on its way. */
export interface LineSources {
  /** Every spec's summary, by spec id: a draft's steps decide its stage. */
  specs?: ReadonlyMap<string, ProjectSpecSummary> | undefined;
  /** Each project's Factory, by project id: where a stalled spec stopped, and the next pull. */
  factories?: ReadonlyMap<string, Factory> | undefined;
  /** The line's gates: Building's decides when the next pull comes. */
  gates?: LineGates | undefined;
  /** The specs a system gate asked their Work Owners about, as the line's read lists them. */
  asked?: readonly FactoryGateAsk[] | undefined;
}

/**
 * Every known project's specs grouped by the stage of their trajectory, in line order. Queued
 * lists each project's specs together, projects in the order of `projects`, each in its queue
 * order, so an edit never moves a spec; its first spec is marked `next` while its project's
 * Factory is read and on. Every other stage lists the most recently changed first, a spec that
 * needs attention before the rest. Every stage is listed, with or without specs. A spec that
 * needs attention sits in the stage where it stopped, and each row says what its play button does.
 */
export function factoryLine(
  all: AllProjectTasks,
  projects: readonly PluginProject[],
  { specs, factories, gates, asked }: LineSources = {},
): LineGroup[] {
  const known = new Map(projects.map((project) => [project.id, project]));
  const order = new Map(projects.map((project, index) => [project.id, index]));
  const asks = new Map(asked?.map((ask) => [ask.specId, ask]));
  const byStage = new Map<TrajectoryStage, LineRow[]>();
  for (const board of all.boards) {
    const project = known.get(board.projectId);
    if (project === undefined) continue;
    const factory = factories?.get(board.projectId);
    const queued = board.tasks
      .filter((task) => task.status === "factory-queued")
      .sort((a, b) => a.position - b.position);
    for (const task of board.tasks) {
      const spec = specs?.get(task.specId);
      const item = factory?.items.find((entry) => entry.taskId === task.id);
      const place = trajectoryPlace(spec?.steps, task.status, item);
      const pull = specPull(item);
      const blocked =
        task.status === "factory-queued"
          ? pullBlock(task, queued, nextPullOf(factory, project.loaded, gates))
          : undefined;
      // Only while the spec is still at the revision the gate asked at, as both reads show it.
      const ask = asks.get(task.specId);
      const held = ask && spec?.revision === ask.revision ? ask : undefined;
      const rows = byStage.get(place.stage) ?? [];
      const advance = specAdvance(place, spec?.steps, blocked, item?.heldFor);
      const combined =
        advance.action?.kind === "approve" && gates?.settings["factory-queued"].control === "human";
      rows.push({
        projectId: board.projectId,
        project: projectLabel(project.path),
        specId: task.specId,
        title: task.name,
        updatedAt: task.updatedAt,
        task,
        ...(spec ? { spec } : {}),
        ...(place.stalled ? { stalled: true } : {}),
        ...(place.byHand ? { byHand: true } : {}),
        ...(pull ? { pull } : {}),
        advance: combined ? { ...advance, label: "Approve and queue" } : advance,
        stage: place.stage,
        ...(held ? { asked: held } : {}),
      });
      byStage.set(place.stage, rows);
    }
  }
  return TRAJECTORY.map(({ id, name }) => {
    const rows = byStage.get(id) ?? [];
    if (id === "factory-queued") {
      const rank = (row: LineRow) => order.get(row.projectId) ?? projects.length;
      rows.sort(
        (a, b) =>
          rank(a) - rank(b) || a.task.position - b.task.position || a.title.localeCompare(b.title),
      );
      return { stage: id, name, rows: markNext(rows, factories) };
    }
    rows.sort(
      (a, b) =>
        // A spec that needs attention is never hidden under a stack.
        Number(!!b.stalled) - Number(!!a.stalled) ||
        b.updatedAt.localeCompare(a.updatedAt) ||
        a.title.localeCompare(b.title),
    );
    return { stage: id, name, rows };
  });
}

/**
 * Queued's rows, in its order, with each project's first row marked `next` while that project's
 * Factory is read and on.
 */
function markNext(
  rows: readonly LineRow[],
  factories: ReadonlyMap<string, Factory> | undefined,
): LineRow[] {
  const marked = new Set<string>();
  return rows.map((row) => {
    if (marked.has(row.projectId) || factories?.get(row.projectId)?.enabled !== true) return row;
    marked.add(row.projectId);
    return { ...row, next: true };
  });
}

/** The stages whose specs the Factory builds, so each names the provider that builds it. */
const PROVIDER_STAGES: ReadonlySet<TrajectoryStage> = new Set<TrajectoryStage>([
  "factory-queued",
  "factory-building",
  "factory-review",
  "factory-deploying",
]);

/**
 * The line's groups with what each row's progress strip reads: the spec's item and its project's
 * settings from `factories`, and its step states from `steps`. A row with nothing read is unchanged.
 */
export function withProgress(
  groups: readonly LineGroup[],
  factories: ReadonlyMap<string, Factory>,
  steps: ReadonlyMap<string, SpecSteps>,
): LineGroup[] {
  return groups.map((group) => ({
    ...group,
    rows: group.rows.map((row) => {
      const factory = factories.get(row.projectId);
      const item = factory?.items.find((entry) => entry.taskId === row.task.id);
      const states = steps.get(row.specId);
      if (!factory && !states) return row;
      return {
        ...row,
        ...(item ? { item } : {}),
        ...(factory ? { settings: factory.settings } : {}),
        ...(states ? { steps: states } : {}),
      };
    }),
  }));
}

/**
 * Whether a card names its provider: only when it is not the one its Factory builds every spec
 * with, its Build with or else Code60's default, since that one would read the same on each card.
 * It follows `specProvider`'s order: a started build's provider, else the spec's own.
 */
function namesProvider(
  factory: Factory,
  item: Factory["items"][number] | undefined,
  queued: boolean,
) {
  const usual = factory.settings.provider ?? factory.defaultProvider;
  const chosen = (!queued && item?.builtWith) || item?.provider;
  return chosen !== undefined && chosen !== usual;
}

/**
 * The line's groups with each spec the Factory builds naming its provider, from its project's
 * Factory in `factories`, when it differs from the Factory's usual one; a spec whose Factory is
 * not read yet names none.
 */
export function withProviders(
  groups: readonly LineGroup[],
  factories: ReadonlyMap<string, Factory>,
): LineGroup[] {
  return groups.map((group) =>
    PROVIDER_STAGES.has(group.stage)
      ? {
          ...group,
          rows: group.rows.map((row) => {
            const factory = factories.get(row.projectId);
            const item = factory?.items.find((entry) => entry.taskId === row.task.id);
            const queued = group.stage === "factory-queued";
            const provider =
              // A run by hand is not the Factory's build, so it names no provider.
              factory &&
              !row.byHand &&
              namesProvider(factory, item, queued) &&
              specProvider(factory, item, queued);
            return provider ? { ...row, provider } : row;
          }),
        }
      : group,
  );
}

/**
 * The specs whose title holds every word of `query`, in their order; letter case does not count.
 * An empty query keeps them all.
 */
export function lineSpecsMatching<Row extends Pick<LineRow, "title">>(
  rows: readonly Row[],
  query: string,
): Row[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((row) => {
    const title = row.title.toLowerCase();
    return words.every((word) => title.includes(word));
  });
}
