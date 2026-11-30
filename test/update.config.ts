import { defineConfig } from "@playwright/test";

// Each invocation gets its own output directory, so its junit report is distinct and is kept with
// the existing evidence artifacts.
const output = process.env.CODE60_UPDATE_BROWSER_OUTPUT ?? "../test-results/update-browser";

export default defineConfig({
  testDir: ".",
  testMatch: "update-installed.e2e.ts",
  outputDir: output,
  workers: 1,
  timeout: 120000,
  globalTimeout: 4 * 60_000,
  forbidOnly: Boolean(process.env.CI),
  reporter: [["list"], ["junit", { outputFile: `${output}/junit.xml` }]],
});
