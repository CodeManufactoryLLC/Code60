import type { WorkstreamPull } from "../../../bridge/index.js";

/** Changes one check-in names; it reads the rest itself. */
const NAMED = 15;

/** Everything a workstream's assistant can see change, each with its version. */
export type Watched = ReadonlyMap<string, string>;

/** Files and tasks, pull requests, and the project's branches, by a name an agent understands. */
export function watched(
  files: ReadonlyMap<string, string>,
  pulls: readonly Pick<WorkstreamPull, "number" | "state" | "checks">[],
  branches: ReadonlyMap<string, string>,
): Watched {
  const seen = new Map<string, string>();
  for (const [path, version] of files) seen.set(`file ${path}`, version);
  for (const { number, state, checks } of pulls)
    seen.set(`pull request ${number}`, `${state} ${checks?.state ?? ""}`);
  for (const [name, commit] of branches) seen.set(`branch ${name}`, commit);
  return seen;
}

/**
 * What each schedule of an assistant has seen, so that a check-in with nothing new is skipped
 * without a turn (REQ-8.2). Each schedule keeps its own, so one check-in never hides a change from
 * another. Kept in memory: after a restart the next check-in always runs. The changes an assistant
 * makes with its own tools count as seen.
 */
export class WorkstreamWatch {
  private readonly seen = new Map<string, Map<string, Map<string, string>>>();

  /** What changed since the schedule's last check-in, which this now is. */
  look(assistantId: string, scheduleId: string, now: Watched): string[] {
    const schedules = this.seen.get(assistantId) ?? new Map<string, Map<string, string>>();
    this.seen.set(assistantId, schedules);
    const before = schedules.get(scheduleId);
    schedules.set(scheduleId, new Map(now));
    if (!before) return ["First check-in since Code60 started"];
    const changes = [
      ...[...now].filter(([name, version]) => before.get(name) !== version),
      ...[...before].filter(([name]) => !now.has(name)),
    ].map(([name]) => `${name} changed`);
    const more = changes.length - NAMED;
    return more > 0 ? [...changes.slice(0, NAMED), `${more} more changes`] : changes;
  }

  /** The assistant changed this file itself. */
  own(assistantId: string, path: string, version: string | undefined): void {
    for (const seen of this.seen.get(assistantId)?.values() ?? [])
      if (version === undefined) seen.delete(`file ${path}`);
      else seen.set(`file ${path}`, version);
  }
}
