import { fileURLToPath } from "node:url";
import { compile } from "sass";
import { expect, it } from "vitest";

// Compiled once, while the file loads: application.scss with all of Carbon is slow to build on a
// loaded runner, and a test's own time limit does not cover module loading.
const compiled = (file: string) =>
  compile(fileURLToPath(new URL(`../src/renderer/carbon/${file}`, import.meta.url)), {
    loadPaths: [fileURLToPath(new URL("../node_modules", import.meta.url))],
    logger: { warn: () => {}, debug: () => {} },
  }).css;
const css = compiled("campaigns.scss");
const app = compiled("application.scss");

/** The CSS without its forced-colors blocks, which keep the outlines high contrast needs. */
const forced = (() => {
  const blocks: string[] = [];
  let rest = css;
  for (;;) {
    const start = rest.indexOf("@media (forced-colors: active)");
    if (start < 0) break;
    let depth = 0;
    let end = rest.indexOf("{", start);
    for (; end < rest.length; end++) {
      if (rest[end] === "{") depth++;
      if (rest[end] === "}" && --depth === 0) break;
    }
    blocks.push(rest.slice(start, end + 1));
    rest = rest.slice(0, start) + rest.slice(end + 1);
  }
  return { blocks: blocks.join("\n"), rest };
})();

/** The declarations of every rule with a selector that ends with the given text. */
const rule = (selectorEnd: string, source = css) => {
  const found = [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selector]) =>
      selector
        ?.trim()
        .split(/,\s*/)
        .some((part) => part.endsWith(selectorEnd)),
    )
    .map(([, , body]) => body ?? "");
  if (found.length === 0) throw new Error(`no rule for ${selectorEnd}`);
  return found.join("\n");
};

it("draws a campaign card with an edge and no shadow", () => {
  const card = rule(".campaign-card");
  expect(card).not.toContain("box-shadow");
  expect(card).toContain("border: 1px solid var(--cds-border-subtle-01)");
  expect(css).not.toMatch(/\.campaign-card\s*\{[^}]*box-shadow/);
});

it("fills the card's tabs as the header fills its icon buttons", () => {
  expect(rule(".cds--content-switcher-btn.cds--content-switcher--selected")).toContain(
    "background-color: var(--cds-layer-selected-01)",
  );
  expect(rule(".cds--content-switcher-btn:hover")).toContain(
    "background-color: var(--cds-background-hover)",
  );
  // Carbon's inverse fill under the selected tab is cleared, and its icon keeps the text color.
  expect(rule(".cds--content-switcher-btn::after")).toContain("background-color: transparent");
  expect(rule(".cds--content-switcher-btn svg")).toContain("fill: var(--cds-icon-primary)");
  // High contrast still marks the selected tab.
  expect(css).toMatch(
    /forced-colors: active[\s\S]*cds--content-switcher--selected::after\s*\{\s*background: Highlight/,
  );
});

it("draws no borders inside a campaign card, except in high contrast", () => {
  for (const inside of [
    ".campaign-box",
    ".campaign-add",
    ".campaign-bar",
    ".campaign-step",
    ".campaign-assistant > div",
    ".campaign-card-footer",
  ])
    expect(rule(inside, forced.rest), inside).not.toMatch(/border[\w-]*:\s*1px/);
  // The bar keeps a track, so the steps still to do read against the card.
  expect(rule(".campaign-bar", forced.rest)).toContain("background: var(--cds-layer-accent-01)");
  expect(forced.blocks).toMatch(
    /\.campaign-box, [^{]*\.campaign-assistant > div\)\s*\{\s*border: 1px solid CanvasText/,
  );
  expect(forced.blocks).toMatch(/\.campaign-add\s*\{\s*border: 1px dashed CanvasText/);
  expect(forced.blocks).toMatch(/\.campaign-bar\s*\{\s*border-block-start: 1px solid CanvasText/);
});

it("centers an assistant's icon with its name on one row", () => {
  const row = rule(".campaign-assistant > div", forced.rest);
  expect(row).toContain("align-items: center");
  expect(row).toMatch(/gap: /);
});

it("gives the header's icon buttons the card tabs' hover, and keeps their resting and selected fills", {
  timeout: 30_000,
}, () => {
  const header = (selectorEnd: string) => rule(selectorEnd, app);
  expect(header(".product-utilities button:hover:not(:disabled):not([aria-current])")).toContain(
    "background: var(--cds-background-hover)",
  );
  expect(header(".product-utilities button")).toContain("background: transparent");
  expect(header(".product-utilities button[aria-current]")).toContain(
    "background: var(--cds-layer-selected-01)",
  );
  // The tabs use the same hover token.
  expect(rule(".cds--content-switcher-btn:hover")).toContain(
    "background-color: var(--cds-background-hover)",
  );
});
