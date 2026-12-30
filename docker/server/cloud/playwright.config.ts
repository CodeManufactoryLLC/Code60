import { defineConfig } from "@playwright/test";
import {
  PROCESS_CONDITION_WAIT_MS,
  SERVER_JOURNEY_BUDGET_MS,
} from "../../../test/support/budgets.js";

export default defineConfig({
  workers: 1,
  testDir: "../../../test",
  testMatch: "server-cloud.e2e.ts",
  outputDir: "../../../test-results/server-cloud",
  timeout: SERVER_JOURNEY_BUDGET_MS,
  expect: { timeout: PROCESS_CONDITION_WAIT_MS },
  use: { actionTimeout: PROCESS_CONDITION_WAIT_MS, trace: "off", video: "off", screenshot: "off" },
});
