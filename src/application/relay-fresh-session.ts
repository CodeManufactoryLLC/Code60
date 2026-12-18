/**
 * When Relay starts a fresh session because its conversation grew too large.
 *
 * Every tool call in a turn rereads the whole context, so a long Relay conversation costs more on
 * every turn: in measured use, turns that started above 400,000 tokens reread about 2.4 million
 * cached tokens each. Past the limit, Relay ends its turn as usual and then opens a fresh session
 * on the same provider and model. Its working state (`code60_record_state`) is shown on every
 * turn, and its next human request carries the recent conversation, as after a reconnect.
 */

/** The most context a Relay session may reach before Relay starts a fresh one. */
export const RELAY_FRESH_SESSION_TOKENS = 200_000;
/** The share of the model's context window a session may use when that is the smaller limit. */
const RELAY_FRESH_SESSION_WINDOW_SHARE = 0.5;

/** The context size, in tokens, past which Relay starts a fresh session. */
export function relayFreshSessionLimit(windowSize: number | undefined): number {
  if (windowSize === undefined || !Number.isFinite(windowSize) || windowSize <= 0)
    return RELAY_FRESH_SESSION_TOKENS;
  return Math.min(
    RELAY_FRESH_SESSION_TOKENS,
    Math.floor(windowSize * RELAY_FRESH_SESSION_WINDOW_SHARE),
  );
}

/** Whether a session that reported this usage should be replaced before its next turn. */
export function needsFreshSession(usage: { used: number; size?: number } | undefined): boolean {
  return !!usage && Number.isFinite(usage.used) && usage.used >= relayFreshSessionLimit(usage.size);
}

/** The note shown in Relay's conversation when it starts a fresh session. */
export function freshSessionNote(used: number): string {
  return `Started a fresh Relay session: the conversation reached ${Math.round(used).toLocaleString("en-US")} tokens. Relay keeps its working state, and your next request carries the recent conversation.`;
}
