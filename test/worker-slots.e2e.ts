import { expect, type Locator, test } from "@playwright/test";
import type { WorkerSlotsSnapshot } from "../src/contracts/worker-slots.js";
import { createDatabase, onboard, openChat } from "./fixtures/browser-actions.js";
import { browserApp } from "./fixtures/browser-app.js";
import { CAMPAIGN_JOURNEY_BUDGET_MS } from "./support/budgets.js";

test.describe.configure({ timeout: CAMPAIGN_JOURNEY_BUDGET_MS });

/** Realistic owners for the screenshot; the backend's own reading comes first, unstubbed. */
function sample(now: number): WorkerSlotsSnapshot {
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  return {
    at: new Date(now).toISOString(),
    totalLiveWorkers: 6,
    scheduledJobs: { waiting: null },
    note: "",
    owners: [
      {
        kind: "relay",
        name: "Relay",
        campaign: null,
        project: null,
        used: 2,
        limit: 4,
        lastRefusal: null,
        holders: [
          {
            name: "amber-otter",
            provider: "claude",
            status: "running",
            holdsSlot: true,
            heldSince: ago(42),
            waiting: null,
          },
          {
            name: "quiet-heron",
            provider: "codex",
            status: "preparing",
            holdsSlot: true,
            heldSince: ago(0.4),
            waiting: "checkpointing",
          },
        ],
      },
      {
        kind: "assistant",
        name: "Release Notes",
        campaign: "Launch",
        project: null,
        used: 1,
        limit: 4,
        lastRefusal: null,
        holders: [
          {
            name: "Changelog writer",
            provider: "claude",
            status: "idle",
            holdsSlot: true,
            heldSince: ago(18),
            waiting: null,
          },
        ],
      },
      {
        kind: "project_chat",
        name: "Fix checkout totals",
        campaign: null,
        project: "shop",
        used: 1,
        limit: 1,
        lastRefusal: { at: ago(3), reason: "owner_slots_full" },
        holders: [
          {
            name: "Reviewer",
            provider: "claude",
            status: "running",
            holdsSlot: true,
            heldSince: ago(75),
            waiting: null,
          },
          {
            name: "lumen-fox",
            provider: "claude",
            status: "paused",
            holdsSlot: false,
            heldSince: ago(30),
            waiting: "paused_by_user",
          },
        ],
      },
      {
        kind: "batch",
        name: "Batch",
        campaign: null,
        project: "shop",
        used: 2,
        limit: 2,
        lastRefusal: null,
        holders: [
          {
            name: "north-wren",
            provider: "codex",
            status: "running",
            holdsSlot: true,
            heldSince: ago(9),
            waiting: null,
          },
          {
            name: "sable-lynx",
            provider: "codex",
            status: "running",
            holdsSlot: true,
            heldSince: ago(9),
            waiting: null,
          },
          ...Array.from({ length: 17 }, (_, index) => ({
            name: index === 0 ? null : `Queued worker ${index}`,
            provider: "codex",
            status: "queued" as const,
            holdsSlot: false,
            heldSince: null,
            waiting: "batch_slots_full" as const,
          })),
        ],
      },
    ],
  };
}

test("browser: Sessions shows worker slots from the backend, live, compact and labelled", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser, ["--session-info"], false);
  const shot = async (name: string, target: Locator) => {
    const path = info.outputPath(`${name}.png`);
    await target.screenshot({ path });
    await info.attach(name, { path, contentType: "image/png" });
  };
  try {
    const { page } = await fixture.open();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await onboard(page);
    await createDatabase(page, fixture.directory);
    const openSessions = async () => {
      await page.getByRole("button", { name: "Commands", exact: true }).click();
      const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
      await palette.getByRole("combobox").fill("Sessions");
      await palette
        .getByRole("option", { name: /Sessions/ })
        .first()
        .click();
    };
    await openSessions();
    const sessions = page.getByRole("main", { name: "Sessions", exact: true });
    const slots = sessions.getByRole("region", { name: "Worker slots", exact: true });
    // The backend's own reading: nothing holds a slot yet, so one quiet line.
    await expect(slots.getByRole("heading", { name: "Worker slots", exact: true })).toBeVisible();
    await expect(slots.getByText("No worker holds a slot.", { exact: true })).toBeVisible();
    await expect(slots.locator(".cds--structured-list")).toHaveCount(0);
    await shot("worker-slots-empty", slots);

    // Exercise a busy host with enough workers to overflow the available height.
    await page.route("**/api/operation", async (route) => {
      if (route.request().postDataJSON()?.operation === "worker-slots")
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(sample(Date.now())),
        });
      else await route.continue();
    });
    // Coming back to Sessions reads again (as does each new pushed snapshot revision).
    await openChat(page);
    await openSessions();
    await expect(slots).toContainText("Total live workers: 6");
    await expect(slots).toContainText("Fix checkout totals");
    await expect(slots).toContainText("Refused 3 min ago: all its slots were in use");
    await expect(slots).toContainText("Waiting for a free batch slot");
    await expect(slots).toContainText("Paused by you");
    // The section stays a strip above the table, which keeps the rest of the page.
    const table = sessions.getByRole("table", { name: "Sessions", exact: true });
    await expect(table).toBeInViewport();
    const last = slots.getByText("Queued worker 16", { exact: true });
    await expect(last).not.toBeInViewport();
    await slots.focus();
    await page.keyboard.press("End");
    await expect(last).toBeInViewport();
    await expect(table).toBeInViewport();
    await page.keyboard.press("Home");
    await expect(slots.getByRole("heading", { name: "Worker slots" })).toBeInViewport();
    const [strip, rows] = await Promise.all([slots.boundingBox(), table.boundingBox()]);
    expect(strip && rows && strip.y + strip.height <= rows.y).toBe(true);
    await shot("worker-slots", slots);
    await shot("worker-slots-page", sessions);
    expect(errors).toEqual([]);
  } finally {
    await fixture.close();
  }
});
