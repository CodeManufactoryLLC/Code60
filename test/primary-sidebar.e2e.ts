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

test("browser: the Projects view opens each project's page as a tab beside the chat tabs", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser);
  try {
    await repository(fixture.directory, "alpha");
    await repository(fixture.directory, "beta");
    const { page } = await fixture.open();
    await page.setViewportSize({ width: 1440, height: 900 });
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "alpha");
    await openProject(page, fixture.directory, "beta");
    const strip = page.getByRole("tablist", { name: "Open tabs", exact: true });
    const tabs = strip.getByRole("tab");
    const preview = strip.locator(".chat-tab[data-preview]");
    await expect(tabs).toHaveCount(1);
    // The chat's tab is kept, so the project page opened next takes a preview tab of its own.
    await tabs.first().dblclick();
    await expect(preview).toHaveCount(0);
    const chatTab = tabs.first();
    const chatName = await chatTab.textContent();

    // The Projects icon changes only the sidebar: no tab opens, the chat stays on show.
    const projectsButton = page.locator("#activity-bar #tab-projects");
    await projectsButton.click();
    const list = page.locator('#navigation-sidebar [aria-label="Projects list"]');
    await expect(list).toBeVisible();
    await expect(page.locator('#navigation-sidebar [aria-label="Chat history"]')).toBeHidden();
    await expect(projectsButton).toHaveAttribute("aria-current", "page");
    await expect(page.locator("#activity-chats")).not.toHaveAttribute("aria-current", "page");
    await expect(tabs).toHaveCount(1);
    await expect(page.locator("#panel-chat")).toBeVisible();
    const row = (name: string) => list.getByRole("button", { name, exact: true });
    await expect(list.locator(".projects-view-item")).toHaveCount(2);

    // A plain click opens the project's page in the preview tab, beside the chat's tab.
    await row("alpha").click();
    await expect(tabs).toHaveCount(2);
    await expect(chatTab).toHaveText(chatName ?? "");
    const alpha = strip.getByRole("tab", { name: "alpha", exact: true });
    await expect(alpha).toHaveAttribute("aria-selected", "true");
    await expect(preview).toHaveCount(1);
    await expect(row("alpha")).toHaveAttribute("aria-current", "page");
    const projects = page.getByRole("main", { name: "Projects", exact: true });
    const panel = page.locator("#panel-projects");
    await expect(
      panel.getByRole("heading", { level: 1, name: "alpha", exact: true }),
    ).toBeVisible();
    // The project page's own tabs stay inside its tab, and the list lives in the sidebar alone.
    const views = projects.getByRole("tablist", { name: "Project views", exact: true });
    await expect(views.getByRole("tab", { name: "Chats", exact: true })).toBeVisible();
    await expect(projects.getByRole("button", { name: "Select Project", exact: true })).toHaveCount(
      0,
    );
    await page.screenshot({ path: info.outputPath("projects-view.png") });

    // Another plain click reuses the preview tab.
    await row("beta").click();
    const beta = strip.getByRole("tab", { name: "beta", exact: true });
    await expect(beta).toHaveAttribute("aria-selected", "true");
    await expect(alpha).toHaveCount(0);
    await expect(tabs).toHaveCount(2);
    // A double-click keeps it, and Ctrl or Command opens a new kept tab beside it.
    await row("beta").dblclick();
    await expect(preview).toHaveCount(0);
    await row("alpha").click({ modifiers: ["ControlOrMeta"] });
    await expect(tabs).toHaveCount(3);
    await expect(alpha).toHaveAttribute("aria-selected", "true");
    await expect(preview).toHaveCount(0);
    // A project whose kept tab is open gets that tab focused, without a duplicate.
    await row("beta").click();
    await expect(beta).toHaveAttribute("aria-selected", "true");
    await expect(tabs).toHaveCount(3);
    await page.screenshot({ path: info.outputPath("projects-view-kept-tabs.png") });
    // Each project's page keeps its own inner tab.
    await views.getByRole("tab", { name: "Issues", exact: true }).click();
    await alpha.click();
    await expect(views.getByRole("tab", { name: "Chats", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await beta.click();
    await expect(views.getByRole("tab", { name: "Issues", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // The chat tab is still open, and takes the area back with its own sidebar view untouched.
    await chatTab.click();
    await expect(page.locator("#panel-chat")).toBeVisible();
    await expect(tabs).toHaveCount(3);

    // A link to the Projects page from Commands still opens it, and shows the Projects view.
    await page.locator("#activity-chats").click();
    await expect(list).toBeHidden();
    await page.getByRole("button", { name: "Commands", exact: true }).click();
    const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
    await palette.getByRole("combobox").fill("Projects");
    await palette
      .getByRole("option", { name: /^Projects\b/ })
      .first()
      .click();
    await expect(projects).toBeVisible();
    await expect(list).toBeVisible();
    await expect(projectsButton).toHaveAttribute("aria-current", "page");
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

    // Settings with no section, opened from Commands, takes the preview tab and points at the
    // Settings list, which the sidebar shows beside it. Its tab closes like any other.
    await page.locator("#activity-chats").click();
    await expect(chats.landmark).toBeVisible();
    const before = await tabs.count();
    await page.getByRole("button", { name: "Commands", exact: true }).click();
    const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
    await palette.getByRole("combobox").fill("Settings");
    await palette
      .getByRole("option", { name: /^Settings(\s|$)/ })
      .first()
      .click();
    const settingsTab = strip.getByRole("tab", { name: "Settings", exact: true });
    await expect(settingsTab).toHaveAttribute("aria-selected", "true");
    await expect(preview.getByRole("tab", { name: "Settings", exact: true })).toHaveCount(1);
    await expect(tabs).toHaveCount(before);
    await expect(page.locator("#panel-settings .settings-list-note")).toHaveText(
      "Choose a setting from the Settings list.",
    );
    await expect(settings).toBeVisible();
    await expect(chats.landmark).toBeHidden();
    await strip.getByRole("button", { name: "Close Settings", exact: true }).click();
    await expect(settingsTab).toHaveCount(0);
    await expect(tabs).toHaveCount(before - 1);
  } finally {
    await fixture.close();
  }
});
