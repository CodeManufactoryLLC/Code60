import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APPLICATION = resolve(dirname(fileURLToPath(import.meta.url)), "../src/application");

/**
 * ApplicationHost is the composition root and lifecycle owner of `src/application`. Feature
 * behavior lives in `host-*.ts` facades with narrow ports (see "Host facades" in
 * src/application/AGENTS.md). These budgets only ever go down: lower them after an extraction,
 * and extract a facade rather than raising them.
 */
const CONTROLLER_LINE_BUDGET = 2300;
const FACADE_LINE_BUDGET = 1500;

const lines = (file: string) => readFileSync(join(APPLICATION, file), "utf8").split("\n").length;

describe("application host size budget", () => {
  it("keeps ApplicationHost a composition root rather than a feature owner", () => {
    expect(
      lines("controller.ts"),
      "controller.ts grew past its budget: move the new behavior into a host-*.ts facade",
    ).toBeLessThanOrEqual(CONTROLLER_LINE_BUDGET);
  });

  it("keeps every host facade focused", () => {
    const facades = readdirSync(APPLICATION).filter(
      (file) => /^host-.*\.ts$/.test(file) && !file.endsWith(".test.ts"),
    );
    expect(facades.length).toBeGreaterThan(0);
    for (const file of facades)
      expect(
        lines(file),
        `${file} grew past the facade budget: split it along its own seams`,
      ).toBeLessThanOrEqual(FACADE_LINE_BUDGET);
  });

  it("gives facades ports instead of the host itself", () => {
    for (const file of readdirSync(APPLICATION).filter((name) => /^host-.*\.ts$/.test(name))) {
      const source = readFileSync(join(APPLICATION, file), "utf8");
      expect(source, `${file} must not import the ApplicationHost class`).not.toMatch(
        /import\s+\{[^}]*\bApplicationHost\b[^}]*\}\s+from\s+"\.\/controller\.js"/,
      );
    }
  });
});
