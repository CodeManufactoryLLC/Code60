import type { WatchedLine } from "../contracts/index.js";

/** A spec's name in a change line, quoted and bounded, since it is a project's text. */
const named = (title: string) =>
  JSON.stringify(title.length > 80 ? `${title.slice(0, 79)}…` : title);

/** What changed between two readings of one project's Factory line, one line per change. */
export function lineChanges(project: string, before: WatchedLine, now: WatchedLine): string[] {
  if (now === null)
    return before === null ? [] : [`Code60 could not read the Factory in ${project}`];
  if (before === null) return [`The Factory in ${project} can be read again`];
  const changes: string[] = [];
  for (const [id, spec] of Object.entries(now)) {
    const was = Object.hasOwn(before, id) ? before[id] : undefined;
    if (!was) {
      changes.push(`${named(spec.title)} joined the line in ${project}, in ${spec.stage}`);
      continue;
    }
    if (was.stage !== spec.stage)
      changes.push(`${named(spec.title)} moved from ${was.stage} to ${spec.stage} in ${project}`);
    if (spec.waiting && !was.waiting)
      changes.push(`${named(spec.title)}'s build is waiting on a question in ${project}`);
    if (spec.pull !== undefined && spec.pull !== was.pull)
      changes.push(`${named(spec.title)} has pull request #${spec.pull} in ${project}`);
  }
  for (const [id, spec] of Object.entries(before))
    if (!Object.hasOwn(now, id)) changes.push(`${named(spec.title)} left the line in ${project}`);
  return changes;
}

/** The line Code60 keeps of one Factory status reading. */
export function watchedLine(
  specs: readonly {
    specId: string;
    title: string;
    stage: string;
    waiting?: true;
    pull?: { number: number };
  }[],
): Exclude<WatchedLine, null> {
  return Object.fromEntries(
    specs.map((spec): [string, Exclude<WatchedLine, null>[string]] => [
      spec.specId,
      {
        title: spec.title.slice(0, 200),
        stage: spec.stage.slice(0, 100),
        ...(spec.waiting ? { waiting: true as const } : {}),
        ...(spec.pull ? { pull: spec.pull.number } : {}),
      },
    ]),
  );
}
