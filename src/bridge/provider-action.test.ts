import { expect, it } from "vitest";
import { parseProviderAction } from "./index.js";

it("accepts only a bounded provider identity, the membership actions and a bounded move", () => {
  for (const type of ["set-primary", "disconnect"])
    expect(parseProviderAction({ type, provider: "codex" })).toEqual({ type, provider: "codex" });
  for (const move of [
    { type: "move", provider: "codex", index: 0 },
    { type: "move", provider: "codex", delta: -1 },
  ])
    expect(parseProviderAction(move)).toEqual(move);
  for (const value of [
    null,
    {},
    { type: "connect", provider: "codex" },
    { type: "disconnect", provider: "../codex" },
    { type: "set-primary", provider: "x".repeat(101) },
    { type: "set-primary", provider: "codex", command: ["node"] },
    { type: "disconnect", provider: "codex", cwd: "/tmp" },
    { type: "move", provider: "codex" },
    { type: "move", provider: "codex", index: 0, delta: 1 },
    { type: "move", provider: "codex", index: -1 },
    { type: "move", provider: "codex", index: 1.5 },
    { type: "move", provider: "codex", index: 100 },
    { type: "set-primary", provider: "codex", index: 0 },
  ])
    expect(() => parseProviderAction(value)).toThrow();
});
