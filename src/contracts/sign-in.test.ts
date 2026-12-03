import { describe, expect, it } from "vitest";
import { isSignInRequired, signInRequiredMessage } from "./sign-in.js";

describe("sign-in messages", () => {
  it("names the provider in sentence case and says how to sign in", () => {
    expect(signInRequiredMessage("claude")).toBe(
      "Claude is not signed in. Sign in through its own command-line tool or add its key on the Providers page, then try again.",
    );
  });

  it("recognises the message even inside other text", () => {
    expect(isSignInRequired(`Agent start failed: ${signInRequiredMessage("codex")}`)).toBe(true);
    expect(isSignInRequired("Connection refused.")).toBe(false);
    expect(isSignInRequired(null)).toBe(false);
    expect(isSignInRequired(undefined)).toBe(false);
  });
});
