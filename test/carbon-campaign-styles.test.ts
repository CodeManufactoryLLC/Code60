import { fileURLToPath } from "node:url";
import { compile } from "sass";
import { expect, it } from "vitest";

const { css } = compile(
  fileURLToPath(new URL("../src/renderer/carbon/campaigns.scss", import.meta.url)),
  {
    loadPaths: [fileURLToPath(new URL("../node_modules", import.meta.url))],
    logger: { warn: () => {}, debug: () => {} },
  },
);

/** The declarations of every rule with a selector that ends with the given text. */
const rule = (selectorEnd: string) => {
  const found = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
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
