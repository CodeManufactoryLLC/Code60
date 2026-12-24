import { describe, expect, it } from "vitest";
import {
  asSentence,
  isSignInRequired,
  signInRequiredMessage,
  usageLimitMessage,
} from "./messages.js";

describe("asSentence", () => {
  it("closes a fragment with a period and leaves finished sentences alone", () => {
    expect(asSentence("  Set up the primary first ")).toBe("Set up the primary first.");
    expect(asSentence("Could not save.")).toBe("Could not save.");
    expect(asSentence("Really?")).toBe("Really?");
    expect(asSentence("Loading…")).toBe("Loading…");
    expect(asSentence('He said "stop."')).toBe('He said "stop."');
    expect(asSentence("Exited (code 1)")).toBe("Exited (code 1).");
    expect(asSentence("   ")).toBe("");
    expect(asSentence("the reply is empty")).toBe("The reply is empty.");
    expect(asSentence("agent exited")).toBe("Agent exited.");
    expect(asSentence("events.jsonl is missing")).toBe("events.jsonl is missing.");
    expect(asSentence("code60-agent stopped")).toBe("code60-agent stopped.");
  });
});

describe("sign-in messages", () => {
  it("names the provider in sentence case and says how to sign in", () => {
    expect(signInRequiredMessage("claude")).toBe(
      "Claude is not signed in. On the Providers page, choose Sign in again from its actions or add its key, then try again.",
    );
  });

  it("recognises the message even inside other text", () => {
    expect(isSignInRequired(`Agent start failed: ${signInRequiredMessage("codex")}`)).toBe(true);
    expect(isSignInRequired("Connection refused.")).toBe(false);
    expect(isSignInRequired(null)).toBe(false);
    expect(isSignInRequired(undefined)).toBe(false);
  });
});

describe("usage limit messages", () => {
  it("says when to try again and never reads as a sign-in problem", () => {
    expect(usageLimitMessage("kiro")).toBe(
      "Kiro has hit a usage limit. Try again when the limit resets, or use another provider.",
    );
    expect(usageLimitMessage("codex", "2:58 PM")).toBe(
      "Codex has hit a usage limit. Try again after 2:58 PM, or use another provider.",
    );
    expect(isSignInRequired(usageLimitMessage("kiro"))).toBe(false);
  });
});
