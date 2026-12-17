import { realpath } from "node:fs/promises";
import { type GroupMember, type HostPlatform, hostPlatform } from "../platform/index.js";
import type { RunRecord } from "./record-schemas.js";
import type { RecordStore } from "./records.js";
import { ACTIVE_STATUSES } from "./types.js";

/** What a run claims about its agent's processes: where they worked and when they started. */
interface GroupClaim {
  /** The run's worktree, or the directory it ran in. */
  directory: string;
  /** No process of the run started before this, in milliseconds since the epoch. */
  startedFrom: number;
  /** No process of the run started after this, when known. */
  startedUntil?: number;
  /** Only this process may prove the claim; any process of the group may when absent. */
  pid?: number;
}

/** Process checks used for leftover detection and `stop`. */
export interface Processes {
  isAlive(pid: number): boolean;
  /** Whether any process in the group still exists. */
  groupAlive(pgid: number): boolean;
  /** The command line the OS reports for `pid`, or undefined if it is gone. */
  commandLine(pid: number): Promise<string | undefined>;
  /**
   * A live process of the group that works in `claim.directory` (or below it) and started
   * within the claimed window: proof that the group is the run's even when its leader is gone.
   * Null when the group has no members to list or the system cannot say; undefined when its
   * members were listed and none proves the claim.
   */
  claimingMember(pgid: number, claim: GroupClaim): Promise<GroupMember | null | undefined>;
  /** Asks the agent's process group to stop, or forces it after the grace period. */
  stopGroup(pgid: number, force: boolean): void;
}

/** `ps` reports start times in whole seconds, and the run's clock is read separately. */
const START_SLACK_MS = 2_000;

export function createProcesses(host: HostPlatform = hostPlatform()): Processes {
  return {
    isAlive: (pid) => host.processExists(pid),
    groupAlive: (pgid) => host.processGroupExists(pgid),
    commandLine: (pid) => host.commandLine(pid),
    async claimingMember(pgid, claim) {
      const members = await host.processGroupMembers(pgid);
      if (members.length === 0) return null;
      // The system reports resolved paths; a worktree under a linked folder is spelled through it.
      const directory = host.pathKey(await realpath(claim.directory).catch(() => claim.directory));
      const inside = (path: string) => {
        const key = host.pathKey(path);
        if (key === directory) return true;
        if (!key.startsWith(directory)) return false;
        const rest = key.slice(directory.length);
        return /[\\/]$/.test(directory) || rest.startsWith("/") || rest.startsWith("\\");
      };
      return members.find(
        (member) =>
          (claim.pid === undefined || member.pid === claim.pid) &&
          member.workingDirectory !== undefined &&
          member.startedAt !== undefined &&
          inside(member.workingDirectory) &&
          member.startedAt >= claim.startedFrom - START_SLACK_MS &&
          (claim.startedUntil === undefined ||
            member.startedAt <= claim.startedUntil + START_SLACK_MS),
      );
    },
    stopGroup: (pgid, force) => host.stopProcessGroup(pgid, force),
  };
}

/**
 * How soon after a run was created its agent may have started for the leader alone to prove,
 * by working directory and start time, that a group is the run's. Creating the worktree and
 * starting the agent take seconds; a minute covers a slow start. An agent started later (a
 * queued run, a recovery) fails closed here and is left for the user.
 */
export const LEADER_START_WINDOW_MS = 60_000;

/**
 * Whether a run's recorded agent process group is the run's:
 * - `none`: no ID was recorded, or no group with it exists.
 * - `owned`: the group is proven to be the run's.
 * - `stranger`: another program reused the ID; the proof was read and failed.
 * - `unknown`: the group exists but the system cannot say whose it is.
 */
export type AgentOwnership = "none" | "owned" | "stranger" | "unknown";

/** The run record fields the ownership check reads. */
export type AgentOwnershipRecord = Partial<
  Pick<
    RunRecord,
    "agentPid" | "agentCommandLine" | "agentIdentity" | "ownerIdentity" | "startedAt" | "worktree"
  >
>;

/** The ownership of a recorded group, with what was read to decide it. */
export interface AgentOwnershipCheck {
  ownership: AgentOwnership;
  /** The leader's live command line, when it was read. */
  live?: string;
  /** The group leader still exists. */
  leaderAlive: boolean;
  /** Why the group is a stranger or unknown. */
  reason?: string;
}

export const HISTORICAL_IDENTITY_REASON =
  "Historical native process identities cannot authorize process termination";

