import { defineConfig } from "@playwright/test";
import { PROCESS_CONDITION_WAIT_MS, SERVER_JOURNEY_BUDGET_MS } from "../../test/support/budgets.js";

export default defineConfig({
  projects: [{ name: "nginx" }, { name: "caddy" }],
  workers: 1,
  testDir: "../../test",
  testMatch: "server-private.e2e.ts",
  outputDir: "../../test-results/server-private",
  timeout: SERVER_JOURNEY_BUDGET_MS,
  expect: { timeout: PROCESS_CONDITION_WAIT_MS },
  use: { actionTimeout: PROCESS_CONDITION_WAIT_MS },
});
