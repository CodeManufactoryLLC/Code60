/**
 * What an orchestrator is told about a worker that is still running but has stopped making
 * progress (`worker.stall-state` in the prompt catalog). It fills the `{{state}}` of one
 * `worker.update-item` line in the usual worker update, so it arrives the way every worker report
 * does, between the orchestrator's own turns.
 */

/** How long a worker may go before its orchestrator is told, in minutes. */
export const WORKER_STALL_MINUTES = {
  /** No event at all from a worker in the middle of a turn. */
  silent: 10,
  /** A permission request in a worker's turn that nobody has answered. */
  permission: 5,
} as const;

export type WorkerStallKind = keyof typeof WORKER_STALL_MINUTES;

export const WORKER_STALL_TEMPLATES = {
  silent:
    "still in turn {{turn}} with no activity for {{minutes}} minutes; it may be stuck, or running one long command. Read it before deciding; you can send it a message or cancel the turn",
  permission:
    "still in turn {{turn}}, waiting {{minutes}} minutes for a person to answer its permission request; only a person can answer it. Tell the person, or cancel the turn",
} as const satisfies Record<WorkerStallKind, string>;

/** The `{{state}}` text for a stalled worker. */
export function renderWorkerStallState(
  kind: WorkerStallKind,
  turn: number,
  minutes: number,
): string {
  return WORKER_STALL_TEMPLATES[kind]
    .replace("{{turn}}", String(turn))
    .replace("{{minutes}}", String(Math.floor(minutes)));
}
