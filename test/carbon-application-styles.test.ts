import { fileURLToPath } from "node:url";
import { compile } from "sass";
import { expect, it } from "vitest";

it("builds Carbon themes and control foundations without global reset/fonts or exposing retained views", {
  timeout: 30_000,
}, () => {
  const { css } = compile(
    fileURLToPath(new URL("../src/renderer/carbon/application.scss", import.meta.url)),
    {
      loadPaths: [fileURLToPath(new URL("../node_modules", import.meta.url))],
      logger: { warn: () => {}, debug: () => {} },
    },
  );
  expect(css).toContain("@layer carbon-app");
  expect(css).toContain("--cds-background: #ffffff");
  expect(css).toContain("--cds-background: #161616");
  for (const component of [
    "accordion",
    "data-table",
    "toolbar-content",
    "pagination",
    "search",
    "menu",
    "dropdown",
    "toast-notification",
    "btn",
    "text-input",
    "text-area",
    "select",
    "checkbox",
    "radio-button",
    "toggle",
    "slider",
    "modal",
    "header",
    "side-nav",
    "icon-indicator",
    "structured-list",
    "popover",
    "tooltip",
    "snippet",
    "content-switcher",
  ])
    expect(css).toContain(`.carbon-app .cds--${component}`);
  expect(css.indexOf(".carbon-app [hidden]")).toBeGreaterThan(
    css.indexOf(".carbon-app .code60-surface"),
  );
  expect(css).toMatch(
    /\.carbon-app \.cds--select-input\s*\{[^}]*display:\s*inline-flex;[^}]*align-items:\s*center;[^}]*overflow:\s*clip;[^}]*overflow-clip-margin:\s*content-box;/,
  );
  expect(css).toMatch(/\.carbon-app \.cds--select-input::picker-icon\s*\{\s*display:\s*none;\s*\}/);
  expect(css).not.toContain("@font-face");
  expect(css).not.toContain("all: revert");
  expect(css).not.toMatch(/(?:url\(|@import)[^;\n]*https?:/);
  // Chat omits a header bar/spacer and floats the files-panel toggle over the conversation.
  expect(css).not.toContain(".chat-heading-space");
  expect(css).not.toContain(".chat-conversations > .content-page-header-slot");
  expect(css).toMatch(
    /\.app\[data-product-screen\] \.chat-conversations #workspace-panel-actions \.file-panel-toggle\s*\{[^}]*background:\s*transparent;/,
  );
  // Desktop pages align to 96px (6rem / 1in) left padding (UX-1.1.1) and reserve stable scrollbar gutters (UX-1.1.2).
  expect(css).toContain("padding-inline-start: calc(6rem - var(--cds-grid-gutter-start))");
  expect(css).not.toMatch(/\.chat-workspace-body\s*\{[^}]*scrollbar-gutter:\s*auto/);
  for (const selector of [
    "\\.carbon-app \\.cds--list-box__menu",
    "\\.carbon-app \\.code60-modal \\.cds--modal-content",
    "\\.carbon-app \\.command-palette \\.command-palette-list",
    "\\.carbon-app \\.alert-list",
  ]) {
    expect(css).toMatch(new RegExp(`${selector}\\s*\\{[^}]*scrollbar-gutter:\\s*stable;`));
  }
  // Buttons are nowrap app-wide; an alert's long detail must still wrap within the Alerts panel.
  expect(css).toMatch(/\.carbon-app \.alert-item-link\s*\{[^}]*white-space:\s*normal;/);
  expect(css).toMatch(
    /\.carbon-app \.product-navigation #navigation-sidebar-content\s*\{[^}]*scrollbar-width:\s*none;[^}]*padding-inline-end:\s*0;/,
  );
  // Sub-items line up with their group heading: no extra indent, and an empty slot the size of the
  // heading's 1rem icon (with the primary rows' icon spacing) before the label.
  const navRule = (selector: string) =>
    css.match(new RegExp(`\\.carbon-app \\.product-navigation ${selector}\\s*\\{([^}]*)\\}`))?.[1];
  expect(navRule("\\.product-nav-destinations \\.page-tab \\.cds--btn\\s")).toBeUndefined();
  expect(css).not.toContain("3.875rem");
  const slot = navRule(
    "\\.product-nav-destinations \\.page-tab \\.cds--btn:not\\(:has\\(> \\.page-tab-icon\\)\\)::before",
  );
  const icon = navRule("\\.page-tab-icon");
  expect(slot).toMatch(/flex:\s*0 0 1rem;/);
  expect(icon).toMatch(/inline-size:\s*1rem;/);
  const gap = (rule: string | undefined) => rule?.match(/margin-inline-end:\s*([^;]+);/)?.[1];
  expect(gap(slot)).toBe(gap(icon));
  // Carbon MenuButton styles and right-aligned PageHeader action layout (UX-1.3.1, UX-1.3.2).
  expect(css).toContain(".carbon-app .cds--menu-button__container");
  expect(css).toMatch(
    /\.content-page-heading\s*\{[^}]*flex-wrap:\s*wrap;[^}]*justify-content:\s*space-between;/,
  );
  expect(css).toMatch(/\.content-page-title\s*\{[^}]*overflow-wrap:\s*break-word;/);
  // Keep the fallback header hidden once a page portals its active ContentPageHeader into the slot.
  expect(css).toMatch(
    /\.content-page-header-slot:has\(>\s*\.content-page-heading:not\(\.content-page-header-fallback\)\)\s*>\s*\.content-page-header-fallback\s*\{\s*display:\s*none;\s*\}/,
  );
  expect(css.indexOf(".content-page-header-fallback")).toBeGreaterThan(
    css.indexOf(".content-page-heading {"),
  );
  // EntityMetadataCard labeled key-value tile layout (UX-4.1.4).
  expect(css).toContain(".entity-metadata-card.cds--tile");
  expect(css).toContain(".entity-metadata-grid");
  // Render a single crisp outer border/radius on ContentSwitcher without overlapping outlines/shadows.
  expect(css).toMatch(
    /\.cds--content-switcher\s*\{[^}]*border:\s*1px solid var\(--cds-border-inverse\);[^}]*outline:\s*none;[^}]*overflow:\s*hidden;/,
  );
  expect(css).toMatch(
    /\.cds--content-switcher-btn:last-child\s*\{[^}]*min-height:\s*0;[^}]*border:\s*0;[^}]*border-radius:\s*0;[^}]*box-shadow:\s*none;/,
  );
});
