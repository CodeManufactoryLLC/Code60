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
    "\\.carbon-app \\.product-navigation #navigation-sidebar-content",
  ]) {
    expect(css).toMatch(new RegExp(`${selector}\\s*\\{[^}]*scrollbar-gutter:\\s*stable;`));
  }
});
