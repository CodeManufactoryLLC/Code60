import type { DesktopRun, KnownProject, OpenProject } from "../bridge/index.js";
import { loadedProjects, storedProjects, WORKER_STALL_MINUTES } from "../bridge/index.js";
import type { RunEvent, RunStatus } from "../core/index.js";
import type { IconName } from "./icons.js";
import { ALL_PROJECTS, type PluginProject, pluginProjects, projectLabel } from "./plugins/index.js";
import type { HistoryRun } from "./transcripts.js";
export interface SessionRow {
  id: string;
  /** The folder name of the project the run works in. */
  project: string;
  /** That project's stored ID, which the project filter matches; absent when it is not known. */
  projectId?: string;
  shortId: string;
  agent: string;
  status: RunStatus;
  statusLabel: string;
  turns: number;
  approvals: number;
  branch: string | null;
  pid: number | null;
  startedAt: string;
}

/** What the Sessions page lists from: every loaded project's view, and the window's own state. */
export interface SessionState {
  projectViews?:
    | Readonly<
        Record<string, { runs: readonly DesktopRun[]; events: Record<string, readonly RunEvent[]> }>
      >
    | undefined;
  /** The window's own events: Relay's, and the shown project's again. */
  events: Readonly<Record<string, readonly RunEvent[]>>;
  snapshot: {
    /** Relay's runs, and the shown project's again. */
    runs: readonly DesktopRun[];
    knownProjects?: readonly KnownProject[] | undefined;
  };
}

/**
 * Every run the Sessions page lists, each once: each loaded project's workers, named by the
 * project that holds them, then Relay's.
 */
function everySessionRun(state: SessionState): DesktopRun[] {
  const byId = new Map<string, DesktopRun>();
  for (const [projectId, view] of Object.entries(state.projectViews ?? {}))
    for (const run of view.runs)
      if (!byId.has(run.record.id)) byId.set(run.record.id, { projectId, ...run });
  for (const run of state.snapshot.runs) if (!byId.has(run.record.id)) byId.set(run.record.id, run);
  return [...byId.values()];
}

/** A run the Sessions page lists, from any project. */
export function findSessionRun(
  state: SessionState | undefined,
  id: string | undefined,
): DesktopRun | undefined {
  return id && state ? everySessionRun(state).find((run) => run.record.id === id) : undefined;
}

export interface SessionsView {
  /** Every known project, for the project filter. */
  projects: PluginProject[];
  /** The filter in effect: a listed project's stored ID, or `ALL_PROJECTS`. */
  filter: string;
  rows: SessionRow[];
  /** The events of every listed run, for the chart columns. */
  events: Record<string, readonly RunEvent[]>;
}

/**
 * The Sessions page: every project's runs, or one project's when the filter names a listed
 * project. A filter naming a project no longer known shows every project.
 */
export function sessionsView(state: SessionState | undefined, filter: string): SessionsView {
  const open = loadedProjects(state?.snapshot ?? {});
  const known = storedProjects(state?.snapshot ?? {});
  const projects = pluginProjects(known, open);
  const shown = projects.some((project) => project.id === filter) ? filter : ALL_PROJECTS;
  const all = state ? sessionRows(everySessionRun(state), open, known) : [];
  const events: Record<string, readonly RunEvent[]> = {};
  for (const view of Object.values(state?.projectViews ?? {})) Object.assign(events, view.events);
  Object.assign(events, state?.events);
  return {
    projects,
    filter: shown,
    rows: shown === ALL_PROJECTS ? all : all.filter((row) => row.projectId === shown),
    events,
  };
}

/** The runs Events and Messages list: every project's, or one project's, each named by its project. */
export function historyView(
  state: SessionState | undefined,
  filter: string,
): { projects: PluginProject[]; filter: string; runs: HistoryRun[] } {
  const view = sessionsView(state, filter);
  return {
    projects: view.projects,
    filter: view.filter,
    runs: view.rows.map((row) => ({
      record: { id: row.id, agent: row.agent },
      project: row.project,
    })),
  };
}

/** The project a run works in: the open project that holds it, or the folder a Relay worker uses. */
function runProject(
  run: DesktopRun,
  open: readonly OpenProject[],
  known: readonly KnownProject[],
): { path: string; id?: string } | undefined {
  const owner = run.projectId ? open.find((project) => project.id === run.projectId) : undefined;
  if (owner) return { path: owner.path, ...(owner.knownId ? { id: owner.knownId } : {}) };
  const cwd = run.relay?.cwd;
  if (!cwd) return undefined;
  const entry = known.find((project) => project.path === cwd);
  return entry ? { path: entry.path, id: entry.id } : { path: cwd };
}

