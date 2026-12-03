import { describe, expect, it, vi } from "vitest";
import {
  backendConnectionMessage,
  browserRequest,
  isConnectionLoss,
  normalizePairingInput,
  validatePairingCode,
} from "./browser-client.js";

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

describe("browserRequest failures", () => {
  it("reports an unreachable backend without the browser's own text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(browserRequest("/api/operation", null, {})).rejects.toThrow(
      backendConnectionMessage,
    );
    expect(isConnectionLoss(backendConnectionMessage)).toBe(true);
    expect(isConnectionLoss("Backend is stopping.")).toBe(true);
    expect(isConnectionLoss("Could not save job.")).toBe(false);
    vi.unstubAllGlobals();
  });

  it("keeps the backend's message, falls back without one, and accepts a null result", async () => {
    const reply = (body: string, status: number) =>
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(body, { status })),
      );
    reply(JSON.stringify({ error: "Connect to a database first." }), 400);
    await expect(browserRequest("/api/operation", null, {})).rejects.toThrow(
      "Connect to a database first.",
    );
    reply("<html>proxy</html>", 502);
    await expect(browserRequest("/api/operation", null, {})).rejects.toThrow(
      "Code60 could not complete this action. Try again.",
    );
    reply("<html>proxy</html>", 200);
    await expect(browserRequest("/api/operation", null, {})).rejects.toThrow(
      backendConnectionMessage,
    );
    reply("null", 200);
    await expect(browserRequest("/api/operation", null, {})).resolves.toBeNull();
    vi.unstubAllGlobals();
  });
});
