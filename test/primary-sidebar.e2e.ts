import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { loadedProjects } from "../src/bridge/index.js";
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
import { CAMPAIGN_JOURNEY_BUDGET_MS, PROCESS_CONDITION_WAIT_MS } from "./support/budgets.js";

test.describe.configure({ timeout: CAMPAIGN_JOURNEY_BUDGET_MS });

/** A committed repository named `name` inside the fixture's folder, with `readme` if given. */
async function repository(directory: string, name: string, readme?: string) {
  const repo = join(directory, name);
  await mkdir(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  if (readme !== undefined) {
    await writeFile(join(repo, "README.md"), readme);
    execFileSync("git", ["add", "README.md"], { cwd: repo });
  }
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
    await page.getByRole("button", { name: "Create Campaign", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create Campaign" });
    await dialog.getByLabel("What do you want to do?").fill("Export orders as CSV");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const row = (name: string | RegExp) => section.getByRole("button", { name });
    await expect(row("Orders export, Open Campaign Manager")).toHaveAttribute(
      "aria-description",
      /Needs you/,
    );
    // Campaigns: fold the campaign's accordion away.
    const folded = section.getByRole("group", { name: "Assistants", exact: true });
    await expect(folded).toBeVisible();
    await row("Collapse Orders export").click();
    await expect(folded).toBeHidden();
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

    // And Campaigns still shows its accordion folded.
    await page.setViewportSize({ width: 1440, height: 900 });
    await campaignsButton.click();
    await expect(campaigns.landmark).toBeVisible();
    await expect(row(/^Orders export/).first()).toBeVisible();
    await expect(folded).toBeHidden();

    // Hiding the sidebar keeps the shown view; showing it again brings the same view back.
    const dock = page.locator("#navigation-dock-button");
    await dock.click();
    await expect(page.locator("#navigation-sidebar")).toBeHidden();
    await page.screenshot({ path: info.outputPath("collapsed.png") });
    await dock.click();
    await expect(campaigns.landmark).toBeVisible();
    await expect(folded).toBeHidden();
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

test("browser: Search lists its results in the Primary Sidebar and opens each result or citation as a tab", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser);
  try {
    for (const name of ["alpha", "beta"])
      await repository(fixture.directory, name, `${name} sidebar search evidence\n`);
    const { page } = await fixture.open();
    await page.setViewportSize({ width: 1440, height: 900 });
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "alpha");
    await openProject(page, fixture.directory, "beta");
    await openChat(page);
    const strip = page.getByRole("tablist", { name: "Open tabs", exact: true });
    const tabs = strip.getByRole("tab");
    const previews = strip.locator(".chat-tab[data-preview]");
    await expect(tabs).not.toHaveCount(0);
    const before = await tabs.count();
    const selected = async () =>
      (await strip.locator('[role="tab"][aria-selected="true"]').getAttribute("id")) ?? "";
    const shownBefore = await selected();

    // The Search icon changes only the Primary Sidebar (O3): no tab opens, and the field is ready.
    const searchButton = page
      .locator("#activity-bar")
      .getByRole("button", { name: "Search", exact: true });
    await searchButton.click();
    const search = page.locator("#navigation-sidebar #search-view");
    await expect(search).toBeVisible();
    await expect(searchButton).toHaveAttribute("aria-current", "page");
    await expect(page.locator('#navigation-sidebar [aria-label="Chat history"]')).toBeHidden();
    const query = search.getByRole("searchbox", { name: "Query", exact: true });
    await expect(query).toBeFocused();
    await expect(page.locator("#panel-search")).toHaveCount(0);
    await expect(tabs).toHaveCount(before);
    expect(await selected()).toBe(shownBefore);

    await query.fill("sidebar search evidence");
    await query.press("Enter");
    const results = search.getByRole("list", { name: "Search results", exact: true });
    await expect(results).toContainText("alpha");
    await expect(results).toContainText("beta");
    const title = (name: string) =>
      results
        .getByRole("listitem")
        .filter({ hasText: name })
        .locator(".search-result-title button")
        .first();
    // The project whose chat the selected tab shows: a file result opens its project's chat, with
    // the file chosen in that chat's File Explorer.
    const shownProject = async () => {
      const id = await strip
        .locator('[role="tab"][aria-selected="true"]')
        .getAttribute("data-chat-tab");
      const snapshot = await page.evaluate(() => window.code60.snapshot());
      const chat = snapshot.chats.find(
        (entry) => entry.conversationId === id || entry.run?.id === id,
      );
      const project = loadedProjects(snapshot).find((entry) => entry.id === chat?.projectId);
      return project?.path.split("/").at(-1);
    };

    // A plain click opens the result in the one preview tab; the results stay in the sidebar.
    await title("alpha").click();
    await expect.poll(shownProject).toBe("alpha");
    await expect(previews).toHaveCount(1);
    const opened = await tabs.count();
    expect(opened).toBeLessThanOrEqual(before + 1);
    await expect(results).toBeVisible();
    await expect(query).toHaveValue("sidebar search evidence");
    await page.screenshot({ path: info.outputPath("search-view-result-tab.png") });

    // A Ctrl or Command click opens a new kept tab beside it, leaving the preview tab alone.
    await title("beta").click({ modifiers: ["ControlOrMeta"] });
    await expect.poll(shownProject).toBe("beta");
    await expect(tabs).toHaveCount(opened + 1);
    await expect(previews).toHaveCount(1);
    await expect(results).toBeVisible();

    // A citation in the overview opens its source as a tab too, and the results stay. From the
    // other project's tab, the citation focuses its own project's tab rather than adding one.
    const citation = search.locator(".search-overview .search-citation").first();
    await expect(citation).toBeVisible();
    const cited = (await citation.getAttribute("aria-label"))?.match(/\((\w+)\)$/)?.[1];
    expect(["alpha", "beta"]).toContain(cited);
    if (cited === "beta") {
      await tabs.first().click();
      await expect.poll(shownProject).toBe("alpha");
    }
    await citation.click();
    await expect.poll(shownProject).toBe(cited);
    await expect(tabs).toHaveCount(opened + 1);
    await expect(results).toBeVisible();
    await expect(page.locator("#panel-search")).toHaveCount(0);

    // A double-click keeps the tab its result opened.
    await title("alpha").dblclick();
    await expect.poll(shownProject).toBe("alpha");
    await expect(previews).toHaveCount(0);
    await expect(results).toBeVisible();
    await page.screenshot({ path: info.outputPath("search-view-results.png") });

    // Back on Chat History and back again, the results are where they were left.
    await page.locator("#activity-chats").click();
    await expect(search).toBeHidden();
    await searchButton.click();
    await expect(results).toContainText("alpha");
    await expect(query).toHaveValue("sidebar search evidence");

    // A saved destination on the removed Retrieval Tests page, which opened Search, shows the
    // Search view and its field instead of a page (I1).
    await page.evaluate(
      (key) => localStorage.setItem(key, JSON.stringify({ page: "rag" })),
      `code60.resume.${JSON.stringify(join(fixture.directory, "projects.sqlite"))}`,
    );
    await page.reload();
    await expect(search).toBeVisible();
    await expect(query).toBeFocused();
    await expect(page.locator("#panel-search")).toHaveCount(0);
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

    // A link that opens a page Settings lists, here the backend mark in the app header, shows the Settings list.
    await page.locator("#activity-chats").click();
    await expect(chats.landmark).toBeVisible();
    await page.locator(".product-header .backend-status").click();
    await expect(page.locator("#panel-system-manager")).toBeVisible();
    await expect(settings).toBeVisible();
    await expect(entry("Services")).toHaveAttribute("aria-current", "page");

    // Customize in the shortcuts overlay links to Keyboard Shortcuts: with that page already
    // on show and Search in the sidebar (which leaves the tab alone), the sidebar still shows
    // the Settings list.
    await entry("Keyboard Shortcuts").click();
    const shortcuts = page.locator("#panel-settings-keyboard-shortcuts");
    await expect(shortcuts).toBeVisible();
    const searchButton = page.locator('#activity-bar [data-activity-item="search"]');
    await searchButton.click();
    await expect(settings).toBeHidden();
    await expect(shortcuts).toBeVisible();
    await searchButton.focus();
    await page.keyboard.press("ControlOrMeta+Slash");
    const reference = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await reference.getByRole("button", { name: "Customize", exact: true }).click();
    await expect(reference).toHaveCount(0);
    await expect(settings).toBeVisible();
    await expect(entry("Keyboard Shortcuts")).toHaveAttribute("aria-current", "page");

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
    // At the narrowest sidebar the message box's controls still fit beside each other.
    await page.getByRole("separator", { name: "Resize sidebar", exact: true }).press("Home");
    await page.screenshot({ path: info.outputPath("relay-view-narrow.png") });
    const crowding = await relay.locator(".chat-composer").evaluate((box) => {
      const outer = box.getBoundingClientRect();
      const controls = [
        ...box.querySelectorAll<HTMLElement>(".chat-composer-actions :is(button, [role='button'])"),
      ]
        .map((control) => ({
          name: control.getAttribute("aria-label") ?? control.textContent?.trim() ?? "",
          rect: control.getBoundingClientRect(),
        }))
        .filter(({ rect }) => rect.width > 0 && rect.height > 0);
      const overlap = (a: DOMRect, b: DOMRect) =>
        Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
        Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
      return {
        count: controls.length,
        outside: controls
          .filter(
            ({ rect }) =>
              rect.left < outer.left - 0.5 ||
              rect.right > outer.right + 0.5 ||
              rect.top < outer.top - 0.5 ||
              rect.bottom > outer.bottom + 0.5,
          )
          .map(({ name }) => name),
        overlapping: controls.flatMap((a, index) =>
          controls
            .slice(index + 1)
            .filter((b) => overlap(a.rect, b.rect))
            .map((b) => `${a.name} / ${b.name}`),
        ),
      };
    });
    expect(crowding.count).toBeGreaterThan(1);
    expect(crowding).toEqual({ count: crowding.count, outside: [], overlapping: [] });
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

    // With the sidebar hidden, Mod+K shows it again with Relay in it, and opens no tab.
    await page.locator("#activity-chats").click();
    await page.locator("#navigation-dock-button").click();
    await expect(page.locator("#navigation-sidebar")).toBeHidden();
    await page.getByRole("button", { name: "Commands", exact: true }).focus();
    await page.keyboard.press("ControlOrMeta+KeyK");
    await expect(page.locator("#navigation-sidebar")).toBeVisible();
    await expect(relay).toBeVisible();
    await expect(composer).toBeFocused();
    await expect(relayButton).toHaveAttribute("aria-current", "page");
    await expect(tabs).toHaveCount(count);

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

    // Relay sits beside any page: switching chat tabs leaves its view showing.
    await selected.dblclick();
    await page.locator('cds-aichat-history-panel-item[name="Chat 1"]').click();
    await expect(selected).toHaveText(/Chat 1/);
    await relayButton.click();
    await expect(relay).toBeVisible();
    await strip.getByRole("tab", { name: /Relay/ }).click();
    await expect(selected).toHaveText(/Relay/);
    await expect(relay).toBeVisible();
    await expect(relayButton).toHaveAttribute("aria-current", "page");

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

/**
 * Where each column of a campaign's accordion starts and ends in its rows: every icon and label,
 * every section label, and the right edge of every count, chevron and +.
 */
const accordionColumns = (page: Page) =>
  page.locator("#navigation-sidebar .campaign-card").evaluate((card) => {
    const left = (selector: string) =>
      [...card.querySelectorAll(selector)]
        .filter((node) => (node as HTMLElement).offsetParent !== null)
        .map((node) => Math.round(node.getBoundingClientRect().left));
    const right = (selector: string) =>
      [...card.querySelectorAll(selector)]
        .filter((node) => (node as HTMLElement).offsetParent !== null)
        .map((node) => Math.round(node.getBoundingClientRect().right));
    // Non-agent rows keep the base column; section agents and top-level subagents indent by
    // 0.75rem, and subagents beneath a section's agent indent a further 0.5in.
    const base = ".campaign-row:not(.campaign-agent .campaign-row)";
    const sectionAgent =
      ".campaign-section .campaign-agent:not([data-nested]) > .campaign-line > .campaign-row";
    const topNested =
      ".campaign-card-body > .campaign-rows > .campaign-agent[data-nested] > .campaign-line > .campaign-row";
    const sectionNested =
      ".campaign-section .campaign-agent[data-nested] > .campaign-line > .campaign-row";
    return {
      icons: left(`${base} .campaign-row-icon`),
      labels: left(`${base} .campaign-row-name`),
      agentIcons: left(`${sectionAgent} .campaign-row-icon`),
      agentLabels: left(`${sectionAgent} .campaign-row-name`),
      topNestedArrows: left(`${topNested} .campaign-row-arrow`),
      topNestedIcons: left(`${topNested} .campaign-row-icon`),
      topNestedLabels: left(`${topNested} .campaign-row-name`),
      sectionNestedArrows: left(`${sectionNested} .campaign-row-arrow`),
      sectionNestedIcons: left(`${sectionNested} .campaign-row-icon`),
      sectionNestedLabels: left(`${sectionNested} .campaign-row-name`),
      sections: left(".campaign-section-label"),
      ends: [
        ...right(".campaign-row-detail"),
        ...right(".campaign-toggle > svg"),
        ...right(".campaign-section-add > svg"),
      ],
    };
  });

test("browser: each campaign is one accordion with its manager, assistants, pull requests and tasks in fixed columns", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser, ["--session-info", "--campaign"]);
  try {
    await repository(fixture.directory, "shop");
    const { page } = await fixture.open();
    await page.setViewportSize({ width: 1440, height: 900 });
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "shop");
    const section = await openCampaigns(page);
    const row = (name: string | RegExp) => section.getByRole("button", { name });
    await page.getByRole("button", { name: "Create Campaign", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create Campaign" });
    await dialog.getByLabel("What do you want to do?").fill("Export orders as CSV");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const question = page
      .locator(".orchestration-chat-page:visible")
      .getByRole("region", { name: "Question from the Work Owner" });
    await expect(question).toBeVisible();
    // While it waits on the person, its header says so before the chevron, folded or not.
    const attention = (scope: Locator) =>
      scope.locator(".campaign-card-header .campaign-attention");
    await expect(attention(section)).toHaveText("Needs you");
    await row("Collapse Orders export").click();
    await expect(attention(section)).toBeVisible();
    await page.mouse.move(0, 0);
    const marked = info.outputPath("campaign-accordion-needs-you-default-light.png");
    await page.screenshot({ path: marked });
    await info.attach("campaign-accordion-needs-you-default-light", {
      path: marked,
      contentType: "image/png",
    });
    await row("Expand Orders export").click();
    await question.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(question).toHaveCount(0);
    await expect(attention(section)).toHaveCount(0);
    const card = section.locator(".campaign-card");
    // The header stands for the Campaign Manager (the Work Owner's chat, on show), which has no
    // row of its own.
    const header = card.locator(".campaign-card-header");
    const title = header.locator(".campaign-card-title");
    await expect(title).toHaveAccessibleName("Orders export, Open Campaign Manager");
    await expect(title).toHaveAttribute("title", "Open Campaign Manager");
    await expect(title).toHaveAttribute("aria-current", "true");
    await expect(row(/^Campaign Manager/)).toHaveCount(0);

    // The header shows the campaign icon, name, and chevron on a dark gray background in both
    // light and dark modes. No row keeps a slot for activity.
    await expect(card.locator(".agent-working-slot")).toHaveCount(0);
    await expect(header.locator(".campaign-row-icon img")).toBeVisible();
    const chevron = header.locator(".campaign-toggle");
    await expect(chevron).toHaveAccessibleName("Collapse Orders export");
    await page.mouse.move(0, 0);
    const background = (target: Locator) =>
      target.evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(await background(header)).toBe("rgb(57, 57, 57)");
    // The chevron is a target at least 40px square that fills the header's height.
    const [headerBox, chevronBox] = [await header.boundingBox(), await chevron.boundingBox()];
    expect(chevronBox?.width).toBeGreaterThanOrEqual(40);
    expect(chevronBox?.height).toBe(headerBox?.height);
    expect(headerBox?.height).toBe(40);
    /** The campaign's card in Light and Dark, under `header-opens-manager-<name>`. */
    const cardShot = async (name: string) => {
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
        const path = info.outputPath(`header-opens-manager-${name}-${colorScheme}.png`);
        await card.screenshot({ path });
        await info.attach(`${name}-${colorScheme}`, { path, contentType: "image/png" });
      }
      await page.emulateMedia({ colorScheme: "light" });
    };
    // Clicking the header again keeps the campaign open; only the chevron folds it.
    await title.click();
    await expect(chevron).toHaveAttribute("aria-expanded", "true");
    await page.mouse.move(0, 0);
    await cardShot("open-manager-selected");
    await chevron.focus();
    await page.keyboard.press("Space");
    await expect(chevron).toHaveAttribute("aria-expanded", "false");
    await cardShot("chevron-focus");
    await page.keyboard.press("Enter");
    await expect(chevron).toHaveAttribute("aria-expanded", "true");
    await expect(title).toHaveAttribute("aria-current", "true");

    // Under it, in order: the Campaign Manager's subagents, then fixed labels for each part.
    const labels = card.locator(".campaign-section-label");
    await expect(labels).toHaveText(["Assistants", "Side Chats", "Pull Requests", "Tasks"]);
    const ownWorkers = section.getByRole("list", { name: "Subagents of Campaign Manager" });
    await expect(ownWorkers.getByRole("button", { name: /^Export writer/ })).toBeVisible();
    const top = (target: Locator) => target.evaluate((node) => node.getBoundingClientRect().top);
    const tops = [
      await top(header),
      await top(ownWorkers),
      ...(await labels.evaluateAll((nodes) =>
        nodes.map((node) => node.getBoundingClientRect().top),
      )),
    ];
    expect([...tops].sort((a, b) => a - b)).toEqual(tops);
    // Each label folds its section, as a VS Code Explorer section does: one button in the heading,
    // with a chevron and the label, and a thin line above it. Every section starts open, and its
    // chevron names only what is drawn.
    const fold = (name: string) =>
      section
        .getByRole("heading", { name, exact: true })
        .getByRole("button", { name, exact: true });
    for (const name of ["Assistants", "Pull Requests", "Tasks"]) {
      await expect(fold(name)).toHaveAttribute("aria-expanded", "true");
      const controls = await fold(name).getAttribute("aria-controls");
      expect(controls).toBeTruthy();
      await expect(page.locator(`[id="${controls}"]`)).toBeVisible();
      const line = await fold(name).evaluate((node) => {
        const style = getComputedStyle(node.closest(".campaign-section") as Element);
        return `${style.borderTopStyle} ${style.borderTopWidth}`;
      });
      expect(line).toBe("solid 1px");
    }
    // Side Chats starts open too; with no side chat it draws no list, so it names none.
    await expect(fold("Side Chats")).toHaveAttribute("aria-expanded", "true");
    await expect(fold("Side Chats")).not.toHaveAttribute("aria-controls", /./);
    const writeTask = row(/^Write the export, 1 of 2 steps done/);
    await fold("Tasks").click();
    await expect(fold("Tasks")).toHaveAttribute("aria-expanded", "false");
    await expect(fold("Tasks")).not.toHaveAttribute("aria-controls", /./);
    await expect(writeTask).toHaveCount(0);
    // The keyboard works it too: Enter opens it, Space folds it, Enter opens it again.
    await fold("Tasks").focus();
    await page.keyboard.press("Enter");
    await expect(fold("Tasks")).toHaveAttribute("aria-expanded", "true");
    await expect(writeTask).toBeVisible();
    await page.keyboard.press("Space");
    await expect(writeTask).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(writeTask).toBeVisible();
    // The header's chevron and each of the four sections.
    await expect(card.locator("[aria-expanded]")).toHaveCount(5);
    // The Orchestrator leads the assistants, with Carbon's icon; the tasks show their steps.
    const assistants = section.getByRole("group", { name: "Assistants", exact: true });
    await expect(assistants.getByRole("button", { name: /^Orchestrator/ })).toBeVisible();
    await expect(row(/^Write the export/)).toContainText("1/2");
    await expect(row(/^Write the export/).locator(".campaign-step")).toHaveCount(2);
    // No workspace files in the sidebar: the chat's Workspace tab lists them.
    await expect(section.getByRole("tree")).toHaveCount(0);
    await expect(section.getByText("campaign.md")).toHaveCount(0);

    // The agents the Work Owner started are listed at the top, each with the subagent arrow.
    await expect(ownWorkers.locator(".campaign-row-arrow")).toHaveCount(1);

    // The + of Assistants opens the form to add one.
    await assistants.getByRole("button", { name: "New Assistant", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Add Assistant" });
    await expect(editor).toBeVisible();
    await editor.getByLabel("Name", { exact: true }).fill("Bug Tracker");
    await editor.getByLabel("Special instructions").fill("Watch the bug reports.");
    await editor.getByLabel("Goal", { exact: true }).fill("No bug report waits a day");
    await editor.getByRole("button", { name: "Add", exact: true }).click();
    await expect(editor).toHaveCount(0);
    // Its + folded nothing.
    await expect(fold("Assistants")).toHaveAttribute("aria-expanded", "true");
    const tracker = assistants.getByRole("button", { name: /^Bug Tracker/ });
    await expect(tracker).toHaveAttribute("aria-current", "true");
    // Folding Assistants hides the active assistant row too, and reopening brings it back.
    await fold("Assistants").click();
    await expect(fold("Assistants")).toHaveAttribute("aria-expanded", "false");
    await expect(tracker).toHaveCount(0);
    await fold("Assistants").click();
    await expect(fold("Assistants")).toHaveAttribute("aria-expanded", "true");
    await expect(tracker).toBeVisible();
    await expect(page.getByText("I checked the bug reports.", { exact: true })).toBeVisible({
      timeout: PROCESS_CONDITION_WAIT_MS,
    });

    // An assistant that starts a subagent gets a chevron that lists it under it.
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    await message.fill("Start a checker");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("A checker is on it.", { exact: true })).toBeVisible({
      timeout: PROCESS_CONDITION_WAIT_MS,
    });
    const expandTracker = row("Expand Bug Tracker");
    await expect(expandTracker).toHaveAttribute("aria-expanded", "false");
    const theirs = section.getByRole("list", { name: "Subagents of Bug Tracker" });
    await expect(theirs).toHaveCount(0);
    await expandTracker.click();
    await expect(theirs.getByRole("button", { name: /^Bug checker/ })).toBeVisible();
    await expect(row(/^Check the bug reports/)).toBeVisible();

    // A reply the person has not read marks its row with a dot until they open it.
    await message.fill("Look in ten seconds");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("I will look soon.", { exact: true })).toBeVisible();
    await title.click();
    await expect(page.getByRole("heading", { name: "Work Owner", exact: true })).toBeVisible();
    await expect(tracker).toHaveAccessibleName(/, Unread$/, {
      timeout: 2 * PROCESS_CONDITION_WAIT_MS,
    });
    const mark = tracker.locator(".campaign-unread");
    await expect(mark).toHaveText("");
    // A neutral round dot in the row's own text color, in both themes.
    const colors = () =>
      tracker.evaluate((node) => {
        const dot = node.querySelector(".campaign-unread");
        const name = node.querySelector(".campaign-row-name");
        return {
          dot: dot ? getComputedStyle(dot).fill : "",
          text: name ? getComputedStyle(name).color : "",
          round: dot?.querySelector("circle")?.getAttribute("r") ?? "",
        };
      });
    const seen: string[] = [];
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
      const { dot, text, round } = await colors();
      expect(dot).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
      expect(dot).toBe(text);
      // A circle as wide as its box.
      expect(round).toBe("3");
      seen.push(dot);
    }
    expect(new Set(seen).size).toBe(2);
    await page.emulateMedia({ colorScheme: "light" });
    // Where the system picks the colors, the dot still matches the row's text, hovered or not.
    await page.emulateMedia({ forcedColors: "active" });
    for (const hovered of [false, true]) {
      if (hovered) await tracker.hover();
      else await page.mouse.move(0, 0);
      const { dot, text } = await colors();
      expect(dot, `forced colors, hovered: ${hovered}`).toBe(text);
    }
    await page.emulateMedia({ forcedColors: "none" });
    await page.mouse.move(0, 0);
    await info.attach("unread", { body: await page.screenshot(), contentType: "image/png" });
    await tracker.click();
    await expect(mark).toHaveCount(0);
    await expect(tracker).not.toHaveAccessibleName(/Unread/);

    // While the Campaign Manager's own turn runs, the header's name carries the spotlight, open
    // or closed, and says so in words.
    await title.click();
    await message.fill("Work until I stop you");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toBeVisible();
    const nameOf = (target: Locator) => target.locator(".campaign-row-name").first();
    /** How a label is painted, and where it is. */
    const painted = (target: Locator) =>
      nameOf(target).evaluate((node) => {
        const style = getComputedStyle(node);
        const box = node.getBoundingClientRect();
        return {
          animation: style.animationName,
          gradient: style.backgroundImage.includes("gradient"),
          line: `${style.textDecorationLine} ${style.textDecorationStyle}`,
          box: [box.left, box.top, box.height].map(Math.round).join(" "),
          font: `${style.fontFamily} ${style.fontSize} ${style.fontWeight}`,
          // The box the band crosses is the text itself, or its visible part when it is cut off:
          // how much wider the box's content area is than the text in it.
          spare:
            node.scrollWidth > node.clientWidth
              ? 0
              : Math.round(
                  box.width -
                    Number.parseFloat(style.paddingLeft) -
                    Number.parseFloat(style.paddingRight) -
                    (() => {
                      const range = document.createRange();
                      range.selectNodeContents(node);
                      return range.getBoundingClientRect().width;
                    })(),
                ),
        };
      });
    // Sets every spotlight to one moment of its sweep, or lets them run again.
    const sweepTo = (time: number | null) =>
      page.evaluate((at) => {
        for (const animation of document.getAnimations()) {
          if ((animation as CSSAnimation).animationName !== "label-spotlight") continue;
          if (at === null) animation.play();
          else {
            animation.pause();
            animation.currentTime = at;
          }
        }
      }, time);
    const evidence = async (name: string) => {
      await page.mouse.move(0, 0);
      // Mid-sweep, so a still picture shows the band.
      await sweepTo(650);
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
        await page.screenshot({ path: info.outputPath(`spotlight-${name}-${colorScheme}.png`) });
      }
      await page.emulateMedia({ colorScheme: "light" });
      await cardShot(name);
      await sweepTo(null);
    };
    await expect.poll(async () => (await painted(title)).animation).toBe("label-spotlight");
    await expect(nameOf(title)).toHaveAttribute("data-spotlight", "own");
    await expect(title).toHaveAttribute("aria-description", "Campaign Manager working");
    await expect(title).toHaveAttribute("title", "Open Campaign Manager\nCampaign Manager working");
    expect((await painted(title)).spare).toBeLessThanOrEqual(1);
    await evidence("manager-own-open");
    await row("Collapse Orders export").click();
    await expect(nameOf(title)).toHaveAttribute("data-spotlight", "own");
    await expect(title).toHaveAttribute("aria-description", "Campaign Manager working");
    await evidence("manager-own-closed");
    await row("Expand Orders export").click();
    await stop.click();
    await expect(stop).toHaveCount(0);
    await expect(nameOf(title)).not.toHaveAttribute("data-spotlight", /./);
    await expect(title).not.toHaveAttribute("aria-description", /./);
    const titleOpen = await painted(title);

    // Something else at work: open, only its row shows it; closed, the header does, in words too.
    await tracker.click();
    await message.fill("Work until I stop you");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(stop).toBeVisible();
    await expect(nameOf(tracker)).toHaveAttribute("data-spotlight", "own");
    await expect(nameOf(title)).not.toHaveAttribute("data-spotlight", /./);
    expect((await painted(title)).animation).toBe("none");
    await row("Collapse Orders export").click();
    await expect(nameOf(title)).toHaveAttribute("data-spotlight", "inherited");
    await expect.poll(async () => (await painted(title)).animation).toBe("label-spotlight");
    await expect(title).toHaveAttribute("aria-description", "An agent inside is working");
    await expect(title).toHaveAttribute(
      "title",
      "Open Campaign Manager\nAn agent inside is working",
    );
    // The title's text is where it was and as it was: only its paint changed.
    expect({ ...(await painted(title)), animation: "none", gradient: false }).toEqual(titleOpen);
    await evidence("inherited-closed");
    // One sweep in sixteen frames, each set on the animation's own clock, for a short recording.
    for (let frame = 0; frame < 16; frame++) {
      await sweepTo(frame * 100);
      await page.screenshot({
        path: info.outputPath(`spotlight-recording-${String(frame).padStart(2, "0")}.png`),
        clip: { x: 0, y: 0, width: 520, height: 260 },
      });
    }
    await sweepTo(null);
    // Without motion it is steady: no movement and no gradient, a dotted line under the title.
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await painted(title)).toMatchObject({
      animation: "none",
      gradient: false,
      line: "underline dotted",
      box: titleOpen.box,
    });
    await page.screenshot({
      path: info.outputPath("spotlight-campaign-closed-reduced-motion.png"),
    });
    // Where the system picks the colors it is the same steady line, with no gradient.
    await page.emulateMedia({ reducedMotion: "no-preference", forcedColors: "active" });
    expect(await painted(title)).toMatchObject({
      animation: "none",
      gradient: false,
      line: "underline dotted",
    });
    await page.screenshot({ path: info.outputPath("spotlight-campaign-closed-forced-colors.png") });
    await page.emulateMedia({ forcedColors: "none" });

    // Opened again, the title stops and the assistant's own row shows it.
    await row("Expand Orders export").click();
    await expect(nameOf(title)).not.toHaveAttribute("data-spotlight", /./);
    await expect(title).not.toHaveAttribute("aria-description", /./);
    await expect(nameOf(tracker)).toHaveAttribute("data-spotlight", "own");
    await stop.click();
    await expect(stop).toHaveCount(0);
    await expect(nameOf(tracker)).not.toHaveAttribute("data-spotlight", /./);
    // Closed with nothing at work, the title shows nothing.
    await row("Collapse Orders export").click();
    await expect(nameOf(title)).not.toHaveAttribute("data-spotlight", /./);
    await expect(title).not.toHaveAttribute("aria-description", /./);
    await page.mouse.move(0, 0);
    await cardShot("closed-idle");
    await row("Expand Orders export").click();

    // A folded section shows the work of an assistant it hides, on its heading, and says so.
    await tracker.click();
    await message.fill("Work until I stop you");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(stop).toBeVisible();
    await expect(nameOf(tracker)).toHaveAttribute("data-spotlight", "own");
    const heading = card.locator(".campaign-section-label", { hasText: "Assistants" });
    await expect(heading).not.toHaveAttribute("data-spotlight", /./);
    // Folded, the section hides even the row on show (the working assistant), and its heading
    // takes that row's work.
    await expect(tracker).toHaveAttribute("aria-current", "true");
    await fold("Assistants").click();
    await expect(tracker).toHaveCount(0);
    await expect(heading).toHaveAttribute("data-spotlight", "inherited");
    expect(
      await heading.evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return Math.round(node.getBoundingClientRect().width - range.getBoundingClientRect().width);
      }),
    ).toBeLessThanOrEqual(1);
    await expect(fold("Assistants")).toHaveAttribute(
      "aria-description",
      "An agent inside is working",
    );
    await expect(nameOf(title)).not.toHaveAttribute("data-spotlight", /./);
    await evidence("section-folded");
    await fold("Assistants").click();
    await expect(heading).not.toHaveAttribute("data-spotlight", /./);
    await expect(fold("Assistants")).not.toHaveAttribute("aria-description", /./);
    await expect(nameOf(tracker)).toHaveAttribute("data-spotlight", "own");
    await tracker.click();
    await stop.click();
    await expect(stop).toHaveCount(0);
    await expect(nameOf(tracker)).not.toHaveAttribute("data-spotlight", /./);

    // Open and closed rows, and a folded section, stay as the person left them across a reload.
    await fold("Pull Requests").click();
    await expect(fold("Pull Requests")).toHaveAttribute("aria-expanded", "false");
    await expect(section.getByText("No open pull requests")).toHaveCount(0);
    await page.reload();
    await openCampaigns(page);
    await expect(theirs.getByRole("button", { name: /^Bug checker/ })).toBeVisible();
    await expect(ownWorkers).toBeVisible();
    await expect(fold("Pull Requests")).toHaveAttribute("aria-expanded", "false");
    await expect(section.getByText("No open pull requests")).toHaveCount(0);
    await expect(fold("Tasks")).toHaveAttribute("aria-expanded", "true");
    await expect(fold("Assistants")).toHaveAttribute("aria-expanded", "true");

    // Icons and labels each keep one column, at the default width and the narrowest.
    await page.mouse.move(0, 0);
    const handle = page.getByRole("separator", { name: "Resize sidebar" });
    const shots = async (width: string) => {
      const columns = await accordionColumns(page);
      for (const [name, xs] of Object.entries(columns))
        expect(new Set(xs).size, `${width} ${name}: ${xs.join(", ")}`).toBe(1);
      expect(columns.sections[0]).toBe(columns.labels[0]);
      expect(columns.icons.length).toBeGreaterThanOrEqual(4);
      expect(columns.agentIcons.length).toBeGreaterThanOrEqual(2);
      expect(columns.agentIcons[0]).toBeGreaterThan(columns.icons[0] ?? 0);
      expect(columns.agentLabels[0]).toBeGreaterThan(columns.labels[0] ?? 0);
      // Both open agents list a subagent: top-level subagents align with section agents, and
      // subagents beneath a section's agent indent further.
      expect(columns.topNestedArrows).toHaveLength(1);
      expect(columns.topNestedIcons).toHaveLength(1);
      expect(columns.topNestedArrows[0]).toBe(columns.agentIcons[0]);
      expect(columns.topNestedIcons[0]).toBe(columns.agentLabels[0]);
      expect(columns.topNestedLabels[0]).toBeGreaterThan(columns.agentLabels[0] ?? 0);
      expect(columns.sectionNestedArrows).toHaveLength(1);
      expect(columns.sectionNestedIcons).toHaveLength(1);
      expect(columns.sectionNestedArrows[0]).toBeGreaterThan(columns.agentIcons[0] ?? 0);
      expect(columns.sectionNestedIcons[0]).toBeGreaterThan(columns.agentLabels[0] ?? 0);
      expect(columns.sectionNestedLabels[0]).toBeGreaterThan(columns.sectionNestedIcons[0] ?? 0);
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
        expect(await background(header)).toBe("rgb(57, 57, 57)");
        const name = `campaign-accordion-${width}-${colorScheme}`;
        const path = info.outputPath(`${name}.png`);
        await page.screenshot({ path });
        await info.attach(name, { path, contentType: "image/png" });
      }
    };
    await shots("default");
    await handle.focus();
    await page.keyboard.press("Home");
    await expect
      .poll(async () => Math.round((await section.boundingBox())?.width ?? 0))
      .toBeLessThan(200);
    await page.mouse.move(0, 0);
    await shots("narrowest");
    // The campaign's name uses the same font size as its rows, and at the narrowest width it is
    // still cut off with an ellipsis before the chevron.
    const sizes = await card.evaluate((node) => {
      const size = (selector: string) => {
        const found = node.querySelector(selector);
        return found ? Number.parseFloat(getComputedStyle(found).fontSize) : 0;
      };
      const name = node.querySelector(".campaign-card-header .campaign-row-name") as HTMLElement;
      const chevron = node.querySelector(".campaign-card-header .campaign-toggle > svg");
      const style = getComputedStyle(name);
      return {
        header: size(".campaign-card-header .campaign-row-name"),
        sections: [...node.querySelectorAll(".campaign-section-label")].map((each) =>
          Number.parseFloat(getComputedStyle(each).fontSize),
        ),
        rows: [...node.querySelectorAll(".campaign-card-body .campaign-row-name")].map((each) =>
          Number.parseFloat(getComputedStyle(each).fontSize),
        ),
        cut: `${style.textOverflow} ${style.whiteSpace} ${style.overflowX}`,
        before:
          !!chevron && name.getBoundingClientRect().right <= chevron.getBoundingClientRect().left,
      };
    });
    expect(sizes.header).toBe(14);
    expect(new Set(sizes.sections)).toEqual(new Set([14]));
    expect(new Set(sizes.rows)).toEqual(new Set([14]));
    expect(sizes.cut).toBe("ellipsis nowrap hidden");
    expect(sizes.before).toBe(true);

    // At the narrowest width the marker still fits inside the header, before its chevron.
    await page.emulateMedia({ colorScheme: "light" });
    await page.getByRole("button", { name: "Create Campaign", exact: true }).click();
    await dialog.getByLabel("What do you want to do?").fill("Export orders as CSV");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const waiting = section
      .locator(".campaign-card")
      .filter({ has: page.locator(".campaign-card-header .campaign-attention") });
    await expect(waiting).toHaveCount(1);
    const fits = await waiting.evaluate((node) => {
      const header = node.querySelector(".campaign-card-header")?.getBoundingClientRect();
      const mark = node.querySelector(".campaign-attention")?.getBoundingClientRect();
      const toggle = node.querySelector(".campaign-card-header .campaign-toggle > svg");
      const chevron = toggle?.getBoundingClientRect();
      return (
        !!header && !!mark && !!chevron && mark.left >= header.left && mark.right <= chevron.left
      );
    });
    expect(fits).toBe(true);
    // There it is a small square, so the name keeps its room, and the header's tooltip says it
    // in words.
    const square = waiting.locator(".campaign-attention");
    expect(
      await square.evaluate((node) => {
        const { width, height } = node.getBoundingClientRect();
        return [Math.round(width), Math.round(height), getComputedStyle(node).borderRadius];
      }),
    ).toEqual([8, 8, "0px"]);
    await expect(waiting.locator(".campaign-card-title")).toHaveAttribute("title", /\nNeeds you$/);
    await page.mouse.move(0, 0);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
      const name = `campaign-accordion-needs-you-narrowest-${colorScheme}`;
      const path = info.outputPath(`${name}.png`);
      await page.screenshot({ path });
      await info.attach(name, { path, contentType: "image/png" });
    }

    // A folded Assistants section still lists what waits on the person, as a closed row does: a
    // subagent waiting on a permission, under the assistant that started it. With Auto-approve
    // on, the permission would be granted at once, so it goes off first.
    await page.emulateMedia({ colorScheme: "light" });
    await openSettingsPage(page, "Auto-Approve");
    const approval = page.getByRole("switch", {
      name: "Auto-approve permission requests",
      exact: true,
    });
    await expect(approval).toBeEnabled();
    const autoApproved = await approval.isChecked();
    try {
      // Turned off inside try, so finally puts it back on every path after the press.
      if (autoApproved) {
        await approval.focus();
        await page.keyboard.press("Space");
      }
      await expect(approval).not.toBeChecked();
      await openCampaigns(page);
      // The first campaign: only its Campaign Manager has subagents, outside Assistants.
      const tracking = section.locator(".campaign-card").filter({
        has: page.getByRole("list", { name: "Subagents of Campaign Manager", exact: true }),
      });
      await expect(tracking).toHaveCount(1);
      await tracking.getByRole("button", { name: /^Bug Tracker/ }).click();
      await message.fill("Start an asking checker");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(page.getByText("An asking checker is on it.", { exact: true })).toBeVisible({
        timeout: PROCESS_CONDITION_WAIT_MS,
      });
      const asking = tracking.getByRole("button", { name: /^Asking checker, Needs you/ });
      await expect(asking).toBeVisible({ timeout: PROCESS_CONDITION_WAIT_MS });
      // Shown elsewhere, so nothing in Assistants is kept for being on show.
      await tracking.getByRole("button", { name: /, Open Campaign Manager$/ }).click();
      const folding = tracking
        .getByRole("heading", { name: "Assistants", exact: true })
        .getByRole("button", { name: "Assistants", exact: true });
      await folding.click();
      await expect(folding).toHaveAttribute("aria-expanded", "false");
      await expect(asking).toBeVisible();
      await expect(tracking.getByRole("button", { name: /^Bug Tracker/ })).toBeVisible();
      await expect(tracking.getByRole("button", { name: /^Orchestrator/ })).toHaveCount(0);
      await expect(tracking.getByRole("button", { name: /^Bug checker/ })).toHaveCount(0);
      // At the narrowest width the indented row's name wins over its state word: the word is not
      // drawn, the name keeps room for more than a few letters, and the row's accessible name and
      // tooltip still say Needs you.
      await expect(asking.locator(".campaign-row-detail")).toBeHidden();
      const room = await asking.evaluate((node) => {
        const name = node.querySelector(".campaign-row-name") as HTMLElement;
        return {
          width: name.getBoundingClientRect().width,
          em: Number.parseFloat(getComputedStyle(name).fontSize),
        };
      });
      expect(room.width).toBeGreaterThanOrEqual(3 * room.em);
      await expect(asking).toHaveAccessibleName(/^Asking checker, Needs you/);
      await expect(asking).toHaveAttribute("data-tooltip", /^Needs you/);
      await page.mouse.move(0, 0);
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
        const name = `campaign-accordion-assistants-folded-waiting-narrowest-${colorScheme}`;
        const path = info.outputPath(`${name}.png`);
        await page.screenshot({ path });
        await info.attach(name, { path, contentType: "image/png" });
      }
    } finally {
      // Auto-approve goes back to how the journey found it, even when a check above fails.
      await page.emulateMedia({ colorScheme: "light" });
      await openSettingsPage(page, "Auto-Approve");
      await expect(approval).toBeEnabled();
      if ((await approval.isChecked()) !== autoApproved) {
        await approval.focus();
        await page.keyboard.press("Space");
      }
      if (autoApproved) await expect(approval).toBeChecked();
      else await expect(approval).not.toBeChecked();
    }
  } finally {
    await fixture.close();
  }
});
