import { fileURLToPath } from "node:url";
import { compile } from "sass";
import { expect, it } from "vitest";

function rule(css: string, selector: string) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
}

it("lays Campaign Home's two columns on shared rows so side-by-side section titles line up", () => {
  const { css } = compile(
    fileURLToPath(new URL("../src/renderer/carbon/campaigns.scss", import.meta.url)),
    {
      loadPaths: [fileURLToPath(new URL("../node_modules", import.meta.url))],
      logger: { warn: () => {}, debug: () => {} },
    },
  );
  const columns = rule(css, ".campaign-home-columns");
  expect(columns).toContain("display: grid");
  // Two columns while both fit, one below that.
  expect(columns).toMatch(
    /grid-template-columns: repeat\(auto-fit, minmax\(min\(100%, 18rem\), 1fr\)\)/,
  );
  const column = rule(css, ".campaign-home-column");
  expect(column).toContain("display: grid");
  expect(column).toContain("grid-row: span 2");
  expect(column).toContain("grid-template-rows: subgrid");
  expect(column).not.toContain("flex");
  expect(rule(css, ".carbon-app .campaign-card-header > .campaign-row")).toContain(
    "font-weight: 400",
  );
  expect(rule(css, ".campaign-home-card-header > h3")).toContain("font-weight: 600");
  const card = rule(css, ".campaign-home-section");
  expect(card).toContain("display: flex");
  expect(card).toContain("flex-direction: column");
  expect(card).toContain("block-size: 16rem");
  expect(card).toContain("border-radius: 0");
  expect(card).toContain("box-shadow:");
  const cardBody = rule(css, ".campaign-home-card-body");
  expect(cardBody).toContain("overflow-y: auto");
  expect(cardBody).toContain("scrollbar-gutter: stable");
  expect(css).not.toContain("campaign-home-flag");
  expect(css).not.toContain("campaign-home-profile");
  expect(css).not.toContain("campaign-home-banner-subbar");
  expect(css).not.toContain("campaign-home-more");
  expect(rule(css, ".campaign-home-pulls .cds--accordion__item")).toContain("border-radius: 0");
  expect(css).not.toContain("campaign-home-status");
  expect(css).not.toContain(".cds--accordion__title::before");
  // Square corners everywhere, except the unread mark after a row's name, which is a round dot.
  expect(rule(css, ".campaign-unread")).toContain("border-radius: 50%");
  expect(css.replace(/\.campaign-unread\s*\{[^}]*\}/, "")).not.toMatch(
    /border-radius:\s+(?!0\s*;)/,
  );
  const band = rule(css, ".carbon-app .campaign-home-banner .campaign-home-banner-band");
  expect(band).toContain("background: #0f2447");
  expect(band).toMatch(/padding:.*4\.25rem/);
  expect(band).not.toContain("linear-gradient");
  expect(rule(css, ".campaign-home")).toContain("background: #f7f8fa");
  expect(rule(css, ".carbon-app[data-color-scheme=dark] .campaign-home")).toContain(
    "background: var(--cds-background)",
  );
  const eyebrow = rule(
    css,
    ".carbon-app .campaign-home-banner .campaign-home-banner-band .campaign-home-eyebrow",
  );
  expect(eyebrow).toContain("text-transform: uppercase");
  const title = rule(
    css,
    ".carbon-app .campaign-home-banner .campaign-home-banner-band .content-page-title",
  );
  expect(title).toContain("color: var(--code60-white, #ffffff)");
  const titleText = rule(
    css,
    ".carbon-app .campaign-home-banner .campaign-home-banner-band .content-page-title .page-title-text",
  );
  expect(titleText).toContain("IBM Plex Serif");
  expect(titleText).toContain("font-weight: 400");
  expect(css).not.toMatch(/font-weight:\s*(?:100|200|300|lighter)\b/);
});
