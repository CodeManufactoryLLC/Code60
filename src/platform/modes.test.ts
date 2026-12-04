import { describe, expect, it } from "vitest";
import { hasSpecialBits } from "./modes.js";

describe("hasSpecialBits", () => {
  it("finds set-user, set-group and sticky bits, and nothing else", () => {
    for (const mode of [0o4755, 0o2755, 0o1777, 0o104600]) expect(hasSpecialBits(mode)).toBe(true);
    for (const mode of [0o600, 0o777, 0o100666, 0n]) expect(hasSpecialBits(mode)).toBe(false);
    expect(hasSpecialBits(0o4000n)).toBe(true);
  });
});
