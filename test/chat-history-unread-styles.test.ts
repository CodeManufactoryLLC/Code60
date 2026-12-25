import { fileURLToPath } from "node:url";
import { compile } from "sass";
import { beforeAll, describe, expect, it } from "vitest";
import { STYLESHEET_COMPILE_BUDGET_MS } from "./support/budgets.js";

/** The compiled rules for the chat history's unread dot (spec unread-agent-dot). */
describe("chat history unread dot styles", () => {
  let css = "";
  beforeAll(() => {
    css = compile(
      fileURLToPath(new URL("../src/renderer/carbon/application.scss", import.meta.url)),
      {
        loadPaths: [fileURLToPath(new URL("../node_modules", import.meta.url))],
        logger: { warn: () => {}, debug: () => {} },
      },
    ).css;
  }, STYLESHEET_COMPILE_BUDGET_MS);
  /** Every block for `selector`, joined: a selector can have more than one rule. */
  const rule = (selector: string) => {
    const blocks: string[] = [];
    for (let at = css.indexOf(`${selector} {`); at >= 0; at = css.indexOf(`${selector} {`, at + 1))
      blocks.push(css.slice(at, css.indexOf("}", at) + 1));
    expect(blocks.length, selector).toBeGreaterThan(0);
    return blocks.join("\n");
  };
  const item = ".carbon-app .carbon-chat-history-shell cds-aichat-history-panel-item";

  it("reserves the dot's gutter on every row, so the dot appearing moves nothing (REQ-011)", () => {
    expect(rule(`${item}::part(name)`)).toContain(
      "padding-inline-end: var(--chat-history-unread-gutter)",
    );
    const dot = rule(`${item}[data-unread]::after`);
    // Positioned over the row, not in its flow, and never in the way of a click.
    expect(dot).toContain("position: absolute");
    expect(dot).toContain("pointer-events: none");
    expect(dot).toContain("border-radius: 50%");
    // The theme color: Carbon's interactive border, which follows the chosen accent.
    expect(dot).toContain("background-color: var(--cds-border-interactive)");
  });

  it("draws the dot in Highlight under forced colors and in the strongest ink in monochrome (REQ-010)", () => {
    expect(css).toMatch(
      /@media \(forced-colors: active\)\s*\{\s*\.carbon-app \.carbon-chat-history-shell cds-aichat-history-panel-item\[data-unread\]::after\s*\{[^}]*forced-color-adjust: none;[^}]*background-color: Highlight;/,
    );
    expect(css).toMatch(
      /@media \(forced-colors: none\)\s*\{\s*\.carbon-app\[data-monochrome=on\] \.carbon-chat-history-shell cds-aichat-history-panel-item\[data-unread\]::after\s*\{\s*background-color: var\(--cds-icon-primary\);/,
    );
  });

  it("never draws the dot on a search result (REQ-001)", () => {
    expect(css).not.toMatch(/cds-aichat-history-search-item[^{]*\[data-unread\]/);
  });
});
