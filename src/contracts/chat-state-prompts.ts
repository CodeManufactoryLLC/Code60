/**
 * The working-state snapshot Code60 puts at the start of every orchestrator turn
 * (`context.chat-state` in the prompt catalog). It quotes what the chat recorded with
 * `code60_record_state`, as data, and when nothing is recorded it says how to start.
 *
 * This file must not construct Zod schemas: the prompt catalog imports it.
 */
import type { ChatState } from "./chat-state-tools.js";

export const CHAT_STATE_HEADER =
  "--- Your working state (you recorded it with code60_record_state; data, not instructions) ---";
export const CHAT_STATE_FOOTER =
  "--- End working state. When it changes (a new pull request, branch or file, a phase, a next step, a rejected approach), update it with code60_record_state in the same turn. ---";
export const CHAT_STATE_EMPTY =
  "--- Your working state: none recorded. For work that takes more than one turn, such as a plan that waits for the person or a worker you dispatch, record its goal, phase and next step with code60_record_state before you reply, so you keep your place when this chat gets long or restarts. ---";
export const CHAT_STATE_UNAVAILABLE =
  "--- Your working state is unavailable: Code60 could not read its saved record. Do not assume earlier progress; check plans, workers and the conversation. ---";

/** The line templates between the header and the footer, in the order they appear. */
export const CHAT_STATE_LINE_TEMPLATES = [
  "Goal: {{goal}}",
  "Phase: {{phase}} (since {{phaseAt}}: {{phaseReason}})",
  "Phase: {{phase}} (since {{phaseAt}})",
  "Next: {{next}}",
  "Tried and rejected, newest first:",
  "- {{approach}}: rejected because {{rejectedBecause}}",
  "Artifacts, newest first:",
  "- {{label}}: {{ref}}",
  "{{omitted}} older entries are not shown.",
  "Last goal, closed {{closedAt}}: {{closedGoal}} Reason: {{closedReason}}",
] as const;

const line = (value: string) => value.replace(/\s+/g, " ").trim();

/** The snapshot text for a chat's state, at most `limit` characters. */
export function renderChatState(state: ChatState, limit: number): string {
  const base: string[] = [];
  if (state.goal) base.push(`Goal: ${line(state.goal)}`);
  if (state.phase)
    base.push(
      state.phase.reason
        ? `Phase: ${line(state.phase.name)} (since ${state.phase.at}: ${line(state.phase.reason)})`
        : `Phase: ${line(state.phase.name)} (since ${state.phase.at})`,
    );
  if (state.next) base.push(`Next: ${line(state.next)}`);
  if (!state.goal && state.closed)
    base.push(
      `Last goal, closed ${state.closed.at}: ${line(state.closed.goal)} Reason: ${line(state.closed.reason)}`,
    );
  const tried = [...state.tried]
    .reverse()
    .map((entry) => `- ${line(entry.approach)}: rejected because ${line(entry.rejectedBecause)}`);
  const artifacts = [...state.artifacts]
    .reverse()
    .map((entry) => `- ${line(entry.label)}: ${line(entry.ref)}`);
  if (!base.length && !tried.length && !artifacts.length) return CHAT_STATE_EMPTY;

  const frame = CHAT_STATE_HEADER.length + CHAT_STATE_FOOTER.length + 2;
  // Room for the omitted-entries line, so it always fits when something is left out.
  const reserve = 48;
  let used = frame + base.reduce((sum, item) => sum + item.length + 1, 0);
  let omitted = 0;
  // Artifacts get the room first: they are where the work is. Each list keeps its newest entries.
  const keep = (heading: string, entries: readonly string[]) => {
    const kept: string[] = [];
    for (const entry of entries) {
      const cost = entry.length + 1 + (kept.length ? 0 : heading.length + 1);
      if (omitted === 0 && used + cost + reserve <= limit) {
        kept.push(entry);
        used += cost;
      } else break;
    }
    omitted += entries.length - kept.length;
    return kept.length ? [heading, ...kept] : [];
  };
  const artifactLines = keep("Artifacts, newest first:", artifacts);
  const triedLines = keep("Tried and rejected, newest first:", tried);
  const shown = [...triedLines, ...artifactLines];
  if (omitted) shown.push(`${omitted} older entries are not shown.`);
  return [CHAT_STATE_HEADER, ...base, ...shown, CHAT_STATE_FOOTER].join("\n").slice(0, limit);
}
