import { Bot } from "@carbon/icons-react";
import type { AgentHandle, DesktopRun, OrchestrationChat } from "../bridge/index.js";
import { isAtWork, spotlightAttributes } from "./agent-activity.js";
import { Button } from "./carbon/button.js";
import { workerLabel } from "./chats.js";
import { handleIconUrl } from "./handle-icon.js";

export interface SubagentItem {
  id: string;
  label: string;
  handle?: AgentHandle | undefined;
  working: boolean;
  waiting: boolean;
  detail?: string | undefined;
}

function statusDetail(status: string, waiting: boolean, working: boolean): string | undefined {
  if (waiting) return "Needs you";
  if (working) return "Working";
  switch (status) {
    case "finished":
      return "Finished";
    case "failed":
      return "Failed";
    case "cancelled":
    case "interrupted":
      return "Stopped";
    case "timed_out":
      return "Timed out";
    case "paused":
      return "Paused";
    default:
      return undefined;
  }
}

/**
 * Returns the current subagents dispatched by `chat`, preserving the chat's dispatch order and
 * falling back to Relay conversation ownership for Relay / Custom Assistant / Side Chat workers.
 */
export function subagentsForChat(
  chat: OrchestrationChat | undefined,
  runs: readonly DesktopRun[],
  chats: readonly OrchestrationChat[],
): SubagentItem[] {
  if (!chat) return [];
  const byId = new Map(runs.map((run) => [run.record.id, run]));
  const retired = new Set(chat.retiredWorkers ?? []);
  const seen = new Set<string>();
  const matched: DesktopRun[] = [];

  for (const id of chat.workers ?? []) {
    if (seen.has(id) || retired.has(id)) continue;
    const run = byId.get(id);
    if (!run) continue;
    seen.add(id);
    matched.push(run);
  }

  if (chat.kind === "relay" && chat.conversationId) {
    for (const run of runs) {
      if (
        run.relay?.conversationId === chat.conversationId &&
        !seen.has(run.record.id) &&
        !retired.has(run.record.id)
      ) {
        seen.add(run.record.id);
        matched.push(run);
      }
    }
  }

  return matched.map((run) => {
    const id = run.record.id;
    const status = run.view?.status ?? run.record.status;
    const waiting = (run.view?.pending.length ?? 0) > 0;
    const working = !waiting && isAtWork(status);
    return {
      id,
      label: chat.workerLabels?.[id] || workerLabel(chats, run),
      ...(run.record.handle ? { handle: run.record.handle } : {}),
      working,
      waiting,
      detail: statusDetail(status, waiting, working),
    };
  });
}

/**
 * Sidecar tab listing the active agent's subagents; clicking any row opens its single-agent chat
 * in the modal dialog.
 */
export function SidecarSubagents({
  items,
  onOpen,
}: {
  items: readonly SubagentItem[];
  onOpen(runId: string, label: string): void;
}) {
  if (items.length === 0) {
    return <p className="file-panel-empty">No subagents yet.</p>;
  }
  return (
    <ul className="sidecar-subagents-list" aria-label="Subagents">
      {items.map((item) => {
        const icon = item.handle && handleIconUrl(item.handle);
        return (
          <li key={item.id} className="sidecar-subagents-row">
            {icon ? (
              <img
                className="sidecar-subagents-icon"
                src={icon}
                alt=""
                width={16}
                height={16}
                data-tooltip={item.handle?.name}
              />
            ) : (
              <Bot className="sidecar-subagents-icon" size={16} aria-hidden="true" />
            )}
            <Button
              className="small"
              title={item.label}
              onClick={() => onOpen(item.id, item.label)}
            >
              <span
                className="sidecar-subagents-name"
                {...spotlightAttributes(item.working ? "own" : undefined)}
              >
                {item.label}
              </span>
            </Button>
            {item.detail && <span className="sidecar-subagents-detail">{item.detail}</span>}
          </li>
        );
      })}
    </ul>
  );
}
