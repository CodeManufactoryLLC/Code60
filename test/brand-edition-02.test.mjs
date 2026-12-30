import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (relative) => readFileSync(new URL(relative, import.meta.url), "utf8");

describe("Code60 Edition 02 brand contract", () => {
  it("uses oxblood and white without black or Carbon Blue 100 in the cutout and favicon SVGs", () => {
    for (const file of [
      "../media/brand/code60.svg",
      "../media/brand/code60-light.svg",
      "../src/renderer/agent-logos/code60.svg",
      "../src/renderer/favicon.svg",
    ]) {
      const svg = read(file);
      expect(svg, file).toContain("#4A0404");
      expect(svg, file).toContain("#FFFFFF");
      expect(svg, file).not.toContain("#000000");
      expect(svg, file).not.toContain("#001141");
      expect(svg, file).toContain('viewBox="0 0 400 400"');
    }
    const darkLogo = read("../src/renderer/agent-logos/code60-dark.svg");
    expect(darkLogo).toContain('fill="none"');
    expect(darkLogo).toContain('fill="#FFFFFF"');
    expect(darkLogo).not.toContain("#4A0404");
  });

  it("inks the vector wordmark in oxblood rather than black", () => {
    const wordmark = read("../media/brand/code60-wordmark.svg");
    expect(wordmark).toContain('fill="#4A0404"');
    expect(wordmark).not.toContain("#000000");
  });

  it("uses a subtle header divider and defaults the Code60 activity bar to oxblood", () => {
    const appScss = read("../src/renderer/carbon/application.scss");
    for (const token of [
      "--code60-white: #ffffff;",
      "--code60-oxblood: #4a0404;",
      "--code60-oxblood-deep: #2e0202;",
      "--code60-oxblood-mid: #7a2e2e;",
      "--code60-oxblood-tint: #f3e9e7;",
      "--code60-activity-bar-surface: var(--code60-oxblood);",
      "--code60-activity-bar-border: var(--code60-oxblood-deep);",
    ]) {
      expect(appScss).toContain(token);
    }
    expect(appScss).toContain("color: var(--code60-oxblood);");
    expect(appScss).toMatch(
      /\.carbon-app \.product-header\s*\{[^}]*background:\s*var\(--cds-background\);[^}]*border-block-end:\s*1px solid var\(--cds-border-subtle-01\);/,
    );
    expect(appScss).toMatch(
      /\.carbon-app \.product-activity-bar\s*\{[^}]*background:\s*var\(--code60-activity-bar-surface\);/,
    );
    expect(appScss).toContain(".carbon-app .splash-brand { background: var(--cds-background); }");
    expect(appScss).not.toContain("--code60-carbon-blue-100");
    expect(appScss).not.toContain("--code60-pastel-strip");

    const campaignsScss = read("../src/renderer/carbon/campaigns.scss");
    expect(campaignsScss).not.toContain("var(--code60-oxblood");
  });
});
