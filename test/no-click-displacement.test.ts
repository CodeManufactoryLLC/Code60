import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const root = join(import.meta.dirname, "../src/renderer");

function walk(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "fonts" ? [] : walk(path);
    return [path];
  });
}

const files = walk(root);
const styles = files.filter((file) => /\.(css|scss)$/.test(file));
const sources = files.filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file));

/** Property names whose change moves, resizes or reflows a control or its neighbours. */
const displacing =
  /^(transform|translate|scale|rotate|zoom|margin[\w-]*|padding[\w-]*|border(-(inline|block))?(-(start|end|top|bottom|left|right))?-width|font-weight|letter-spacing|(min-|max-)?(inline-size|block-size|width|height)|top|left|right|bottom|inset[\w-]*)$/;

/** Every `selector { declarations }` pair, flattened across nesting and at-rules. */
function rules(css: string) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const found: { selector: string; body: string }[] = [];
  const stack: { selector: string; body: string }[] = [];
  let buffer = "";
  for (const character of text) {
    if (character === "{") {
      stack.push({ selector: buffer.trim(), body: "" });
      buffer = "";
    } else if (character === "}") {
      const finished = stack.pop();
      if (finished) found.push({ ...finished, body: finished.body + buffer });
      buffer = "";
    } else if (character === ";" && stack.length > 0) {
      const open = stack[stack.length - 1];
      if (open) open.body += `${buffer};`;
      buffer = "";
    } else buffer += character;
  }
  return found;
}

it("never animates a clicked control with script", () => {
  const offenders = sources.filter((file) => /\.animate\(/.test(readFileSync(file, "utf8")));
  expect(offenders).toEqual([]);
});

it("never moves or resizes a control while it is pressed", () => {
  const offenders: string[] = [];
  for (const file of styles) {
    for (const { selector, body } of rules(readFileSync(file, "utf8"))) {
      if (!/:active/.test(selector)) continue;
      for (const declaration of body.split(";")) {
        const property = declaration.split(":")[0]?.trim() ?? "";
        if (displacing.test(property)) offenders.push(`${file}: ${selector} { ${property} }`);
      }
    }
  }
  expect(offenders).toEqual([]);
});

it("marks selection with an inset shadow, not a border that appears on click", () => {
  const offenders: string[] = [];
  for (const file of styles) {
    for (const { selector, body } of rules(readFileSync(file, "utf8"))) {
      if (!/\[(aria-selected|aria-current)(=|\])/.test(selector)) continue;
      if (/border-inline-start\s*:\s*[1-9]/.test(body)) offenders.push(`${file}: ${selector}`);
    }
  }
  expect(offenders).toEqual([]);
});
