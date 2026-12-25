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

it("draws a campaign card with top and bottom edges and no shadow", () => {
  const card = rule(".campaign-card");
  expect(card).not.toContain("box-shadow");
  expect(card).toContain("border: 0");
  expect(card).toContain("border-block-end: 1px solid var(--cds-border-subtle-01)");
  expect(rule(".campaign-card::before")).toContain("background: var(--cds-border-interactive)");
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

it("gives the oxblood header's icon buttons translucent white hover and selected fills while keeping resting fill transparent", () => {
  const header = (selectorEnd: string) => rule(selectorEnd, app);
  expect(header(".product-utilities button:hover:not(:disabled):not([aria-current])")).toContain(
    "background: rgba(255, 255, 255, 0.14)",
  );
  expect(header(".product-utilities button")).toContain("background: transparent");
  expect(header(".product-utilities button[aria-current]")).toContain(
    "background: rgba(255, 255, 255, 0.22)",
  );
  // Card tabs keep Carbon's ghost button hover token.
  expect(rule(".cds--content-switcher-btn:hover")).toContain(
    "background-color: var(--cds-background-hover)",
  );
});

/** The rules inside every media block that opens with `query`. */
const media = (query: string) =>
  [...css.matchAll(/@media ([^{]+)\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)]
    .filter(([, condition]) => condition?.includes(query))
    .map(([, , body]) => body ?? "")
    .join("\n");

it("pulses working bars with one shared animation of a registered property", () => {
  expect(css).toMatch(/@property --campaign-pulse \{[^}]*syntax: "<number>";[^}]*inherits: true;/);
  expect(css).toMatch(/@keyframes campaign-pulse \{\s*50% \{\s*--campaign-pulse: 0\.45;/);
  for (const bar of [".campaign-bar[data-pulse]", ".campaign-home-task[data-pulse]"]) {
    // Its length matches PULSE_MS, and its delay is the one pulseDelay sets.
    expect(rule(bar, forced.rest)).toContain(
      "animation: campaign-pulse 2s ease-in-out var(--campaign-pulse-delay, 0ms) infinite",
    );
  }
  // The filled part, or the track while nothing is filled, follows the pulse.
  for (const part of [
    // The rule's selector list splits at the comma inside :is().
    ".campaign-step[data-done])",
    ".campaign-bar[data-pulse=track]",
    ".campaign-home-task[data-pulse=fill] .cds--progress-bar__bar",
    ".campaign-home-task[data-pulse=track] .cds--progress-bar__track",
  ])
    expect(rule(part)).toContain("opacity: var(--campaign-pulse)");
});

it("stills pulsing bars for reduced motion and in high contrast", () => {
  for (const query of ["(prefers-reduced-motion: reduce)", "(forced-colors: active)"]) {
    const still = media(query);
    expect(rule(".campaign-bar[data-pulse]", still)).toContain("animation: none");
    expect(rule(".campaign-home-task[data-pulse]", still)).toContain("animation: none");
  }
});
