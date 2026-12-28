import { useState } from "react";
import type { ActivityState } from "../bridge/index.js";
import { spotlightAttributes } from "./agent-activity.js";
import { durationText, type LiveStatus } from "./chat-presentation.js";
import { Icon, type IconName } from "./icons.js";
import { useTicker } from "./ticker.js";

/** Presentation is local: the MCP vocabulary never contains these choices. */
const visuals: Partial<Record<ActivityState, IconName>> = {
  searching: "search",
  reading: "document",
  writing: "chat",
  responding: "chat",
  editing: "document",
  summarizing: "document",
  comparing: "compare",
  analyzing: "view",
  planning: "branch",
  delegating: "branch",
  dispatching: "branch",
  communicating: "chat",
  sending: "chat",
  receiving: "chat",
  uploading: "arrow--up",
  downloading: "arrow--down",
  retrieving: "arrow--down",
  executing: "terminal",
  testing: "terminal",
  verifying: "view",
  deleting: "trash-can",
  moving: "folder",
  waiting_for_workers: "time",
  waiting_for_approval: "pause",
  stopping: "stop",
  connecting: "renew",
  preparing: "time",
};
export function activityIcon(state: ActivityState): IconName {
  return visuals[state] ?? "information";
}

/** Time in this displayed activity; the parent keys it by state. */
function ActivityTimer({ visible }: { visible: boolean }) {
  const [startedAt] = useState(Date.now);
  const now = useTicker(visible, 1000);
  return (
    <span
      className="chat-status-timer"
      role="timer"
      aria-live="off"
      aria-label="Time in current activity"
    >
      {durationText(Math.max(0, now - startedAt))}
    </span>
  );
}

/**
 * The single live status of a conversation. It is always the last transcript row,
 * keeps one height, and replaces its label in place. While the conversation works, the label
 * carries the spotlight; it is the row's one live region, and the spotlight is paint only, so the
 * label is announced when its words change and not while the spotlight repeats.
 */
export function ChatStatusRow({
  status,
  visible = true,
}: {
  status: LiveStatus;
  visible?: boolean;
}) {
  const stopping = status.state === "stopping";
  return (
    <div
      className="chat-status"
      data-activity={status.state}
      data-tooltip={status.detail}
      aria-description={status.detail}
      data-animate={visible}
    >
      <span className="chat-status-visual" aria-hidden="true">
        <Icon name={activityIcon(status.state)} />
      </span>
      <span
        className="chat-status-label"
        {...spotlightAttributes(status.active && !stopping ? "own" : undefined)}
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {status.label}
        {status.active ? "..." : ""}
      </span>
      {status.active && <ActivityTimer key={status.state} visible={visible} />}
    </div>
  );
}