/** Table rows for the sessions grid, newest first; live run views take priority over records. */
export function sessionRows(
  runs: readonly DesktopRun[],
  open: readonly OpenProject[] = [],
  known: readonly KnownProject[] = [],
): SessionRow[] {
  return runs
    .map((run) => {
      const status = run.view?.status ?? run.record.status;
      const project = runProject(run, open, known);
      return {
        id: run.record.id,
        project: project ? projectLabel(project.path) : "",
        ...(project?.id ? { projectId: project.id } : {}),
        shortId: run.record.id.slice(-6),
        agent: run.record.agent,
        status,
        statusLabel: `${statusSpec[status].label}${run.record.discardedAt ? " / discarded" : ""}`,
        turns: run.view?.turns ?? run.record.turns,
        approvals: run.view?.pending.length ?? 0,
        branch: run.record.branch,
        pid: run.record.agentPid ?? null,
        startedAt: run.record.startedAt,
      };
    })
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
/**
 * How each run state is written in the interface. Every state has a label and an icon; routine
 * states stay quiet, approval is inverted, and abnormal stops carry a warning and a left rule.
 * `limited` is a turn outcome, not a run status: the turn stopped at a limit and the session is
 * still open, so it reads as neutral information, never as a failure.
 */
const MINUTE = 60_000;

/**
 * What a run needs from the person, from its status and saved events: `needs-you` while a
 * permission request waits, and `quiet` once a run in the middle of a turn has sent nothing for
 * as long as the stuck worker notice waits (`WORKER_STALL_MINUTES.silent`). A run whose events
 * are not loaded is never called quiet.
 */
export function sessionAttention(
  status: RunStatus,
  events: readonly RunEvent[] | undefined,
  now: number,
): { kind: "needs-you" | "quiet"; minutes?: number } | undefined {
  if (status !== "waiting" && status !== "running") return undefined;
  let last: number | undefined;
  let waitingSince: number | undefined;
  for (const event of events ?? []) {
    const at = Date.parse(event.at);
    if (!Number.isFinite(at)) continue;
    last = last === undefined ? at : Math.max(last, at);
    if (event.type === "status")
      waitingSince = event.status === "waiting" ? (waitingSince ?? at) : undefined;
  }
  if (status === "waiting") {
    const since = waitingSince ?? last;
    return since === undefined
      ? { kind: "needs-you" }
      : { kind: "needs-you", minutes: Math.max(0, Math.floor((now - since) / MINUTE)) };
  }
  if (last === undefined) return undefined;
  const minutes = Math.floor((now - last) / MINUTE);
  return minutes >= WORKER_STALL_MINUTES.silent ? { kind: "quiet", minutes } : undefined;
}

/** The Attention column's text for a run. */
export function describeAttention(attention: ReturnType<typeof sessionAttention>): string {
  if (!attention) return "";
  if (attention.kind === "quiet") return `Quiet for ${attention.minutes} min`;
  return attention.minutes === undefined ? "Needs you" : `Needs you, ${attention.minutes} min`;
}

/**
 * Sorts runs that need the person first, then quiet ones, then the rest, each group newest
 * first, when the table sorts this value from high to low.
 */
export function attentionOrder(
  attention: ReturnType<typeof sessionAttention>,
  startedAt: string,
): number {
  const rank = attention?.kind === "needs-you" ? 2 : attention?.kind === "quiet" ? 1 : 0;
  const started = Date.parse(startedAt);
  return rank * 1e13 + (Number.isFinite(started) ? started : 0);
}

export const statusSpec: Record<
  RunStatus | "limited",
  {
    label: string;
    icon: IconName;
    emphasis: "quiet" | "active" | "decision" | "abnormal" | "neutral";
  }
> = {
  queued: { label: "Queued", icon: "time", emphasis: "quiet" },
  running: { label: "Working", icon: "play--filled", emphasis: "active" },
  waiting: { label: "Needs approval", icon: "pause", emphasis: "decision" },
  idle: { label: "Ready", icon: "chat", emphasis: "active" },
  finished: { label: "Finished", icon: "checkmark", emphasis: "quiet" },
  failed: { label: "Failed", icon: "warning--alt--filled", emphasis: "abnormal" },
  cancelled: { label: "Cancelled", icon: "stop", emphasis: "quiet" },
  timed_out: { label: "Timed out", icon: "warning--alt--filled", emphasis: "abnormal" },
  interrupted: { label: "Interrupted", icon: "warning--alt--filled", emphasis: "abnormal" },
  paused: { label: "Paused", icon: "pause", emphasis: "quiet" },
  limited: { label: "Stopped at a limit", icon: "information", emphasis: "neutral" },
};
