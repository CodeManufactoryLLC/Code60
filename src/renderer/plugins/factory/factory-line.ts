import {
  type AllProjectTasks,
  PROJECT_TASK_STATUS_LIST,
  type ProjectTask,
  type ProjectTaskStatus,
  type WorkflowRecord,
} from "../../../bridge/index.js";
import { type PluginProject, projectLabel } from "../projects.js";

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
