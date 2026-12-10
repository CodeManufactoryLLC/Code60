import { defineConfig } from "@playwright/test";

// Captures raw README media; not part of the test suite. Run with `npm run readme:capture`.
export default defineConfig({
  testDir: ".",
  testMatch: "capture.spec.ts",
  outputDir: "../../test-results/readme-media",
  workers: 1,
  timeout: 120_000,
  reporter: "list",
  // README screenshots use the dark (G100) theme only.
  use: { colorScheme: "dark" },
});
