import { HANDOFF_PROMPT_LIMIT, keepEnd } from "../core/index.js";
import { providerDisplayName } from "./provider-catalog.js";

export interface ActiveWorkerSummary {
  id: string;
  provider: string;
  label?: string;
  status: string;
  target?: string;
}

/** Marks where a handoff summary left out its oldest text to fit its limit. */
const OMITTED = "[Earlier conversation omitted to fit the handoff limit.]\n";

/** The lines that hand active workers to the new provider, or nothing when none run. */
export function activeWorkersBlock(activeWorkers: readonly ActiveWorkerSummary[]): string {
  return activeWorkers.length
    ? [
        "",
        "Active background workers still running (ownership has transferred to you; their completion updates will arrive automatically):",
        ...activeWorkers.map(
          (worker) =>
            `- ${worker.id} (${worker.provider}${worker.label ? `, ${worker.label}` : ""}${worker.target ? `, ${worker.target}` : ""}): ${worker.status}`,
        ),
      ].join("\n")
    : "";
}

/**
 * Combines a conversation handoff summary with any active workers transferred to the new
 * provider, within `limit` characters. A summary given as a function is built to fit beside the
 * workers, from the room left; one that still does not fit keeps its newest text, since that says
 * where the work stands.
 */
export function formatProviderHandoffSummary(
  baseSummary: string | ((room: number) => string),
  activeWorkers: readonly ActiveWorkerSummary[] = [],
  limit = HANDOFF_PROMPT_LIMIT,
): string {
  const safeLimit = Math.max(256, Math.floor(limit));
  const workerBlock = activeWorkersBlock(activeWorkers);
  const base =
    typeof baseSummary === "string"
      ? baseSummary
      : baseSummary(Math.max(256, safeLimit - workerBlock.length));
  const trimmedBase = base.trim();
  const combined = trimmedBase ? `${trimmedBase}${workerBlock}` : workerBlock.trimStart();
  if (combined.length <= safeLimit) return combined;
  const room = safeLimit - workerBlock.length - OMITTED.length;
  if (room > 64 && trimmedBase) return `${OMITTED}${keepEnd(trimmedBase, room)}${workerBlock}`;
  return `${OMITTED}${keepEnd(combined, safeLimit - OMITTED.length)}`;
}

export function formatProviderHandoffNote(
  fromProvider: string | undefined,
  toProvider: string,
  hasPriorTurns: boolean,
): string {
  const toName = providerDisplayName(toProvider);
  if (!fromProvider) {
    return hasPriorTurns ? `Handed off to ${toName}.` : `Switched provider to ${toName}.`;
  }
  const fromName = providerDisplayName(fromProvider);
  return hasPriorTurns
    ? `Handed off from ${fromName} to ${toName}.`
    : `Switched provider from ${fromName} to ${toName}.`;
}
