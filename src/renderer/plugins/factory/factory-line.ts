import {
  type AllProjectTasks,
  PROJECT_TASK_STATUS_LIST,
  type ProjectTask,
  type ProjectTaskStatus,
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
}

/** One stage of the line and its specs. */
export interface LineGroup {
  stage: ProjectTaskStatus;
  name: string;
  rows: LineRow[];
}

/** The stage filter: every stage, or one. */
export type LineFilter = ProjectTaskStatus | "all";

/** The filter's choices in line order, every stage first. */
export const LINE_FILTERS: readonly { id: LineFilter; name: string }[] = [
  { id: "all", name: "All stages" },
  ...PROJECT_TASK_STATUS_LIST,
];

/**
 * Every known project's specs grouped by stage in line order, the most recently changed first
 * within a stage. Only stages that hold a spec are listed; `filter` keeps one stage.
 */
export function factoryLine(
  all: AllProjectTasks,
  projects: readonly PluginProject[],
  filter: LineFilter = "all",
): LineGroup[] {
  const paths = new Map(projects.map((project) => [project.id, project.path]));
  const byStage = new Map<ProjectTaskStatus, LineRow[]>();
  for (const board of all.boards) {
    const path = paths.get(board.projectId);
    if (path === undefined) continue;
    for (const task of board.tasks) {
      if (filter !== "all" && task.status !== filter) continue;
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
  return PROJECT_TASK_STATUS_LIST.flatMap(({ id, name }) => {
    const rows = byStage.get(id);
    if (!rows) return [];
    rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title));
    return [{ stage: id, name, rows }];
  });
}
