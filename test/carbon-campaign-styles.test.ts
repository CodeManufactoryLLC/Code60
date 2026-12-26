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
const tabs = compiled("chat-tabs.scss");

/** Strip `@media (forced-colors: active)` blocks, which keep the outlines high contrast needs. */
const stripForced = (source: string) => {
  const blocks: string[] = [];
  let rest = source;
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
};
const forced = stripForced(css);
const tabsForced = stripForced(tabs);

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

it("draws a campaign card without top or bottom borders or shadow", () => {
  const card = rule(".campaign-card", forced.rest);
  expect(card).not.toContain("box-shadow");
  expect(card).toContain("border: 0");
  expect(card).not.toContain("border-block-end");
  expect(card).not.toContain("border-block-start");
  expect(forced.rest).not.toContain(".campaign-card::before");
  expect(forced.rest).not.toContain(".campaign-heading::before");
  expect(forced.blocks).toMatch(/\.campaign-card\s*\{\s*border: 1px solid CanvasText/);
  expect(css).not.toMatch(/\.campaign-card\s*\{[^}]*box-shadow/);
});

it("omits bold header bars and draws the tab bottom border everywhere except under the active tab", () => {
  expect(tabs).not.toMatch(/\.chat-view-header[^{]*::before/);
  expect(rule(".chat-view-header", tabs)).toContain(
    "border-block-end: 1px solid var(--cds-border-subtle-01)",
  );
  for (const part of [
    ".chat-tab-strip",
    ".chat-tab",
    ".chat-tab-divider",
    ".carbon-app .chat-tab-strip .chat-tab-add",
  ])
    expect(rule(part, tabs), part).toContain("box-shadow: var(--chat-tab-strip-line)");
  const active = rule(".chat-tab[data-selected]", tabsForced.rest);
  expect(active).toContain("background: var(--cds-background)");
  expect(active).toContain("box-shadow: none");
  expect(active).not.toContain("--cds-border-interactive");
  expect(active).not.toContain("--chat-tab-strip-line");
  expect(active).not.toContain("border-block-end");
  expect(rule(".chat-tab[data-owner]", tabsForced.rest)).not.toContain("inset 0 2px");
  // Compact (~30% shorter) chat assistant header controls (1.625rem controls inside 2.125rem row).
  expect(
    rule(
      ".carbon-app .chat-conversations .chat-view-header > .campaign-heading .content-page-heading",
      tabsForced.rest,
    ),
  ).toContain("min-block-size: 2.125rem");
  expect(tabsForced.rest).not.toContain(".chat-view-switcher");
  expect(rule(".chat-sidecar", tabsForced.rest)).toContain(
    "border-inline-start: 1px solid var(--cds-border-subtle-01)",
  );
  expect(
    rule(".chat-view-header > .campaign-brief .cds--accordion__heading", tabsForced.rest),
  ).toContain("min-block-size: 1.625rem");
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

it("frames the neutral app header with a 3px oxblood bottom border and gives the oxblood activity bar white glyphs in both themes", () => {
  const header = (selectorEnd: string) => rule(selectorEnd, app);
  const appHeader = header(".carbon-app .product-header");
  expect(appHeader).toContain("background: var(--cds-background)");
  expect(appHeader).toContain("border-block-end: 3px solid var(--code60-oxblood)");
  expect(header(".carbon-app .product-header .product-utilities")).toContain(
    "--cds-icon-primary: var(--cds-text-primary)",
  );
  expect(header(".carbon-app .product-header .product-utilities button")).toContain(
    "color: var(--cds-text-primary)",
  );
  expect(header(".carbon-app .product-header .product-utilities button")).toContain(
    "background: transparent",
  );
  const activityBar = header(".carbon-app .product-activity-bar");
  expect(activityBar).toContain("background: var(--code60-oxblood)");
  expect(activityBar).toContain("--cds-icon-primary: var(--code60-white)");
  expect(header(".carbon-app .product-activity-bar .activity-bar-button.cds--btn svg")).toContain(
    "fill: currentColor",
  );
  expect(
    header(".carbon-app .product-activity-bar .activity-bar-button.cds--btn:hover:not(:disabled)"),
  ).toContain("color: var(--code60-white)");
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

it("pulses working bars 25% faster to white and fades idle or blocked progress to 50% opacity", () => {
  expect(css).toMatch(/@property --campaign-pulse \{[^}]*syntax: "<number>";[^}]*inherits: true;/);
  expect(css).toMatch(/@keyframes campaign-pulse \{\s*50% \{\s*--campaign-pulse: 0;/);
  for (const bar of [".campaign-bar[data-pulse]", ".campaign-home-task[data-pulse]"]) {
    // Its length matches PULSE_MS (1.6s = 25% faster than 2s), and its delay is the one pulseDelay sets.
    expect(rule(bar, forced.rest)).toContain(
      "animation: campaign-pulse 1.6s ease-in-out var(--campaign-pulse-delay, 0ms) infinite",
    );
  }
  for (const paused of [
    // The rule's selector list splits at the comma inside :is().
    ".campaign-bar[data-paused] :is(.campaign-bar-fill",
    ".campaign-home-task[data-paused] .cds--progress-bar__bar",
  ]) {
    expect(rule(paused, forced.rest)).toContain("opacity: 0.5");
  }
  // The filled part, or the track while nothing is filled, mixes all the way to white at --campaign-pulse: 0.
  for (const part of [
    // The rule's selector list splits at the comma inside :is().
    ".campaign-bar[data-pulse=fill] :is(.campaign-bar-fill",
    ".campaign-bar[data-pulse=track]",
    ".campaign-home-task[data-pulse=fill] .cds--progress-bar__bar",
    ".campaign-home-task[data-pulse=track] .cds--progress-bar__track",
  ]) {
    expect(rule(part, forced.rest)).toContain("calc(var(--campaign-pulse) * 100%)");
    expect(rule(part, forced.rest)).toContain("var(--code60-white, #ffffff)");
  }
});

it("stills pulsing bars for reduced motion and in high contrast", () => {
  for (const query of ["(prefers-reduced-motion: reduce)", "(forced-colors: active)"]) {
    const still = media(query);
    expect(rule(".campaign-bar[data-pulse]", still)).toContain("animation: none");
    expect(rule(".campaign-home-task[data-pulse]", still)).toContain("animation: none");
  }
});
