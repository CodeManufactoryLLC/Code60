import type { ChangedFile, Git } from "../git/index.js";
import { type Clock, sleep } from "./clock.js";
import {
  type DiffTarget,
  diff,
  diffTarget,
  pausedAfterRestart,
  WorkspaceError,
} from "./kernel/index.js";
import { type Processes, recordedAgentAlive } from "./processes.js";
import { assertRunId, type RecordStore } from "./records.js";
import { ACTIVE_STATUSES, RefusedError, type RunRecord } from "./types.js";

export interface CommandDeps {
  git: Git;
  store: RecordStore;
  clock: Clock;
  processes: Processes;
}

export interface ListedRun {
  record: RunRecord;
  /** The agent's process group still exists. */
  agentAlive: boolean;
  /** The live command line of the agent, when it is still running. */
  agentCommandLine?: string;
}

/**
 * Marks active runs whose owning process is gone as `interrupted`, or as `paused` when the owner
 * died while pausing them. Returns how many changed.
 */
export async function markInterrupted(
  deps: Pick<CommandDeps, "store" | "clock" | "processes">,
  records: RunRecord[],
): Promise<number> {
  let changed = 0;
  for (const record of records) {
    if (!ACTIVE_STATUSES.has(record.status)) continue;
    const ownerAlive = deps.processes.isAlive(record.ownerPid);
    if (ownerAlive) continue;
    const at = deps.clock.now().toISOString();
    let reason = `the owning process (PID ${record.ownerPid}) is gone`;
    if (record.pausing === undefined) record.status = "interrupted";
    else {
      // A pause cut short by a restart still ends as paused, and never starts on its own.
      reason = `paused; ${reason}`;
      record.pause = { at, ...pausedAfterRestart(record.status) };
      record.status = "paused";
      delete record.pausing;
      delete record.pendingPermissions;
    }
    record.reason = reason;
    await deps.store.save(record);
    await deps.store.appendEvent({
      runId: record.id,
      at,
      type: "status",
      status: record.status,
      reason,
    });
    changed += 1;
    // The owner died without stopping its agent, which nothing else can talk to now. Stop it
    // here, on the next start, when it is proven to be this run's; otherwise Heartbeat reports it.
    await stopLeftoverAgent(deps, record, Date.parse(at)).catch(() => undefined);
  }
  return changed;
}

export async function listRuns(deps: CommandDeps): Promise<ListedRun[]> {
  const records = await deps.store.list();
  await markInterrupted(deps, records);
  return Promise.all(
    records.map(async (record) => {
      const agentAlive =
        record.agentPid !== undefined &&
        !ACTIVE_STATUSES.has(record.status) &&
        (await recordedAgentAlive(deps.processes, record));
      const listed: ListedRun = { record, agentAlive };
      if (agentAlive) {
        const line = await deps.processes.commandLine(record.agentPid as number);
        if (line !== undefined) listed.agentCommandLine = line;
      }
      return listed;
    }),
  );
}

async function readRun(deps: CommandDeps, id: string): Promise<RunRecord> {
  assertRunId(id);
  const record = await deps.store.read(id);
  await markInterrupted(deps, [record]);
  return record;
}

export type PreparedDiff = DiffTarget;

/** Reconciles lifecycle state before an expensive, independently cancellable read. */
export async function prepareDiff(deps: CommandDeps, id: string): Promise<PreparedDiff> {
  const record = await readRun(deps, id);
  try {
    return diffTarget(record);
  } catch (error) {
    if (error instanceof WorkspaceError) throw new RefusedError(error.message);
    throw error;
  }
}

export function executeDiff(git: Git, target: PreparedDiff, signal?: AbortSignal): Promise<string> {
  return diff(git, target, signal);
}

export interface DiscardResult {
  discarded: boolean;
  files: ChangedFile[];
  record: RunRecord;
}

/** Removes a run's worktree and branch after `confirm` approves the files that will be lost. */
export async function discardRun(
  deps: CommandDeps,
  repoDir: string,
  id: string,
  confirm: (files: readonly ChangedFile[], record: RunRecord) => Promise<boolean>,
): Promise<DiscardResult> {
  const record = await readRun(deps, id);
  if (record.discardedAt !== undefined) throw new RefusedError(`run ${id} was already discarded`);
  if (record.base === null || record.branch === null) {
    throw new RefusedError(
      `run ${id} ran directly in ${record.worktree} without a worktree; there is no worktree or branch to discard`,
    );
  }
  const { base, branch } = record;
  if (ACTIVE_STATUSES.has(record.status)) {
    throw new RefusedError(`run ${id} is ${record.status}; finish or cancel it before discarding`);
  }
  if (await recordedAgentAlive(deps.processes, record)) {
    throw new RefusedError(
      `the agent for run ${id} may still be running (process group ${record.agentPid}); stop it from its owning desktop session or System → Services first`,
    );
  }
  const files = await deps.git.changedFiles(record.worktree, base).catch(() => []);
  if (!(await confirm(files, record))) return { discarded: false, files, record };
  await deps.git.removeWorktree(repoDir, record.worktree, branch);
  record.discardedAt = deps.clock.now().toISOString();
  await deps.store.save(record);
  return { discarded: true, files, record };
}

