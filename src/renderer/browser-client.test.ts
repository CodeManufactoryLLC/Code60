import { describe, expect, it } from "vitest";
import { normalizePairingInput, validatePairingCode } from "./browser-client.js";

describe("browser pairing code normalization and inline validation", () => {
  it("normalizes pasted LAN codes with spaces or dashes without truncating digits", () => {
    expect(normalizePairingInput(" 123 456 ", true)).toBe("123-456");
    expect(normalizePairingInput("123456", true)).toBe("123-456");
    expect(normalizePairingInput("123 - 456", true)).toBe("123-456");
    expect(validatePairingCode(" 123 456 ", true, true)).toBeNull();
  });

  it("validates invalid characters and incomplete LAN or local codes inline", () => {
    expect(validatePairingCode("123-45x", true, false)).toContain("6-digit");
    expect(validatePairingCode("123-45", true, false)).toBeNull();
    expect(validatePairingCode("123-45", true, true)).toContain("all 6 digits");
    expect(validatePairingCode("123-4567", true, false)).toContain("all 6 digits");
    expect(normalizePairingInput("  AABBccdd00112233  ", false)).toBe("aabbccdd00112233");
    expect(validatePairingCode("aabbccdd00112233", false, true)).toBeNull();
    expect(validatePairingCode("zzzz", false, false)).toContain("hexadecimal");
    expect(validatePairingCode("aabb", false, true)).toContain("16-character");
  });
});
