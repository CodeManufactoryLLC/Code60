import type { ReactNode } from "react";
import { type TurnTiming, timingText } from "./chat-presentation.js";
import { Icon, type IconName } from "./icons.js";
import { McpBadge } from "./mcp-badge.js";
import { SentMessage } from "./sent-message.js";
import { ToolStep } from "./tool-step.js";
import { type Block, scriptCallStatus } from "./transcript.js";

const toolIcons: Record<string, IconName> = {
  read: "document",
  edit: "edit",
  delete: "trash-can",
  move: "folder",
  search: "search",
  execute: "terminal",
  think: "view",
  fetch: "arrow--down",
};

function stepIcon(block: Block): IconName {
  if (block.type === "toolCall") return toolIcons[block.step?.kind ?? ""] ?? "task--tools";
  if (block.type === "permission") return "locked";
  if (block.type === "thought") return "view";
  if (block.type === "prompt") return "ai-agent";
  return "information";
}

const kinds: Partial<Record<Block["type"], string>> = {
  toolCall: "Tool",
  scriptCall: "Tool",
  permission: "Permission",
  thought: "Thinking",
  prompt: "Update",
  note: "Session",
};

export function stepsLabel(steps: number, timing: TurnTiming | undefined, now = Date.now()) {
  if (timing && !timing.active && (timing.end !== undefined || timing.outcome))
    return timingText(timing, now);
  return `${steps} step${steps === 1 ? "" : "s"}`;
}

/**
 * Everything the agent did in one turn, behind one quiet disclosure. Rows are plain
 * text with an icon: no frames, fills or speaker headings.
 */
export function ChatSteps({
  id,
  steps,
  timing,
  expanded,
  onToggle,
  target,
  avatar,
  trailing,
}: {
  id: string;
  steps: readonly Block[];
  timing?: TurnTiming | undefined;
  expanded: boolean;
  onToggle(): void;
  /** A search result to mark inside the list. */
  target?: number | undefined;
  /** Optional agent icon rendered at the leading edge of the Carbon byline row. */
  avatar?: ReactNode;
  /** Optional trailing controls (such as message age and Copy) on the signature byline row. */
  trailing?: ReactNode;
}) {
  const label = stepsLabel(steps.length, timing);
  if (!steps.length) {
    return avatar ? (
      <div className="chat-steps chat-agent-byline">
        {avatar}
        <p className="chat-steps-summary">{label}</p>
        {trailing}
      </div>
    ) : (
      <p className="chat-steps chat-steps-summary">{label}</p>
    );
  }
  const listId = `${id}-list`;
  const toggle = (
    <button
      type="button"
      className="chat-steps-toggle"
      id={id}
      aria-expanded={expanded}
      aria-controls={listId}
      onClick={onToggle}
    >
      <Icon name={expanded ? "chevron--down" : "chevron--right"} aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
  return (
    <div className="chat-steps">
      {avatar ? (
        <div className="chat-agent-byline">
          {avatar}
          {toggle}
          {trailing}
        </div>
      ) : (
        toggle
      )}
      {expanded && (
        <ol id={listId} className="chat-steps-list" aria-label="Activity details">
          {steps.map((step) => {
            const match = target === Number(step.key);
            return (
              <li
                key={step.key}
                className={`chat-step${match ? " search-match" : ""}`}
                data-type={step.type}
                data-event-index={step.key}
                tabIndex={match ? -1 : undefined}
              >
                <Icon name={stepIcon(step)} aria-hidden="true" />
                <span className="sr-only">{kinds[step.type] ?? "Session"}: </span>
                {step.step && step.calls?.length ? (
                  <div className="chat-step-text">
                    <span className="chat-step-title">{step.step.title}</span>
                    {step.step.meta && <span className="chat-step-meta">{step.step.meta}</span>}
                    <McpBadge mcp={step.mcp} />
                    <ol className="chat-step-calls" aria-label="Tool calls this script made">
                      {step.calls.map((call) => (
                        <li key={call.key} className="chat-step-call">
                          <span className="chat-step-title">{call.tool}</span>
                          <span className="chat-step-meta">{scriptCallStatus(call.status)}</span>
                          <McpBadge mcp={{ server: call.server }} />
                        </li>
                      ))}
                    </ol>
                  </div>
                ) : step.step && step.tool ? (
                  <ToolStep block={step} tool={step.tool} address={id + ":" + step.key} />
                ) : step.step ? (
                  <span className="chat-step-text">
                    <span className="chat-step-title">{step.step.title}</span>
                    {step.step.meta && <span className="chat-step-meta">{step.step.meta}</span>}
                    <McpBadge mcp={step.mcp} />
                  </span>
                ) : (
                  <span className="chat-step-text chat-step-prose">{step.text}</span>
                )}
                {step.type === "prompt" && step.message && <SentMessage message={step.message} />}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
