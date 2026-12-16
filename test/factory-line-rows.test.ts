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

// A stack of specs opens while the pointer is over it. Rows sized in `fr` all take the height of
// the tallest, so an open stack made every row above it grow too and moved itself out from under
// the pointer: it shut, moved back under the pointer and opened again, without end.
it("sizes each row of the Factory line by its own cards", () => {
  expect(flowValues("grid-auto-rows")).toEqual(["auto", "auto"]);
  expect(flowValues("grid-template-rows")).toEqual([]);
});