/**
 * Decides whether the group a run recorded is still the run's:
 * - The leader is alive and its command line was recorded: the live command line must match it.
 *   A different one is a stranger that reused the identifier, whatever its working directory
 *   or start time.
 * - The leader is gone but the group is alive: a member of the group that works in the run's
 *   worktree and started while the run was live (before `endedMs`, when known). A process ID is
 *   never reused while a group of that ID exists, so such a member ties the whole group to the run.
 * - The leader is alive but its command line was never recorded: the leader itself must work in
 *   the run's worktree and have started within {@link LEADER_START_WINDOW_MS} of the run. A later
 *   child is not enough, because a reused leader's children are strangers too.
 * Anything the system cannot read is `unknown`, never `stranger`.
 */
export async function checkAgentOwnership(
  processes: Processes,
  record: AgentOwnershipRecord,
  endedMs?: number,
): Promise<AgentOwnershipCheck> {
  const pid = record.agentPid;
  if (pid === undefined || !processes.groupAlive(pid))
    return { ownership: "none", leaderAlive: false };
  if (record.agentIdentity || record.ownerIdentity)
    return { ownership: "unknown", leaderAlive: false, reason: HISTORICAL_IDENTITY_REASON };
  const live = await processes.commandLine(pid);
  // A reported command line proves the leader exists, even where probing it is refused.
  const leaderAlive = live !== undefined || processes.isAlive(pid);
  const read = { leaderAlive, ...(live === undefined ? {} : { live }) };
  if (leaderAlive && record.agentCommandLine !== undefined) {
    if (live === record.agentCommandLine) return { ownership: "owned", ...read };
    return {
      ownership: live === undefined ? "unknown" : "stranger",
      ...read,
      reason: "the leader's command line differs from the one recorded",
    };
  }
  const started = record.startedAt === undefined ? Number.NaN : Date.parse(record.startedAt);
  if (Number.isNaN(started) || record.worktree === undefined)
    return { ownership: "unknown", ...read, reason: "the run's start time is unreadable" };
  const claim: GroupClaim = leaderAlive
    ? {
        directory: record.worktree,
        startedFrom: started,
        startedUntil: started + LEADER_START_WINDOW_MS,
        pid,
      }
    : {
        directory: record.worktree,
        startedFrom: started,
        ...(endedMs === undefined || Number.isNaN(endedMs) ? {} : { startedUntil: endedMs }),
      };
  const member = await processes.claimingMember(pid, claim);
  if (member) return { ownership: "owned", ...read };
  return {
    ownership: member === null ? "unknown" : "stranger",
    ...read,
    reason: leaderAlive
      ? `the leader does not work in ${record.worktree} or did not start with the run`
      : `no process in the group works in ${record.worktree} and started while the run was live`,
  };
}

/** Whether a run's recorded agent process group belongs to that run; see {@link checkAgentOwnership}. */
export async function recordedAgentOwnership(
  processes: Processes,
  record: AgentOwnershipRecord,
  endedMs?: number,
): Promise<AgentOwnership> {
  return (await checkAgentOwnership(processes, record, endedMs)).ownership;
}

/** When a run ended, from its record alone: its end time, or undefined when none was recorded. */
export function recordedEndedMs(record: Pick<Partial<RunRecord>, "endedAt">): number | undefined {
  if (record.endedAt === undefined) return undefined;
  const ended = Date.parse(record.endedAt);
  return Number.isNaN(ended) ? undefined : ended;
}

/**
 * When an ended run ended: its recorded end time, or else when it was last given an ended status.
 * Undefined for a run that is still active or whose end cannot be read. Every ownership decision
 * about an ended run uses this, so `stop`, Heartbeat and the alive check agree.
 */
export async function runEndedMs(
  store: Pick<RecordStore, "readEvents">,
  record: Pick<RunRecord, "id" | "status" | "endedAt">,
): Promise<number | undefined> {
  if (ACTIVE_STATUSES.has(record.status)) return undefined;
  if (record.endedAt !== undefined) return recordedEndedMs(record);
  // An interrupted run keeps no end time; the status event that interrupted it has one.
  const events = await store.readEvents(record.id).catch(() => []);
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event?.type === "status" && !ACTIVE_STATUSES.has(event.status)) {
      const ended = Date.parse(event.at);
      return Number.isNaN(ended) ? undefined : ended;
    }
  }
  return undefined;
}

/**
 * Whether a run's recorded agent may still be running: its group is the run's, or it exists and
 * cannot be told apart. A stranger that reused the ID counts as gone. It takes the whole run
 * record and its store, so it decides with the same fields and end time as `stop`.
 */
export async function recordedAgentAlive(
  processes: Processes,
  store: Pick<RecordStore, "readEvents">,
  record: RunRecord,
): Promise<boolean> {
  const ended = await runEndedMs(store, record);
  const ownership = await recordedAgentOwnership(processes, record, ended);
  return ownership === "owned" || ownership === "unknown";
}
