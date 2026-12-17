import {
  actorLabel,
  DEFAULT_PROMPT_TEMPLATES,
  HANDOFF_SENT_BY_TEMPLATE,
  renderAuthored,
  renderPrompt,
  SYSTEM,
} from "../contracts/index.js";
import type { RunEvent, RunRecord } from "./types.js";

export const HANDOFF_PROMPT_LIMIT = 12_000;

function latestToolCalls(events: readonly RunEvent[]): string[] {
  const calls = new Map<string, Extract<RunEvent, { type: "toolCall" }>>();
  for (const event of events) {
    if (event.type === "toolCall") calls.set(event.toolCallId, event);
  }
  return [...calls.values()].map(({ title, kind, status }) => `- ${title} (${kind}, ${status})`);
}

/** A prefix naming the sender of an earlier prompt, or nothing when the person sent it. */
function sentBy(event: Extract<RunEvent, { type: "prompt" }>): string {
  const from = event.message?.from;
  const sender =
    from && from.kind !== "person"
      ? actorLabel(from)
      : event.origin === "automatic"
        ? actorLabel(SYSTEM)
        : undefined;
  return sender === undefined ? "" : HANDOFF_SENT_BY_TEMPLATE.replace("{{sender}}", () => sender);
}

const list = (lines: readonly string[]) => (lines.length ? lines.join("\n") : "(none)");

/** Builds a deterministic, bounded handoff from saved run events without invoking an agent. */
export function buildHandoffPrompt(
  record: RunRecord,
  events: readonly RunEvent[],
  template: string = DEFAULT_PROMPT_TEMPLATES["handoff.summary"],
  limit = HANDOFF_PROMPT_LIMIT,
): string {
  // Each earlier prompt says who sent it when that was not the person, so an automatic update or
  // an orchestrator's instruction never reads as the person's own request.
  const prompts = events
    .filter((event): event is Extract<RunEvent, { type: "prompt" }> => event.type === "prompt")
    .map((event) => `${sentBy(event)}${event.text}`);
  if (prompts.length === 0 && record.firstPrompt !== "") prompts.push(record.firstPrompt);
  const messages = events
    .filter((event): event is Extract<RunEvent, { type: "message" }> => event.type === "message")
    .map((event) => event.text);

  const content = renderPrompt("handoff.summary", template, {
    status: record.status,
    turns: String(record.turns),
    agent: record.agent,
    branch: record.branch ?? "none",
    base: record.base ?? "none",
    worktree: record.worktree,
    reason: record.reason || "none",
    prompts: list(prompts.map((text) => `- ${text}`)),
    messages: messages.length
      ? renderAuthored("the agent whose session this replaces", messages.join("\n"))
      : "(none)",
    toolCalls: list(latestToolCalls(events)),
  });

  const safeLimit = Math.max(256, Math.floor(limit));
  if (content.length <= safeLimit) return content;
  const suffix = "\n\n[Handoff context truncated to fit the recovery limit.]";
  return `${content.slice(0, safeLimit - suffix.length)}${suffix}`;
}
