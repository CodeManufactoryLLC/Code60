import { describe, expect, it } from "vitest";
import { keyNotice } from "../scripts/eval-support.mjs";

const HAIKU = "openrouter/anthropic/claude-haiku-5.5";

describe("keyNotice", () => {
  it("names the shell environment or the saved key and lets the run go on", () => {
    expect(keyNotice("environment", HAIKU)).toEqual({
      line: "OpenRouter key: OPENROUTER_API_KEY in this shell.",
      fatal: false,
    });
    const saved = keyNotice("configured", HAIKU);
    expect(saved.line).toContain("Providers page");
    expect(saved.fatal).toBe(false);
  });

  it("stops a run that asks for an OpenRouter model when no key can be read", () => {
    for (const [source, words] of [
      ["missing", "Enter one on Code60's Providers page"],
      ["locked", "keychain is locked"],
      ["unavailable", "no system keychain can be used here"],
    ]) {
      const notice = keyNotice(source, HAIKU);
      expect(notice.line).toContain(words);
      expect(notice.line).toContain("OPENROUTER_API_KEY");
      expect(notice.fatal).toBe(true);
    }
  });

  it("lets a run without a key go on when no OpenRouter model was asked for", () => {
    // The agent may be signed in through its own settings; the first call shows whether it is.
    expect(keyNotice("missing", undefined).fatal).toBe(false);
    expect(keyNotice("missing", "openai/gpt-5").fatal).toBe(false);
  });

  it("treats a status it does not know as no usable keychain", () => {
    expect(keyNotice("toString", HAIKU)).toEqual(keyNotice("unavailable", HAIKU));
  });
});
