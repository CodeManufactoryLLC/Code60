import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

// One authority for which files are measured; scripts/check-new-coverage.mjs reads the same file.
const scope = JSON.parse(
  readFileSync(new URL("./scripts/coverage-scope.json", import.meta.url), "utf8"),
) as { include: string[]; exclude: string[] };

export default defineConfig({
  oxc: { include: /\.[cm]?[jt]sx?$/ },
  test: {
    // CI keeps machine-readable results beside the console output so flakes can be counted.
    reporters: process.env.CI
      ? ["default", ["junit", { outputFile: "test-results/junit/vitest.xml" }]]
      : ["default"],
    include: ["src/**/*.{test,spec}.{ts,tsx,js,mjs}", "test/**/*.{test,spec}.{ts,tsx,js,mjs}"],
    exclude: ["node_modules/**", "dist/**", "test/**/*.e2e.ts", "release/**", "release-assets/**"],
    coverage: {
      provider: "v8",
      include: scope.include,
      exclude: scope.exclude,
      reporter: ["text-summary", "json", "json-summary", "lcovonly", "html"],
      reportsDirectory: "coverage",
      // A failing (or flaky) test must not hide the summary the new-code gate reads locally.
      reportOnFailure: true,
    },
  },
});
