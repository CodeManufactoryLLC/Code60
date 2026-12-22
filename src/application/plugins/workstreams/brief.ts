import type {
  WorkstreamConfirmation,
  WorkstreamFileEntry,
  WorkstreamPull,
  WorkstreamQuestion,
  WorkstreamTask,
} from "../../../bridge/index.js";
import { taskProgress } from "../../../bridge/index.js";

/** A person who was away this long gets a brief on return, when something changed (REQ-6.1). */
export const AWAY_MS = 4 * 60 * 60_000;
/** Entries of each kind a brief is asked with; the Work Owner can read the rest itself. */
const LISTED = 50;
/** A turn that ended with the last brief is recorded a moment after it. */
const TURN_MS = 1_000;

/** What a workstream holds now, and what was done in it since a time. */
export interface WorkstreamNews {
  tasks: readonly WorkstreamTask[];
  files: readonly WorkstreamFileEntry[];
  pulls: readonly WorkstreamPull[];
  actions: readonly { action: string; status: string; detail?: string; at: string }[];
  questions: readonly Pick<WorkstreamQuestion, "question" | "path">[];
  confirmations: readonly Pick<WorkstreamConfirmation, "title">[];
  /** Agent time since then, running turns included. */
  agentMs: number;
}

/** What changed after `since`, as the Work Owner is told it; `changed` is false for nothing. */
export function newsSince(news: WorkstreamNews, since: string, now: string) {
  const from = Date.parse(since);
  const later = (at: string) => Date.parse(at) > from;
  const tasks = news.tasks.filter(({ modified }) => later(modified));
  const files = news.files.filter(({ modified }) => later(modified));
  const pulls = news.pulls.filter(({ updatedAt }) => later(updatedAt));
  const actions = news.actions.filter(({ at }) => later(at));
  return {
    changed:
      tasks.length + files.length + pulls.length + actions.length > 0 || news.agentMs >= TURN_MS,
    data: {
      since,
      now,
      agentMinutes: Math.round(news.agentMs / 60_000),
      changedTasks: tasks.slice(0, LISTED).map(({ task }) => {
        const { done, total } = taskProgress(task);
        return {
          ...{ id: task.id, title: task.title, status: task.status },
          ...(total ? { steps: `${done} of ${total} done` } : {}),
        };
      }),
      changedFiles: files.slice(0, LISTED).map(({ path }) => path),
      changedPullRequests: pulls
        .slice(0, LISTED)
        .map(({ number, title, state, checks, review }) => ({
          ...{ number, title, state, review },
          ...(checks ? { checks: checks.state } : {}),
        })),
      actions: actions.slice(0, LISTED),
      waitingForPerson: [
        ...news.questions.map(({ question, path }) => (path ? `${question} (${path})` : question)),
        ...news.confirmations.map(({ title }) => title),
      ],
    },
  };
}
