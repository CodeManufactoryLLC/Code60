import type {
  AllProjectTasks,
  Factory,
  FactoryGateAsk,
  FactoryItem,
  FactorySettings,
  ProjectSpecSummary,
  ProjectTask,
  Snapshot,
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
  /** Absent until the live agent count is known. */
  workingAgents?: number | undefined;
  /** The workflow building or running the spec, once read; its progress shows on the card. */
  run?: WorkflowRecord | undefined;
  /**
   * The spec's latest workflow while it is in review, once read: who holds a question it asked
   * shows on the card. Not `run`, so the card keeps its stage's own progress and stream.
   */
  asking?: WorkflowRecord | undefined;
  /** The footer identifies the provider even when it is the usual one. */
  providerLogo?: { logo: string; name: string };
  /** The card also names a build provider that differs from the usual one. */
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
  workingAgents?: ReadonlyMap<string, number> | undefined;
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
  { specs, factories, gates, asked, workingAgents }: LineSources = {},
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
        workingAgents: workingAgents && (workingAgents.get(task.specId) ?? 0),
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

/** Prefer the recorded build provider, or the Work Owner for specs still being written. */
export function withProviders(
  groups: readonly LineGroup[],
  factories: ReadonlyMap<string, Factory>,
  snapshot?: Pick<Snapshot, "agentSetup" | "defaultAgent" | "chats">,
): LineGroup[] {
  const owners = new Map<string, string>();
  for (const chat of snapshot?.chats ?? []) {
    if (chat.spec?.id && chat.run && !chat.archived) owners.set(chat.spec.id, chat.run.agent);
  }
  return groups.map((group) => ({
    ...group,
    rows: group.rows.map((row) => {
      const factory = factories.get(row.projectId);
      const builds = PROVIDER_STAGES.has(group.stage);
      const item = factory?.items.find((entry) => entry.taskId === row.task.id);
      const build =
        factory && !row.byHand && (builds || group.stage === "done")
          ? specProvider(factory, item, group.stage === "factory-queued")
          : undefined;
      const usual = factory?.settings.provider ?? factory?.defaultProvider;
      const workflow = row.run?.snapshot?.provider ?? row.run?.definition?.provider;
      const id =
        build?.id ??
        workflow ??
        (builds && !row.byHand ? usual : owners.get(row.specId)) ??
        snapshot?.defaultAgent;
      if (!id) return row;
      const provider = snapshot?.agentSetup?.providers.find((entry) => entry.id === id);
      const name =
        provider?.name ??
        build?.name ??
        factory?.providers?.find((entry) => entry.id === id)?.name ??
        id;
      const modelSettings =
        build?.from === "factory" ? factory?.settings.modelSettings : item?.modelSettings;
      return {
        ...row,
        providerLogo: { logo: provider?.logo ?? id, name },
        ...(builds && build && (build.id !== usual || modelSettings) ? { provider: build } : {}),
      };
    }),
  }));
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
