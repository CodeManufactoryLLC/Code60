import {
  type AllProjectTasks,
  type Factory,
  PROJECT_TASK_STATUS_LIST,
  type ProjectTask,
  type ProjectTaskStatus,
  type WorkflowRecord,
} from "../../../bridge/index.js";
import { type PluginProject, projectLabel } from "../projects.js";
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
  /** The provider that builds the spec, once its project's Factory is read. */
  provider?: SpecProvider | undefined;
}

const ENDED_RUN_STATUSES: ReadonlySet<string> = new Set(["completed", "failed", "cancelled"]);

/**
 * Whether a spec's workflow waits for a person to answer a question or give a permission. False
 * while the spec has no workflow, or its workflow is working, stopping or has ended.
 */
export function lineWaitsForInput(row: Pick<LineRow, "run">): boolean {
  const run = row.run;
  const snapshot = run?.snapshot;
  if (!snapshot || run.stopPending || ENDED_RUN_STATUSES.has(snapshot.status)) return false;
  return snapshot.status === "needs_input" || !!snapshot.decisions?.length || !!snapshot.decision;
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
export const LINE_STACK_AFTER = 3;

/** One stage of the line and its specs. */
export interface LineGroup {
  stage: ProjectTaskStatus;
  name: string;
  rows: LineRow[];
}

/**
 * Every known project's specs grouped by stage in line order, the most recently changed first
 * within a stage. Every stage is listed, with or without specs.
 */
export function factoryLine(all: AllProjectTasks, projects: readonly PluginProject[]): LineGroup[] {
  const paths = new Map(projects.map((project) => [project.id, project.path]));
  const byStage = new Map<ProjectTaskStatus, LineRow[]>();
  for (const board of all.boards) {
    const path = paths.get(board.projectId);
    if (path === undefined) continue;
    for (const task of board.tasks) {
      const rows = byStage.get(task.status) ?? [];
      rows.push({
        projectId: board.projectId,
        project: projectLabel(path),
        specId: task.specId,
        title: task.name,
        updatedAt: task.updatedAt,
        task,
      });
      byStage.set(task.status, rows);
    }
  }
  return PROJECT_TASK_STATUS_LIST.map(({ id, name }) => {
    const rows = byStage.get(id) ?? [];
    rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title));
    return { stage: id, name, rows };
  });
}

/** The stages whose specs the Factory builds, so each names the provider that builds it. */
export const PROVIDER_STAGES: ReadonlySet<ProjectTaskStatus> = new Set<ProjectTaskStatus>([
  "factory-queued",
  "factory-building",
  "factory-review",
  "factory-deploying",
  "factory-attention",
]);

/**
 * The line's groups with each spec the Factory builds naming its provider, from its project's
 * Factory in `factories`; a spec whose Factory is not read yet names none.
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
            const provider =
              factory && specProvider(factory, item, group.stage === "factory-queued");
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
