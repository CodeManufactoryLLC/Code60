import { defineConfig } from "@playwright/test";

// Captures README screenshots; not part of the test suite. Run with `npm run readme:media`.
export default defineConfig({
  testDir: ".",
  testMatch: "capture.spec.ts",
  outputDir: "../../test-results/readme-media",
  workers: 1,
  timeout: 180_000,
  reporter: "list",
  // README screenshots use the dark (G100) theme only.
  use: { colorScheme: "dark" },
});
