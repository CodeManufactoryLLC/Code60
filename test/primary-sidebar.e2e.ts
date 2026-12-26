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

test("browser: Settings in the Activity Bar shows its list in the Primary Sidebar, and each entry opens as a tab beside the chats", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser);
  try {
    await repository(fixture.directory, "alpha");
    const { page } = await fixture.open();
    await page.setViewportSize({ width: 1440, height: 900 });
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "alpha");
    const strip = page.getByRole("tablist", { name: "Open tabs", exact: true });
    const tabs = strip.getByRole("tab");
    await expect(tabs).toHaveCount(1);
    const chatTab = tabs.first();
    // Keep the chat's tab, so a Settings entry takes a preview tab of its own beside it.
    await chatTab.dblclick();
    await expect(strip.locator(".chat-tab[data-preview]")).toHaveCount(0);
    const chats = view(page, "Chat history");
    await expect(chats.landmark).toBeVisible();

    // The Settings icon shows the Settings list in the Primary Sidebar; the shown tab stays.
    const settingsButton = page.locator("#tab-settings");
    await settingsButton.click();
    const settings = page.locator('#navigation-sidebar nav[aria-label="Settings"]');
    await expect(settings).toBeVisible();
    await expect(chats.landmark).toBeHidden();
    await expect(settingsButton).toHaveAttribute("aria-current", "page");
    await expect(tabs).toHaveCount(1);
    await expect(chatTab).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#panel-chat")).toBeVisible();
    const entry = (label: string) =>
      settings.getByRole("button", { name: `Open ${label}`, exact: true });
    await expect(entry("Appearance")).toBeVisible();
    await page.screenshot({ path: info.outputPath("settings-view-chat-tab.png") });

    // Appearance opens in a preview tab beside the chat, and its entry is marked.
    await entry("Appearance").click();
    await expect(tabs).toHaveCount(2);
    const appearance = strip.getByRole("tab", { name: "Appearance", exact: true });
    await expect(appearance).toHaveAttribute("aria-selected", "true");
    // It is the one preview tab (italic).
    const preview = strip.locator(".chat-tab[data-preview]");
    await expect(preview).toHaveCount(1);
    await expect(preview.getByRole("tab", { name: "Appearance", exact: true })).toHaveCount(1);
    await expect(page.locator("#panel-settings-appearance")).toBeVisible();
    await expect(entry("Appearance")).toHaveAttribute("aria-current", "page");
    // The Settings page has no list of its own: the list lives in the sidebar.
    await expect(page.locator("#panel-settings .navigation-list")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("settings-view-appearance-preview.png") });

    // A plain click on another entry reuses the preview tab; a double-click keeps it.
    await entry("Text").click();
    await expect(tabs).toHaveCount(2);
    const text = strip.getByRole("tab", { name: "Text", exact: true });
    await expect(text).toHaveAttribute("aria-selected", "true");
    await entry("Text").dblclick();
    await expect(strip.locator(".chat-tab[data-preview]")).toHaveCount(0);
    // A modified click opens a new kept tab.
    await entry("Appearance").click({ modifiers: ["ControlOrMeta"] });
    await expect(tabs).toHaveCount(3);
    await expect(appearance).toHaveAttribute("aria-selected", "true");
    await expect(strip.locator(".chat-tab[data-preview]")).toHaveCount(0);
    // A destination with a kept tab focuses that tab.
    await entry("Text").click();
    await expect(tabs).toHaveCount(3);
    await expect(text).toHaveAttribute("aria-selected", "true");

    // Back on the chat, the sidebar stays on Settings.
    await chatTab.click();
    await expect(page.locator("#panel-chat")).toBeVisible();
    await expect(settings).toBeVisible();
    await expect(settings.locator('[aria-current="page"]')).toHaveCount(0);

    // A link that opens a page Settings lists, here the backend mark, shows the Settings list.
    await page.locator("#activity-chats").click();
    await expect(chats.landmark).toBeVisible();
    await page.locator("#navigation-sidebar .backend-status").click();
    await expect(page.locator("#panel-system-manager")).toBeVisible();
    await expect(settings).toBeVisible();
    await expect(entry("Services")).toHaveAttribute("aria-current", "page");
  } finally {
    await fixture.close();
  }
});
