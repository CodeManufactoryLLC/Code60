import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";
import { loadQuarantine, quarantinedFiles, quarantineMode } from "./scripts/quarantine.mjs";

// One authority for which files are measured; scripts/check-new-coverage.mjs reads the same file.
const scope = JSON.parse(
  readFileSync(new URL("./scripts/coverage-scope.json", import.meta.url), "utf8"),
) as { include: string[]; exclude: string[] };

// Required runs exclude quarantined files; the non-required quarantine job runs only those.
const mode = quarantineMode();
const quarantined = quarantinedFiles(loadQuarantine());
const include = ["src/**/*.{test,spec}.{ts,tsx,js,mjs}", "test/**/*.{test,spec}.{ts,tsx,js,mjs}"];

// Renderer modules read the page's Code60 version from this, as vite.config.ts sets it for builds.
const { version } = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as {
  version: string;
};

const unitShard = process.env.CODE60_UNIT_SHARD;
const windows = process.platform === "win32";
const WINDOWS_TEST_BUDGET_MS = 60_000;

export default defineConfig({
  define: { __CODE60_VERSION__: JSON.stringify(version) },
  oxc: { include: /\.[cm]?[jt]sx?$/ },
  test: {
    // Private storage costs a helper process per check on Windows, so the same tests take seconds
    // there instead of milliseconds. The suite runs there nightly, not on pull requests.
    ...(windows
      ? { testTimeout: WINDOWS_TEST_BUDGET_MS, hookTimeout: WINDOWS_TEST_BUDGET_MS }
      : {}),
    // Windows needs a temporary folder that is private to the user; see the file for why.
    globalSetup: ["./test/support/global-setup.ts"],
    // Conditions take longer to come true on Windows; see the file for why.
    ...(windows ? { setupFiles: ["./test/support/windows-waits.ts"] } : {}),
    // CI keeps machine-readable results beside the console output so flakes can be counted.
    // A test that passes only on its single retry is reported as flaky, never as a clean pass.
    retry: process.env.CI ? 1 : 0,
    reporters: process.env.CI
      ? [
          "default",
          ...(unitShard
            ? [
                ["blob", { outputFile: `test-results/blobs/unit-${unitShard}.json` }] satisfies [
                  "blob",
                  { outputFile: string },
                ],
              ]
            : []),
          ["junit", { outputFile: "test-results/reports/vitest.xml" }],
          [
            "./scripts/flaky-reporter.mjs",
            { outputFile: "test-results/reports/vitest-results.json" },
          ],
        ]
      : ["default"],
    include: mode === "only" ? quarantined : include,
    exclude: [
      "node_modules/**",
      "dist/**",
      "test/**/*.e2e.ts",
      "release/**",
      "release-assets/**",
      ...(mode === "exclude" ? quarantined : []),
    ],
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
