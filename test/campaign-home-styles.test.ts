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
  expect(rule(css, ".carbon-app .campaign-card-title")).toContain("font-weight: 400");
  expect(rule(css, ".campaign-home-section > h3")).toContain("font-weight: 400");
  expect(css).not.toMatch(/font-weight:\s*(?:100|200|300|lighter)\b/);
});
