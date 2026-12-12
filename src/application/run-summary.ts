import type { DesktopRun, Snapshot } from "../bridge/index.js";
import { loadedProjects } from "../bridge/index.js";

/** Run records on disk and explicit detail reads retain the original prompt. */
export function summarizeRun(run: DesktopRun): DesktopRun {
  return { ...run, record: { ...run.record, firstPrompt: "" } };
}

/**
 * Every run an app summary lists: Relay's, in `runs`, and each open project's worker summaries.
 * A record listed twice counts once, its `runs` copy winning.
 */
export function everyRun(snapshot: Pick<Snapshot, "runs" | "knownProjects">): DesktopRun[] {
  const byId = new Map<string, DesktopRun>();
  for (const project of loadedProjects(snapshot))
    for (const run of project.workerSummaries ?? []) byId.set(run.record.id, run);
  for (const run of snapshot.runs) byId.set(run.record.id, run);
  return [...byId.values()];
}
