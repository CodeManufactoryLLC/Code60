import { defineConfig } from "@playwright/test";
import {
  applyQuarantine,
  loadQuarantine,
  quarantinedFiles,
  quarantineMode,
} from "./scripts/quarantine.mjs";

// Entries are relative to ./test; quarantine entries are repository-relative. Required runs skip
// quarantined files and the non-required quarantine job runs only those.
const testMatch = applyQuarantine(
  [
    "browser-workflow.e2e.ts",
    "mcp-management.e2e.ts",
    "mcp-editing.e2e.ts",
    "mcp-runtime.e2e.ts",
    "mcp-authentication.e2e.ts",
    "mcp-recovery.e2e.ts",
    "development.e2e.ts",
    "browser-features.e2e.ts",
    "control-layout.e2e.ts",
    "file-browser.e2e.ts",
    "chat-tabs.e2e.ts",
    "long-chat.e2e.ts",
    "agent-plan.e2e.ts",
    "renderer-replay.e2e.ts",
    "carbon-tables.e2e.ts",
    "monaco-diff.e2e.ts",
    "navigation-icons.e2e.ts",
    "provider-login.e2e.ts",
    "all-provider-login.e2e.ts",
    "health-check.e2e.ts",
    "alerts.e2e.ts",
    "heartbeat.e2e.ts",
    "usage.e2e.ts",
    "vector-search.e2e.ts",
    "web-server.e2e.ts",
    "terminal.e2e.ts",
    "navigation-performance.e2e.ts",
    "option-cards.e2e.ts",
    "projects-page.e2e.ts",
    "campaigns.e2e.ts",
    "archive.e2e.ts",
    "overlay-stability.e2e.ts",
    "layout-polish.e2e.ts",
    "project-pages-stored.e2e.ts",
    "primary-sidebar.e2e.ts",
    "assistant-tools.e2e.ts",
    "campaign-rules.e2e.ts",
    "worker-slots.e2e.ts",
  ],
  (file) => `test/${file}`,
  quarantinedFiles(loadQuarantine()),
  quarantineMode(),
);

export default defineConfig({
  testDir: "./test",
  outputDir: "test-results/browser",
  testMatch,
  workers: 1,
  timeout: 60_000,
  globalTimeout: 25 * 60_000,
  forbidOnly: Boolean(process.env.CI),
  // A test that passes only on its single retry is reported as flaky, never as a clean pass.
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI
    ? [
        ["list"],
        ["junit", { outputFile: "test-results/reports/playwright.xml" }],
        ["json", { outputFile: "test-results/reports/playwright.json" }],
      ]
    : "list",
  use: { headless: true, trace: "retain-on-failure" },
});
