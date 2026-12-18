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

/** Marks where a handoff left out its oldest entries to fit its limit. */
export const HANDOFF_OMITTED = "[Earlier entries omitted to fit the handoff limit.]";
const TRUNCATED = "\n\n[Handoff context truncated to fit the recovery limit.]";

/** The last `size` UTF-16 units of `text`, never starting inside a surrogate pair. */
export function keepEnd(text: string, size: number): string {
  if (size <= 0) return "";
  const end = text.slice(-size);
  return /^[\uDC00-\uDFFF]/.test(end) ? end.slice(1) : end;
}

/**
 * The newest entries that fit in `budget` characters, joined by newlines, oldest first. When any
 * are left out, {@link HANDOFF_OMITTED} comes first; a newest entry too long on its own keeps its
 * end.
 */
function newest(entries: readonly string[], budget: number): string[] {
  const kept: string[] = [];
  let used = 0;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index] ?? "";
    const room =
      budget - used - (kept.length ? 1 : 0) - (index > 0 ? HANDOFF_OMITTED.length + 1 : 0);
    if (entry.length <= room) {
      kept.unshift(entry);
      used += entry.length + (kept.length > 1 ? 1 : 0);
      continue;
    }
    if (kept.length === 0) {
      const tail = budget - HANDOFF_OMITTED.length - 1;
      if (tail > 0) kept.unshift(keepEnd(entry, tail));
    }
    return [HANDOFF_OMITTED, ...kept];
  }
  return kept;
}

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

  const promptLines = prompts.map((text) => `- ${text}`);
  const toolCalls = latestToolCalls(events);
  const render = (sent: readonly string[], said: readonly string[], used: readonly string[]) =>
    renderPrompt("handoff.summary", template, {
      status: record.status,
      turns: String(record.turns),
      agent: record.agent,
      branch: record.branch ?? "none",
      base: record.base ?? "none",
      worktree: record.worktree,
      reason: record.reason || "none",
      prompts: list(sent),
      messages: said.length
        ? renderAuthored("the agent whose session this replaces", said.join("\n"))
        : "(none)",
      toolCalls: list(used),
    });

  const safeLimit = Math.max(256, Math.floor(limit));
  const content = render(promptLines, messages, toolCalls);
  if (content.length <= safeLimit) return content;
  // Over the limit, each list keeps its newest entries: the newest prompts and messages say where
  // the work stands, and the run state above them always stays.
  const room = safeLimit - render([], [""], []).length;
  if (room > 0) {
    const used = newest(toolCalls, Math.floor(room / 5));
    const usedSize = used.join("\n").length;
    let sent = newest(promptLines, Math.floor((room - usedSize) / 2));
    const said = newest(messages, room - usedSize - sent.join("\n").length);
    sent = newest(promptLines, room - usedSize - said.join("\n").length);
    const bounded = render(sent, said, used);
    if (bounded.length <= safeLimit) return bounded;
  }
  return `${content.slice(0, safeLimit - TRUNCATED.length)}${TRUNCATED}`;
}
