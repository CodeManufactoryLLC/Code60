import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const styles = readFileSync(join(import.meta.dirname, "../src/renderer/carbon/specs.scss"), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^\s*\/\/.*$/gm, "");

/** Every value a property takes in a `.factory-line-flow` rule. */
function flowValues(property: string): string[] {
  const values: string[] = [];
  for (const [, body = ""] of styles.matchAll(/\.factory-line-flow\s*\{([^{}]*)\}/g))
    for (const [, value = ""] of body.matchAll(
      new RegExp(`(?:^|;)\\s*${property}\\s*:([^;]*)`, "g"),
    ))
      values.push(value.trim());
  return values;
}

it("shares the board between two equal rows and sizes narrow screens by content", () => {
  expect(flowValues("grid-template-rows")).toEqual(["repeat(2, minmax(0, 1fr))"]);
  expect(flowValues("grid-auto-rows")).toEqual(["auto"]);
});
