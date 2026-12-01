import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { CHECKS, TLC, tlcOutcome } from "../scripts/tla.mjs";

const specFile = (name) => new URL(`../architecture/tla/${name}`, import.meta.url);

describe("TLA+ model runner", () => {
  it("pins the TLC release by version and SHA-256", () => {
    expect(TLC.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(TLC.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("checks only configurations and invariants that exist in the specifications", async () => {
    expect(CHECKS.map((check) => check.config)).toEqual([
      "WriterLock_fix",
      "WriterLock_timed",
      "WriterLock_stall",
      "WriterLock_orphan",
    ]);
    for (const check of CHECKS) {
      const spec = await readFile(specFile(`${check.spec}.tla`), "utf8");
      const config = await readFile(specFile(`${check.config}.cfg`), "utf8");
      expect(config).toContain("SPECIFICATION Spec");
      const invariants = config.split("INVARIANTS")[1].trim().split(/\s+/);
      for (const invariant of invariants) expect(spec).toMatch(new RegExp(`^${invariant} ==`, "m"));
      if (check.expect !== "holds") expect(invariants).toContain(check.expect);
    }
  });

  it("gates the current lock design on mutual exclusion and keeps both old races as counterexamples", async () => {
    const current = CHECKS.find((check) => check.config === "WriterLock_fix");
    expect(current.expect).toBe("holds");
    const config = await readFile(specFile("WriterLock_fix.cfg"), "utf8");
    expect(config).toContain("PostWriteCheck = TRUE");
    expect(config).toContain("MutualExclusion");
    for (const name of ["WriterLock_stall", "WriterLock_orphan"]) {
      expect(CHECKS.find((check) => check.config === name).expect).toBe("MutualExclusion");
      expect(await readFile(specFile(`${name}.cfg`), "utf8")).toContain("PostWriteCheck = FALSE");
    }
  });

  it("classifies TLC output without treating errors or silence as success", () => {
    const passed = "Model checking completed. No error has been found.\n";
    expect(tlcOutcome(0, passed)).toBe("holds");
    expect(
      tlcOutcome(12, "Error: Invariant MutualExclusion is violated.\nError: The behavior"),
    ).toBe("MutualExclusion");
    // A violation outranks a zero exit status, and a pass needs both the status and the message.
    expect(tlcOutcome(0, `Error: Invariant TypeOK is violated.\n${passed}`)).toBe("TypeOK");
    expect(tlcOutcome(1, passed)).toBe("error");
    expect(tlcOutcome(0, "")).toBe("error");
    expect(tlcOutcome(null, "")).toBe("error");
    expect(tlcOutcome(150, "Error: Parsing or semantic analysis failed.")).toBe("error");
  });
});
