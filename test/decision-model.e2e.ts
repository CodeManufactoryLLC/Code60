import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { expandNavigation } from "./fixtures/browser-actions.js";
import { browserApp, onboard } from "./fixtures/browser-app.js";
import {
  DECISION_MODEL_JOURNEY_BUDGET_MS,
  DECISION_MODEL_LOAD_BUDGET_MS,
} from "./support/budgets.js";

// The first decision loads 1.7 GB of model files from a cold disk.
test.describe.configure({ timeout: DECISION_MODEL_JOURNEY_BUDGET_MS });
// Packages and the default `prepare:models` leave the decision model out; only a checkout that ran
// `npm run prepare:decision-model` has it.
test.skip(
  !existsSync("models/desplega/laya-onnx/english/fp32/encoder.onnx"),
  "Run npm run prepare:decision-model to test the Decision Model page with the real model.",
);

test("browser: the Decision Model page answers a question with the bundled model", async ({
  browser,
}) => {
  const fixture = await browserApp(browser, [], false);
  const errors: string[] = [];
  try {
    const { page } = await fixture.open();
    page.on("pageerror", (error) => errors.push(error.message));
    await onboard(page);
    await expandNavigation(page, "Experiments");
    await page.locator("#tab-decision-model").click();
    const main = page.getByRole("main", { name: "Decision Model", exact: true });
    await expect(page.getByRole("heading", { name: "Decision Model", exact: true })).toBeVisible();
    await expect(main.locator(".decision-summary").first()).toContainText(
      "Laya English (FP32, CPU)",
    );
    await expect(main.locator(".decision-summary").first()).toContainText("Not loaded");

    // The form starts with an example: a failed test run and three possible next steps.
    await main.getByRole("button", { name: "Decide", exact: true }).click();
    const result = main.getByRole("region", { name: "Decision", exact: true });
    await expect(result).toContainText("Answer: fix", { timeout: DECISION_MODEL_LOAD_BUDGET_MS });
    const rows = result.getByRole("row");
    await expect(rows).toHaveCount(4);
    for (const label of ["retry", "fix", "escalate"])
      await expect(result.getByRole("rowheader", { name: label, exact: true })).toBeVisible();
    await expect(main.locator(".decision-summary").first()).toContainText("Loaded in memory");

    // A yes-or-no question reuses the loaded model.
    await main.getByLabel("Answer type").selectOption("boolean");
    await expect(result).toBeHidden();
    await expect(main.getByLabel("Options, one on each line")).toBeHidden();
    await main.getByRole("button", { name: "Decide", exact: true }).click();
    await expect(result).toContainText("Answer: Yes");

    // An incomplete form explains what it needs and does not call the model.
    await main.getByLabel("Answer type").selectOption("choice");
    await main.getByLabel("Options, one on each line").fill("only");
    await main.getByRole("button", { name: "Decide", exact: true }).click();
    await expect(main).toContainText("Enter 2 to 20 options, one on each line.");
    expect(errors).toEqual([]);
  } finally {
    await fixture.close();
  }
});
