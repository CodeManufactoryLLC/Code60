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
  openSettingsPage,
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

test("browser: the Relay icon shows Relay's chat in the Primary Sidebar, with no Ask drawer anywhere, and Open in Chats opens it as a main tab", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser, ["--session-info"]);
  try {
    await repository(fixture.directory, "alpha");
    const { page } = await fixture.open();
    await page.setViewportSize({ width: 1440, height: 900 });
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "alpha");
    await newProjectSession(page, "alpha");
    await expect(page.locator("#panel-chat")).toBeVisible();
    const strip = page.getByRole("tablist", { name: "Open tabs", exact: true });
    const tabs = strip.getByRole("tab");
    const selected = strip.locator('[role="tab"][aria-selected="true"]');
    await expect(selected).toHaveCount(1);
    const count = await tabs.count();
    const chatName = await selected.textContent();
    const drawers = page.locator("#ask-drawer, .ask-drawer");
    const history = page.locator('#navigation-sidebar [aria-label="Chat history"]');

    // The Relay icon changes only the Primary Sidebar: Relay's chat shows there, no tab opens,
    // and the project chat stays on show beside it.
    const relayButton = page.locator('#activity-bar [data-activity-item="relay"]');
    await relayButton.click();
    const relay = page.locator("#navigation-sidebar #relay-view");
    await expect(relay).toBeVisible();
    await expect(relayButton).toHaveAttribute("aria-current", "page");
    await expect(history).toBeHidden();
    await expect(relay.getByRole("heading", { name: "Relay", exact: true })).toBeVisible();
    await expect(drawers).toHaveCount(0);
    await expect(page.getByRole("complementary", { name: "Ask", exact: true })).toHaveCount(0);
    await expect(tabs).toHaveCount(count);
    await expect(selected).toHaveText(chatName ?? "");
    await expect(page.locator("#panel-chat")).toBeVisible();
    const composer = relay.getByRole("textbox", { name: "Message", exact: true });
    await expect(composer).toBeFocused();

    // Relay's conversation and draft survive another view and back.
    await composer.fill("First message to Relay");
    await composer.press("Enter");
    await expect(relay.locator(".event.prompt")).toHaveCount(1);
    await composer.fill("A draft kept for later");
    await page.screenshot({ path: info.outputPath("relay-view.png") });
    await page.locator("#activity-chats").click();
    await expect(history).toBeVisible();
    await expect(relay).toBeHidden();
    await expect(drawers).toHaveCount(0);
    await relayButton.click();
    await expect(relay).toBeVisible();
    await expect(composer).toHaveValue("A draft kept for later");
    await expect(relay.locator(".event.prompt")).toHaveCount(1);

    // Mod+K, Ask's shortcut, and Commands both show the same view and open no tab.
    await page.locator("#activity-chats").click();
    await expect(relay).toBeHidden();
    await page.locator("#activity-chats").focus();
    await page.keyboard.press("ControlOrMeta+KeyK");
    await expect(relay).toBeVisible();
    await expect(composer).toBeFocused();
    await page.locator("#activity-chats").click();
    await page.getByRole("button", { name: "Commands", exact: true }).click();
    const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
    await palette.getByRole("combobox").fill("Show Relay");
    await palette.getByRole("option", { name: /^Show Relay\b/ }).click();
    await expect(relay).toBeVisible();
    await expect(tabs).toHaveCount(count);
    await expect(drawers).toHaveCount(0);

    // Open in Chats opens Relay as a main tab, and the sidebar goes back to Chat History.
    await relay.getByRole("button", { name: "Open in Chats", exact: true }).click();
    await expect(selected).toHaveText(/Relay/);
    await expect(
      page.locator("#panel-chat").getByRole("heading", { level: 1, name: "Relay", exact: true }),
    ).toBeVisible();
    await expect(history).toBeVisible();
    await expect(relay).toBeHidden();
    await expect(drawers).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("relay-main-tab.png") });

    // On Mission Control, which keeps its own column, asking for Relay shows the sidebar's Relay
    // view on that page with focus in its message box, until another page opens.
    await openSettingsPage(page, "Mission Control");
    await expect(page.locator(".mission-control-workbench")).toBeVisible();
    await expect(page.locator("#navigation-sidebar")).toBeHidden();
    await expect(relayButton).not.toHaveAttribute("aria-current", "page");
    await relayButton.click();
    await expect(relay).toBeVisible();
    await expect(page.locator(".mission-control-workbench")).toBeVisible();
    await expect(composer).toBeFocused();
    await expect(relayButton).toHaveAttribute("aria-current", "page");
    await expect(drawers).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("relay-mission-control.png") });
    await page.locator("#activity-chats").click();
    await expect(history).toBeVisible();
    await openSettingsPage(page, "Mission Control");
    await expect(page.locator("#navigation-sidebar")).toBeHidden();
    await page.getByRole("button", { name: "Commands", exact: true }).focus();
    await page.keyboard.press("ControlOrMeta+KeyK");
    await expect(relay).toBeVisible();
    await expect(composer).toBeFocused();
  } finally {
    await fixture.close();
  }
});
