import { HANDOFF_PROMPT_LIMIT } from "../core/index.js";
import { providerDisplayName } from "./provider-catalog.js";

export interface ActiveWorkerSummary {
  id: string;
  provider: string;
  label?: string;
  status: string;
  target?: string;
}

const TRUNCATION_SUFFIX = "\n\n[Handoff context truncated to fit the recovery limit.]";

/** Combines a bounded conversation handoff summary with any active workers transferred to the new provider. */
export function formatProviderHandoffSummary(
  baseSummary: string,
  activeWorkers: readonly ActiveWorkerSummary[] = [],
  limit = HANDOFF_PROMPT_LIMIT,
): string {
  const safeLimit = Math.max(256, Math.floor(limit));
  const workerBlock = activeWorkers.length
    ? [
        "",
        "Active background workers still running (ownership has transferred to you; their completion updates will arrive automatically):",
        ...activeWorkers.map(
          (worker) =>
            `- ${worker.id} (${worker.provider}${worker.label ? `, ${worker.label}` : ""}${worker.target ? `, ${worker.target}` : ""}): ${worker.status}`,
        ),
      ].join("\n")
    : "";
  const trimmedBase = baseSummary.trim();
  if (!workerBlock) {
    if (trimmedBase.length <= safeLimit) return trimmedBase;
    return `${trimmedBase.slice(0, safeLimit - TRUNCATION_SUFFIX.length)}${TRUNCATION_SUFFIX}`;
  }
  const combined = trimmedBase ? `${trimmedBase}${workerBlock}` : workerBlock.trimStart();
  if (combined.length <= safeLimit) return combined;
  const availableForBase = safeLimit - workerBlock.length - TRUNCATION_SUFFIX.length;
  if (availableForBase > 64 && trimmedBase) {
    return `${trimmedBase.slice(0, availableForBase)}${TRUNCATION_SUFFIX}${workerBlock}`;
  }
  return `${combined.slice(0, safeLimit - TRUNCATION_SUFFIX.length)}${TRUNCATION_SUFFIX}`;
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