export interface StopResult {
  stopped: boolean;
  pid?: number;
  message: string;
}

const STOP_GRACE_MS = 5_000;
const POLL_MS = 50;

/** Kills the leftover agent of an ended run, after confirming the group is still the run's. */
export async function stopRun(deps: CommandDeps, id: string): Promise<StopResult> {
  const record = await readRun(deps, id);
  if (ACTIVE_STATUSES.has(record.status)) {
    throw new RefusedError(
      `run ${id} is ${record.status} and owned by a live process (PID ${record.ownerPid}); stop it from there`,
    );
  }
  return stopLeftoverAgent(deps, record, await endedAt(deps.store, record));
}

/** When an ended run ended: its end time, or else when it was last given an ended status. */
async function endedAt(store: RecordStore, record: RunRecord): Promise<number | undefined> {
  if (record.endedAt !== undefined) return Date.parse(record.endedAt);
  // An interrupted run keeps no end time; the status event that interrupted it has one.
  const events = await store.readEvents(record.id).catch(() => []);
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event?.type === "status" && !ACTIVE_STATUSES.has(event.status)) return Date.parse(event.at);
  }
  return undefined;
}

/**
 * How soon after a run was created its agent may have started for the leader alone to prove,
 * by working directory and start time, that a group is the run's. Creating the worktree and
 * starting the agent take seconds; a minute covers a slow start. An agent started later (a
 * queued run, a recovery) fails closed here and is left for the user.
 */
const LEADER_START_WINDOW_MS = 60_000;

/**
 * Stops the agent group an ended run left behind, once it is proven to be the run's:
 * - The leader is alive and its command line was recorded: the live command line must match it.
 *   A different one is a stranger that reused the identifier, and is never stopped, whatever
 *   its working directory or start time.
 * - The leader is gone but the group is alive: a member of the group that works in the run's
 *   worktree and started while the run was live. A process ID is never reused while a group of
 *   that ID exists, so such a member ties the whole group to the run.
 * - The leader is alive but its command line was never recorded: the leader itself must work in
 *   the run's worktree and have started within {@link LEADER_START_WINDOW_MS} of the run. A later
 *   child is not enough, because a reused leader's children are strangers too.
 * Without a proof the group is left alone.
 */
async function stopLeftoverAgent(
  deps: Pick<CommandDeps, "clock" | "processes">,
  record: RunRecord,
  ended: number | undefined,
): Promise<StopResult> {
  const { id } = record;
  if (record.agentIdentity || record.ownerIdentity)
    throw new RefusedError(
      "Historical native process identities cannot authorize process termination",
    );
  const pid = record.agentPid;
  if (pid === undefined || !(await recordedAgentAlive(deps.processes, record))) {
    return { stopped: false, message: `no agent process is running for run ${id}` };
  }
  const live = await deps.processes.commandLine(pid);
  // A reported command line proves the leader exists, even where probing it is refused.
  const leaderAlive = live !== undefined || deps.processes.isAlive(pid);
  const refuse = (why: string) =>
    new RefusedError(
      `cannot confirm that process ${pid} is the agent started for run ${id}; not stopping it` +
        `\n  recorded: ${record.agentCommandLine ?? "(unknown)"}\n  live:     ${live ?? (leaderAlive ? "(unknown)" : "(process group leader is gone)")}` +
        `\n  ${why}`,
    );
  if (leaderAlive && record.agentCommandLine !== undefined) {
    if (live !== record.agentCommandLine)
      throw refuse("the leader's command line differs from the one recorded");
  } else {
    const started = Date.parse(record.startedAt);
    if (Number.isNaN(started)) throw refuse("the run's start time is unreadable");
    const claim = leaderAlive
      ? {
          directory: record.worktree,
          startedFrom: started,
          startedUntil: started + LEADER_START_WINDOW_MS,
          pid,
        }
      : {
          directory: record.worktree,
          startedFrom: started,
          ...(ended === undefined || Number.isNaN(ended) ? {} : { startedUntil: ended }),
        };
    if ((await deps.processes.claimingMember(pid, claim)) === undefined)
      throw refuse(
        leaderAlive
          ? `the leader does not work in ${record.worktree} or did not start with the run`
          : `no process in the group works in ${record.worktree} and started while the run was live`,
      );
  }
  deps.processes.stopGroup(pid, false);
  for (
    let waited = 0;
    deps.processes.groupAlive(pid) && waited < STOP_GRACE_MS;
    waited += POLL_MS
  ) {
    await sleep(deps.clock, POLL_MS);
  }
  if (deps.processes.groupAlive(pid)) deps.processes.stopGroup(pid, true);
  return { stopped: true, pid, message: `stopped the agent for run ${id} (process group ${pid})` };
}
