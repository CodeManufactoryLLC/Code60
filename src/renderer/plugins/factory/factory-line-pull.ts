import type { Factory } from "../../../bridge/index.js";
import type { PluginProject } from "../projects.js";
import type { LineGroup, LineRow } from "./factory-line.js";
import { countdown, type FactoryNextPull, factoryNextPull, nextPullAt } from "./factory-model.js";

/** One project's part of the queue: its next pull and its queued specs, first in line first. */
export interface LinePull {
  projectId: string;
  next: FactoryNextPull;
  queued: LineRow[];
}

/** The projects with specs in Queued, each with its Factory's next pull, as read. */
export function linePulls(
  groups: readonly LineGroup[],
  factories: ReadonlyMap<string, Factory>,
  projects: readonly PluginProject[],
): LinePull[] {
  const queued = groups.find((group) => group.stage === "factory-queued")?.rows ?? [];
  const pulls: LinePull[] = [];
  for (const project of projects) {
    const rows = queued
      .filter((row) => row.projectId === project.id)
      .sort((a, b) => a.task.position - b.task.position);
    const factory = factories.get(project.id);
    if (rows.length === 0 || !factory) continue;
    pulls.push({
      projectId: project.id,
      next: factoryNextPull(factory, project.active),
      queued: rows,
    });
  }
  return pulls;
}

/**
 * What Queued's timer shows at `now`: the soonest next pull as a countdown, or else why none is
 * coming: Waiting while a Factory with queued specs builds, Closed while its project is not open,
 * and Off while no Factory with queued specs is on. None until the Factories are read.
 */
export function queuedTimer(
  pulls: readonly LinePull[],
  now: number,
): { text: string; label: string } | undefined {
  const times = pulls.flatMap(({ next }) => {
    const at = next.kind === "waiting" ? nextPullAt(next, now) : undefined;
    return at === undefined ? [] : [at];
  });
  if (times.length > 0) {
    const text = countdown(Math.min(...times) - now);
    return { text, label: `Next pull in ${text}` };
  }
  if (pulls.some(({ next }) => next.kind === "busy"))
    return { text: "Waiting", label: "The next pull waits for a building spec" };
  if (pulls.some(({ next }) => next.kind === "closed"))
    return { text: "Closed", label: "Open the project for its Factory to pull" };
  if (pulls.some(({ next }) => next.kind === "off"))
    return { text: "Off", label: "Turn on the project's Factory in its settings to pull" };
  return undefined;
}

/** Why Pull now can start nothing, or none when it can. */
export function pullBlocked(pulls: readonly LinePull[]): string | undefined {
  if (pullable(pulls).length > 0) return undefined;
  if (pulls.length === 0) return "Nothing is queued";
  if (pulls.some(({ next }) => next.kind === "busy")) return "A spec is building";
  if (pulls.some(({ next }) => next.kind === "closed")) return "Open the project to pull";
  return "Turn on the project's Factory to pull";
}

/** The projects that would start a build on Pull now: on, open, not busy, with a queued spec. */
export const pullable = (pulls: readonly LinePull[]): LinePull[] =>
  pulls.filter(({ next, queued }) => next.kind === "waiting" && queued.length > 0);
