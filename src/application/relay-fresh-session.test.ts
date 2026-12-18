import { describe, expect, it } from "vitest";
import {
  freshSessionNote,
  needsFreshSession,
  RELAY_FRESH_SESSION_TOKENS,
  relayFreshSessionLimit,
} from "./relay-fresh-session.js";

describe("Relay's fresh-session limit", () => {
  it("is 200,000 tokens, or half the window when that is smaller", () => {
    expect(relayFreshSessionLimit(1_000_000)).toBe(RELAY_FRESH_SESSION_TOKENS);
    expect(relayFreshSessionLimit(200_000)).toBe(100_000);
    expect(relayFreshSessionLimit(128_001)).toBe(64_000);
  });

  it("falls back to the token limit when the window is not reported", () => {
    for (const size of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(relayFreshSessionLimit(size)).toBe(RELAY_FRESH_SESSION_TOKENS);
  });

  it("replaces a session only once it reaches the limit", () => {
    expect(needsFreshSession(undefined)).toBe(false);
    expect(needsFreshSession({ used: 199_999, size: 1_000_000 })).toBe(false);
    expect(needsFreshSession({ used: 200_000, size: 1_000_000 })).toBe(true);
    expect(needsFreshSession({ used: 100_000, size: 200_000 })).toBe(true);
    expect(needsFreshSession({ used: 250_000, size: 0 })).toBe(true);
    expect(needsFreshSession({ used: Number.NaN, size: 0 })).toBe(false);
  });

  it("tells the person why and what carries over", () => {
    expect(freshSessionNote(412_345.4)).toBe(
      "Started a fresh Relay session: the conversation reached 412,345 tokens. Relay keeps its working state, and your next request carries the recent conversation.",
    );
  });
});
