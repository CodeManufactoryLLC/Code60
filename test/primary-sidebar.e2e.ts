import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
  createDatabase,
  newProjectSession,
  onboard,
  openCampaigns,
  openChat,
  openProject,
} from "./fixtures/browser-actions.js";
import { browserApp } from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";
import { CAMPAIGN_JOURNEY_BUDGET_MS } from "./support/budgets.js";

test.describe.configure({ timeout: CAMPAIGN_JOURNEY_BUDGET_MS });

/** A committed repository named `name` inside the fixture's folder. */
async function repository(directory: string, name: string) {
  const repo = join(directory, name);
  await mkdir(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  commitFixture(repo);
}

/** The Primary Sidebar's shown view: its landmark, and the list that scrolls inside it. */
const view = (page: Page, name: "Chat history" | "Campaigns history") => {
  const landmark = page.locator(`#navigation-sidebar [aria-label="${name}"]`);
  return { landmark, content: landmark.locator("cds-aichat-history-content") };
};

test("browser: the Activity Bar swaps the Primary Sidebar's view, and each view keeps its scroll and disclosures", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser, ["--session-info", "--campaign"]);
  try {
    await repository(fixture.directory, "alpha");
    await repository(fixture.directory, "beta");
    const { page } = await fixture.open();
    await page.setViewportSize({ width: 1440, height: 900 });
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "alpha");
    await openProject(page, fixture.directory, "beta");
    for (let index = 0; index < 8; index += 1) await newProjectSession(page, "alpha");
    await openChat(page);

    const chats = view(page, "Chat history");
    const campaigns = view(page, "Campaigns history");
    const chatsButton = page.locator("#activity-chats");
    const campaignsButton = page.locator("#activity-campaigns");
    const rail = page.locator("#navigation-sidebar .chat-history-rail");
    await expect(chats.landmark).toBeVisible();
    await expect(chatsButton).toHaveAttribute("aria-current", "page");

    // Chat History: collapse one project, and scroll the list to its end in a short window.
    const beta = page.locator('cds-aichat-history-panel-menu[data-history-group="beta"]');
    await beta.locator('button[part="expando"]').click();
    await expect(beta).not.toHaveAttribute("expanded", "");
    await page.setViewportSize({ width: 1440, height: 420 });
    await expect
      .poll(() => chats.content.evaluate((element) => element.scrollHeight > element.clientHeight))
      .toBe(true);
    await chats.content.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
    const chatsScroll = await chats.content.evaluate((element) => element.scrollTop);
    expect(chatsScroll).toBeGreaterThan(0);
    const width = (await rail.boundingBox())?.width;

    // Campaigns replaces it in the same place, at the same width. The window grows only once
    // Chat History is hidden, so its list keeps the scroll it had.
    const section = await openCampaigns(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(chats.landmark).toBeHidden();
    await expect(campaignsButton).toHaveAttribute("aria-current", "page");
    await expect(chatsButton).not.toHaveAttribute("aria-current", "page");
    expect((await rail.boundingBox())?.width).toBe(width);
    await section.getByRole("button", { name: "Create Campaign", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create Campaign" });
    await dialog.getByLabel("What do you want to do?").fill("Export orders as CSV");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const row = (name: string | RegExp) => section.getByRole("button", { name });
    await expect(row(/^Orders export, Needs you/)).toBeVisible();
    // Campaigns: fold the campaign's card away.
    await expect(section.getByRole("tablist")).toHaveCount(1);
    await row("Collapse").click();
    await expect(section.getByRole("tablist")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("campaigns-view.png") });

    // Back on Chat History, the list is where it was left, and the project stays collapsed.
    await page.setViewportSize({ width: 1440, height: 420 });
    await chatsButton.click();
    await expect(chats.landmark).toBeVisible();
    await expect(campaigns.landmark).toBeHidden();
    await expect(chatsButton).toHaveAttribute("aria-current", "page");
    await expect(beta).not.toHaveAttribute("expanded", "");
    await expect
      .poll(() => chats.content.evaluate((element) => element.scrollTop))
      .toBe(chatsScroll);
    await page.screenshot({ path: info.outputPath("chats-view.png") });

    // And Campaigns still shows its card folded.
    await page.setViewportSize({ width: 1440, height: 900 });
    await campaignsButton.click();
    await expect(campaigns.landmark).toBeVisible();
    await expect(row(/^Orders export/).first()).toBeVisible();
    await expect(section.getByRole("tablist")).toHaveCount(0);

    // Hiding the sidebar keeps the shown view; showing it again brings the same view back.
    const dock = page.locator("#navigation-dock-button");
    await dock.click();
    await expect(page.locator("#navigation-sidebar")).toBeHidden();
    await page.screenshot({ path: info.outputPath("collapsed.png") });
    await dock.click();
    await expect(campaigns.landmark).toBeVisible();
    await expect(section.getByRole("tablist")).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});
