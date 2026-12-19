import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../src/renderer/", import.meta.url));

function stylesheets(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return stylesheets(path);
    return /\.s?css$/.test(entry.name) ? [path] : [];
  });
}

/** The text of the rule around `index`, without the rules nested inside it. */
function ownDeclarations(source: string, index: number): string {
  let start = index;
  for (let depth = 0; start > 0; ) {
    start -= 1;
    if (source[start] === "}") depth += 1;
    else if (source[start] === "{") {
      if (depth === 0) break;
      depth -= 1;
    }
  }
  let end = index;
  for (let depth = 0; end < source.length; end += 1) {
    if (source[end] === "{") depth += 1;
    else if (source[end] === "}") {
      if (depth === 0) break;
      depth -= 1;
    }
  }
  let rule = source.slice(start + 1, end);
  // Drop nested rules, innermost first, so only this rule's own declarations remain.
  for (let previous = ""; previous !== rule; ) {
    previous = rule;
    rule = rule.replace(/\{[^{}]*\}/g, "");
  }
  return rule;
}

/** Every rule that scrolls vertically without reserving the scrollbar's space. */
function rulesThatJump(path: string): string[] {
  const source = readFileSync(path, "utf8");
  const found: string[] = [];
  for (const match of source.matchAll(/overflow(-y|-block)?\s*:\s*([^;}]*)/g)) {
    const values = (match[2] ?? "").replace("!important", "").trim().split(/\s+/);
    // `overflow: x y` scrolls vertically by its second value.
    const vertical = match[1] ? values[0] : (values[1] ?? values[0]);
    if (vertical !== "auto" && vertical !== "scroll") continue;
    const rule = ownDeclarations(source, match.index);
    // A hidden scrollbar takes no space, so nothing shifts when it appears.
    if (/scrollbar-gutter\s*:\s*stable|scrollbar-width\s*:\s*none/.test(rule)) continue;
    const line = source.slice(0, match.index).split("\n").length;
    found.push(`${path.slice(root.length)}:${line}`);
  }
  return found;
}

describe("scroll areas keep their content width", () => {
  it("reserves the scrollbar's space on every rule that scrolls vertically", () => {
    // Without `scrollbar-gutter: stable`, content narrows and jumps when the scrollbar appears.
    expect(stylesheets(root).flatMap(rulesThatJump)).toEqual([]);
  });
});
