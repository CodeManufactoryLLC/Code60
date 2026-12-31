import { fileURLToPath } from "node:url";
import { compile } from "sass";
import { expect, it } from "vitest";

function rule(css: string, selector: string) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`^\\s*${escaped}\\s*\\{([^}]*)\\}`, "m"))?.[1] ?? "";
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
  expect(css).not.toMatch(/border-radius:\s+(?!0\s*;)/);
  const banner = rule(css, ".campaign-home-banner");
  expect(banner).toContain("campaign-routes.png");
  expect(banner).toContain("var(--cds-background)");
  expect(banner).toContain("container-type: inline-size");
  const title = rule(css, ".campaign-home-banner h2");
  expect(title).toContain("min-block-size: max(30cqi, 25cqi + 3rem)");
  expect(title).toContain("color: var(--cds-text-primary)");
  expect(title).toContain("overflow-wrap: anywhere");
  expect(css).toMatch(
    /@media \(forced-colors: active\)\s*\{\s*\.campaign-home-banner\s*\{[^}]*background: Canvas;/,
  );
  expect(rule(css, ".campaign-home-banner h2 > span")).toContain(
    "font-size: clamp(0.875rem, 2cqi, 1rem)",
  );
  expect(rule(css, ".campaign-home")).toContain("background: var(--cds-background)");
  expect(card).toContain("background: var(--cds-layer-01)");
  expect(css).not.toMatch(/font-weight:\s*(?:100|200|300|lighter)\b/);
});

it("lets Campaign Home in a Sidecar tab fill the panel, and fall into one column when narrow", () => {
  const { css } = compile(
    fileURLToPath(new URL("../src/renderer/carbon/campaigns.scss", import.meta.url)),
    {
      loadPaths: [fileURLToPath(new URL("../node_modules", import.meta.url))],
      logger: { warn: () => {}, debug: () => {} },
    },
  );
  const tab = rule(css, ".chat-sidecar-campaign-home");
  expect(tab).toContain("display: flex");
  expect(tab).toContain("flex-direction: column");
  expect(tab).toContain("block-size: 100%");
  // The tab may shrink with the Sidecar, so the columns measure the Sidecar and not the page.
  expect(tab).toContain("min-inline-size: 0");
  expect(tab).not.toMatch(/(?:^|\s)(?:min-)?(?:inline-size|width):\s*\d+(?:rem|px)/);
  // Each column needs 18rem: two side by side while both fit, one below that. No width of the
  // page decides it, so the same rule holds in the Main Tab Area and in a narrow Sidecar.
  expect(rule(css, ".campaign-home-columns")).toMatch(
    /grid-template-columns: repeat\(auto-fit, minmax\(min\(100%, 18rem\), 1fr\)\)/,
  );
  expect(css).not.toMatch(/@media[^{]*\{[^}]*\.campaign-home-columns/);
});

it("cuts a Home row's name off in the name's own box, so the spotlight crosses only what shows", () => {
  const { css } = compile(
    fileURLToPath(new URL("../src/renderer/carbon/campaigns.scss", import.meta.url)),
    {
      loadPaths: [fileURLToPath(new URL("../node_modules", import.meta.url))],
      logger: { warn: () => {}, debug: () => {} },
    },
  );
  const name = rule(css, ".campaign-home-name");
  expect(name).toContain("display: block");
  expect(name).toContain("overflow: hidden");
  expect(name).toContain("text-overflow: ellipsis");
  // No slot is kept for activity anywhere in a campaign.
  expect(css).not.toContain("agent-working-slot");
});

it("sizes the Campaign Home single-agent chat modal as a flex column so the transcript scrolls inside it", () => {
  const { css } = compile(
    fileURLToPath(new URL("../src/renderer/carbon/campaigns.scss", import.meta.url)),
    {
      loadPaths: [fileURLToPath(new URL("../node_modules", import.meta.url))],
      logger: { warn: () => {}, debug: () => {} },
    },
  );
  expect(rule(css, ".campaign-agent-chat-modal")).toContain("block-size: min(82dvh, 52rem)");
  const content = rule(css, ".campaign-agent-chat-modal .cds--modal-content");
  expect(content).toContain("display: flex");
  expect(content).toContain("flex-direction: column");
  expect(content).toContain("overflow: hidden");
  const body = rule(css, ".campaign-agent-chat-modal-body");
  expect(body).toContain("display: flex");
  expect(body).toContain("flex-direction: column");
  expect(body).toContain("min-block-size: 0");
});
