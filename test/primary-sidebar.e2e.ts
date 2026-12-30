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
  openRelayView,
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
    const campaignsButton = page.locator("#activity-campaigns");
    const rail = page.locator("#navigation-sidebar .chat-history-rail");
    await expect(chats.landmark).toBeVisible();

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
    expect((await rail.boundingBox())?.width).toBe(width);
    await page.getByRole("button", { name: "Create Campaign", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create Campaign" });
    await dialog.getByLabel("What do you want to do?").fill("Export orders as CSV");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const row = (name: string | RegExp) => section.getByRole("button", { name });
    await expect(row("Orders export, Open Campaign Home")).toHaveAttribute(
      "aria-description",
      /Needs you/,
    );
    // Campaigns: fold the campaign's accordion away.
    const folded = section.getByRole("group", { name: "Assistants", exact: true });
    await expect(folded).toBeVisible();
    await row("Collapse Orders export").click();
    await expect(folded).toBeHidden();
    await page.screenshot({ path: info.outputPath("campaigns-view.png") });

    // Back on Chat History, the project stays collapsed.
    await page.setViewportSize({ width: 1440, height: 420 });
    await openChat(page);
    await expect(chats.landmark).toBeVisible();
    await expect(campaigns.landmark).toBeHidden();
    await expect(beta).not.toHaveAttribute("expanded", "");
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
    await openCampaigns(page);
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

    // Away from Search and back again, the results are where they were left.
    await openCampaigns(page);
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
    await openCampaigns(page);
    await expect(settings).toBeHidden();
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
    await openCampaigns(page);
    await expect(settings).toBeHidden();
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

    // Show Relay changes only the Primary Sidebar: Relay's chat shows there, no tab opens,
    // and the project chat stays on show beside it.
    await openRelayView(page);
    const relay = page.locator("#navigation-sidebar #relay-view");
    await expect(relay).toBeVisible();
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
    await openCampaigns(page);
    await expect(relay).toBeHidden();
    await expect(drawers).toHaveCount(0);
    await openRelayView(page);
    await expect(relay).toBeVisible();
    await expect(composer).toHaveValue("A draft kept for later");
    await expect(relay.locator(".event.prompt")).toHaveCount(1);

    // Mod+K, Ask's shortcut, and Commands both show the same view and open no tab.
    await openCampaigns(page);
    await expect(relay).toBeHidden();
    await page.locator("#activity-campaigns").focus();
    await page.keyboard.press("ControlOrMeta+KeyK");
    await expect(relay).toBeVisible();
    await expect(composer).toBeFocused();
    await openCampaigns(page);
    await page.getByRole("button", { name: "Commands", exact: true }).click();
    const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
    await palette.getByRole("combobox").fill("Show Relay");
    await palette.getByRole("option", { name: /^Show Relay\b/ }).click();
    await expect(relay).toBeVisible();
    await expect(tabs).toHaveCount(count);
    await expect(drawers).toHaveCount(0);

    // With the sidebar hidden, Mod+K shows it again with Relay in it, and opens no tab.
    await openCampaigns(page);
    await page.locator("#navigation-dock-button").click();
    await expect(page.locator("#navigation-sidebar")).toBeHidden();
    await page.getByRole("button", { name: "Commands", exact: true }).focus();
    await page.keyboard.press("ControlOrMeta+KeyK");
    await expect(page.locator("#navigation-sidebar")).toBeVisible();
    await expect(relay).toBeVisible();
    await expect(composer).toBeFocused();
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
    await openRelayView(page);
    await expect(relay).toBeVisible();
    await strip.getByRole("tab", { name: /Relay/ }).click();
    await expect(selected).toHaveText(/Relay/);
    await expect(relay).toBeVisible();

    // On Mission Control, which keeps its own column, asking for Relay shows the sidebar's Relay
    // view on that page with focus in its message box, until another page opens.
    await openSettingsPage(page, "Mission Control");
    await expect(page.locator(".mission-control-workbench")).toBeVisible();
    await expect(page.locator("#navigation-sidebar")).toBeHidden();
    await openRelayView(page);
    await expect(relay).toBeVisible();
    await expect(page.locator(".mission-control-workbench")).toBeVisible();
    await expect(composer).toBeFocused();
    await expect(drawers).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("relay-mission-control.png") });
    await openCampaigns(page);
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
 * Measure the boundary between the fold and Add buttons. Temporarily substitute a
 * long label when requested to check that it truncates before Add.
 */
const sectionHeadings = (page: Page, label?: string) =>
  page.locator("#navigation-sidebar .campaign-card").evaluate((card, long) => {
    return [...card.querySelectorAll(".campaign-section-heading")]
      .filter((heading) => heading.querySelector(".campaign-section-add"))
      .map((heading) => {
        const box = (selector: string) =>
          (heading.querySelector(selector) as HTMLElement).getBoundingClientRect();
        const name = heading.querySelector(".campaign-section-label") as HTMLElement;
        const text = name.textContent;
        if (long) name.textContent = long;
        const measured = {
          label: text,
          toggleRight: box(".campaign-section-toggle").right,
          addLeft: box(".campaign-section-add").left,
          labelRight: name.getBoundingClientRect().right,
          labelCut: name.scrollWidth > name.clientWidth,
        };
        name.textContent = text;
        return measured;
      });
  }, label);

/**
 * Measure each level's guides, icons and labels, and the shared right edge of
 * the campaign chevron, counts and Add icons.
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
    const guides = (selector: string) =>
      [...card.querySelectorAll(selector)].map((node) => {
        const style = getComputedStyle(node, "::after");
        return style.borderInlineStartWidth === "1px" && style.pointerEvents === "none"
          ? Math.round(
              node.getBoundingClientRect().left + Number.parseFloat(style.insetInlineStart),
            )
          : Number.NaN;
      });
    return {
      campaignGuide: guides(".campaign-card-body > .cds--accordion"),
      sectionGuides: guides(
        ".campaign-card-body > .cds--accordion > li > .campaign-section > .campaign-section-body",
      ),
      agentGuides: guides(".campaign-section-body .campaign-section-body"),
      campaignIcon: left(".campaign-card-title .campaign-row-icon"),
      sectionIcons: left("h3 .campaign-row-icon"),
      sections: left("h3 .campaign-section-label"),
      nestedIcons: left(
        "h4 .campaign-row-icon, .campaign-main-chat .campaign-row-icon, .campaign-box .campaign-row-icon",
      ),
      nestedLabels: left("h4 .campaign-section-label, .campaign-main-chat .campaign-row-name"),
      boxLabels: left(".campaign-box .campaign-row-name"),
      agentIcons: left(".campaign-agent .campaign-row-icon"),
      agentLabels: left(".campaign-agent .campaign-row-name"),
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
    // Main Chat owns the manager conversation. The campaign title opens its dashboard.
    const header = card.locator(".campaign-card-header");
    const title = header.locator(".campaign-card-title");
    await expect(title).toHaveAccessibleName("Orders export, Open Campaign Home");
    await expect(title).toHaveAttribute("title", "Open Campaign Home");
    const mainChat = card.getByRole("button", { name: "Main Chat", exact: true });
    await expect(mainChat).toHaveAttribute("aria-current", "true");
    const ownerIcon = mainChat.locator(".campaign-row-icon img");
    await expect(ownerIcon).toBeVisible();
    const ownerUrl = await ownerIcon.getAttribute("src");
    if (!ownerUrl) throw new Error("Missing Main Chat handle");
    await expect(mainChat).toHaveAttribute("data-tooltip", /.+/);
    const ownerHeading = page.locator(".chat-view-header .campaign-heading");
    await expect(ownerHeading.locator(".content-page-title img")).toHaveAttribute("src", ownerUrl);
    await expect(ownerHeading.getByRole("button", { name: "Actions" })).toHaveCount(0);
    await expect(page.locator('[data-chat-tab][aria-selected="true"] > img')).toHaveAttribute(
      "src",
      ownerUrl,
    );
    await expect(page.getByRole("button", { name: "Campaign Settings" })).toHaveCount(0);
    await expect(title).not.toHaveAttribute("aria-current", "true");
    const productHeader = page.locator(".product-header");
    await expect(productHeader).toHaveCSS("border-bottom-width", "1px");
    const divider = await productHeader.evaluate((node) => getComputedStyle(node).borderBottom);
    await expect(page.locator(".app-sidebar")).toHaveCSS("border-right", divider);
    await expect(page.locator("#chat-sidecar")).toHaveCSS("border-left", divider);
    // Keep the project notification clear of the panels in the screenshots.
    await expect(page.locator(".toast-stack fieldset")).toHaveCount(0, {
      timeout: PROCESS_CONDITION_WAIT_MS,
    });
    await page.screenshot({ path: info.outputPath("campaign-panel-dividers.png") });
    await title.click();
    const fullHome = page.locator(".chat-conversations > .campaign-home");
    await expect(fullHome).toHaveAccessibleName("Orders export home");
    const banner = fullHome.locator(".campaign-home-banner");
    await expect(banner.getByRole("heading", { name: "Orders export", exact: true })).toBeVisible();
    await expect(banner.getByText("CAMPAIGN", { exact: true })).toBeVisible();
    await expect(banner).toHaveCSS("background-image", /campaign-routes/);
    await banner.evaluate(async (node) => {
      const image = new Image();
      image.src = JSON.parse(getComputedStyle(node).backgroundImage.slice(4, -1));
      await image.decode();
    });
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeHidden();
    await expect(mainChat).not.toHaveAttribute("aria-current", "true");
    await expect(title).toHaveAttribute("aria-current", "true");
    const checkBannerLayout = async () => {
      const layout = await fullHome.evaluate((home) => {
        const page = home.getBoundingClientRect();
        const banner = home.querySelector(".campaign-home-banner")?.getBoundingClientRect();
        const cards = home.querySelector(".campaign-home-columns")?.getBoundingClientRect();
        const gear = home.querySelector(".campaign-settings-button")?.getBoundingClientRect();
        if (!banner || !cards || !gear)
          throw new Error("Missing Campaign Home banner, gear or cards");
        return {
          top: banner.top - page.top,
          gearTop: gear.top - banner.top,
          gearRight: banner.right - gear.right,
          gearClearance: banner.bottom - gear.bottom,
          left: banner.left - page.left,
          right: page.left + home.clientWidth - banner.right,
          width: banner.width,
          available: home.clientWidth,
          cardWidth: cards.width,
          cardGap: cards.top - banner.bottom,
        };
      });
      // The banner shares the dashboard's 62rem width limit and 1.5rem side padding.
      expect(layout.gearTop).toBeCloseTo(8, 0);
      expect(layout.gearRight).toBeCloseTo(8, 0);
      // The top of the flag is a quarter of the image width above the bottom edge.
      expect(layout.gearClearance).toBeGreaterThan(layout.width / 4);
      expect(layout.top).toBeCloseTo(28, 0);
      expect(layout.width).toBeCloseTo(Math.min(992, layout.available - 48), 0);
      expect(layout.left).toBeCloseTo(layout.right, 0);
      expect(layout.width).toBeCloseTo(layout.cardWidth, 0);
      expect(layout.cardGap).toBeCloseTo(20, 0);
    };
    await checkBannerLayout();
    await page.screenshot({ path: info.outputPath("full-campaign-home.png") });
    const gear = banner.getByRole("button", { name: "Campaign Settings", exact: true });
    const settings = page.getByRole("dialog", { name: "Campaign Settings", exact: true });
    await gear.press("Enter");
    await expect(settings.getByLabel("Name", { exact: true })).toHaveValue("Orders export");
    await page.screenshot({ path: info.outputPath("campaign-settings-light.png") });
    await settings.getByLabel("Name", { exact: true }).fill("Discard this");
    await settings.getByRole("button", { name: "Archive campaign" }).click();
    const confirmArchive = page.getByRole("dialog", { name: "Archive Orders export?" });
    await expect(confirmArchive.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(settings.getByLabel("Name", { exact: true })).toHaveValue("Discard this");
    await settings.getByRole("button", { name: "Cancel" }).click();
    await expect(gear).toBeFocused();
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "dark");
    await page.setViewportSize({ width: 1800, height: 1000 });
    await checkBannerLayout();
    await expect(banner.getByRole("heading")).toHaveCSS("background-image", /radial-gradient/);
    await page.screenshot({ path: info.outputPath("wide-campaign-home-dark.png") });
    await page.setViewportSize({ width: 900, height: 840 });
    await checkBannerLayout();
    expect(await banner.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath("narrow-campaign-home-dark.png") });
    await gear.click();
    await expect(settings.getByLabel("Name", { exact: true })).toHaveValue("Orders export");
    await page.screenshot({ path: info.outputPath("campaign-settings-dark.png") });
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await page.emulateMedia({ forcedColors: "active" });
    await expect(banner).toHaveCSS("background-image", "none");
    await expect(banner.getByRole("heading", { name: "Orders export" })).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light", forcedColors: "none" });
    await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "light");
    await expect(row(/^Campaign Manager/)).toHaveCount(0);

    // The header follows the active theme. No row keeps a slot for activity.
    await expect(card.locator(".agent-working-slot")).toHaveCount(0);
    await expect(header.locator(".campaign-row-icon img")).toBeVisible();
    const chevron = header.locator(".campaign-toggle");
    await expect(chevron).toHaveAccessibleName("Collapse Orders export");
    await page.mouse.move(0, 0);
    const background = (target: Locator) =>
      target.evaluate((node) => getComputedStyle(node).backgroundColor);
    const selectedFill = await background(header);
    expect(selectedFill).not.toBe("rgba(0, 0, 0, 0)");
    // The chevron is a target at least 40px square that fills the header's height.
    const [headerBox, chevronBox] = [await header.boundingBox(), await chevron.boundingBox()];
    expect(chevronBox?.width).toBeGreaterThanOrEqual(40);
    expect(chevronBox?.height).toBe(headerBox?.height);
    expect(headerBox?.height).toBe(40);
    /** The campaign's card in Light and Dark, under `campaign-navigation-<name>`. */
    const surfaces = { light: "rgb(247, 247, 247)", dark: "rgb(33, 33, 33)" };
    const cardShot = async (name: string) => {
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
        expect(await background(card)).toBe(surfaces[colorScheme]);
        const path = info.outputPath(`campaign-navigation-${name}-${colorScheme}.png`);
        await card.screenshot({ path });
        await info.attach(`${name}-${colorScheme}`, { path, contentType: "image/png" });
      }
      await page.emulateMedia({ colorScheme: "light" });
    };
    // Clicking the header again keeps the campaign open; only the chevron folds it.
    await title.click();
    await expect(chevron).toHaveAttribute("aria-expanded", "true");
    await page.mouse.move(0, 0);
    await cardShot("open-home-selected");
    expect(selectedFill).not.toBe(surfaces.light);
    await chevron.focus();
    await page.keyboard.press("Space");
    await expect(chevron).toHaveAttribute("aria-expanded", "false");
    await cardShot("chevron-focus");
    await page.keyboard.press("Enter");
    await expect(chevron).toHaveAttribute("aria-expanded", "true");
    await expect(title).toHaveAttribute("aria-current", "true");

    await mainChat.click();
    await expect(fullHome).toHaveCount(0);
    await expect(mainChat).toHaveAttribute("aria-current", "true");
    await expect(page.getByRole("heading", { name: "Work Owner", exact: true })).toBeVisible();
    await cardShot("main-chat-selected");
    // Under it, in order: fixed labels for each part (subagents stay out of the left sidebar).
    const labels = card.locator(".campaign-section-label");
    await expect(labels.first()).toHaveCSS("text-transform", "none");
    await expect(labels.first()).toHaveCSS("font-weight", "400");
    await expect(labels).toHaveText(["Chat", "Side Chats", "Assistants", "Pull Requests", "Tasks"]);
    const sectionIcons = card.locator(
      ".campaign-section-toggle .campaign-row-icon[aria-hidden=true] > svg",
    );
    await expect(sectionIcons).toHaveCount(5);
    const shapes = await sectionIcons.evaluateAll((icons) => icons.map((icon) => icon.innerHTML));
    expect(new Set(shapes).size).toBe(5);
    const ownWorkers = section.getByRole("list", { name: "Subagents of Campaign Manager" });
    await expect(ownWorkers).toHaveCount(0);
    const top = (target: Locator) => target.evaluate((node) => node.getBoundingClientRect().top);
    const tops = [
      await top(header),
      await top(labels.first()),
      await top(mainChat),
      ...(await labels.evaluateAll((nodes) =>
        nodes.slice(1).map((node) => node.getBoundingClientRect().top),
      )),
    ];
    expect([...tops].sort((a, b) => a - b)).toEqual(tops);
    // Check both edges, including Carbon's closing line on the last item.
    for (const item of [card, ...(await card.locator(".cds--accordion__item").all())]) {
      await expect(item).toHaveCSS("border-top-width", "0px");
      await expect(item).toHaveCSS("border-bottom-width", "0px");
    }
    await expect(card.locator(".cds--accordion__arrow")).toHaveCount(1);
    await expect(chevron.locator(".cds--accordion__arrow")).toBeVisible();
    // Every section starts open and its button references only visible content.
    const fold = (name: string) =>
      section
        .getByRole("heading", { name, exact: true })
        .getByRole("button", { name, exact: true });
    for (const name of ["Chat", "Assistants", "Pull Requests", "Tasks"]) {
      await expect(fold(name)).toHaveAttribute("aria-expanded", "true");
      const controls = await fold(name).getAttribute("aria-controls");
      expect(controls).toBeTruthy();
      const body = page.locator(`[id="${controls}"]`);
      await expect(body).toBeVisible();
      await expect(body).toHaveCSS("padding-bottom", "2px");
    }
    // Side Chats starts open too; with no side chat it draws no list, so it names none.
    await expect(fold("Side Chats")).toHaveAttribute("aria-expanded", "true");
    await expect(fold("Side Chats")).not.toHaveAttribute("aria-controls", /./);
    const chat = card.getByRole("group", { name: "Chat", exact: true });
    await expect(chat.getByRole("button", { name: "Main Chat", exact: true })).toBeVisible();
    await expect(chat.getByRole("heading", { level: 4 })).toHaveText(["Side Chats", "Assistants"]);
    await fold("Side Chats").click();
    await fold("Chat").press("Space");
    await expect(fold("Chat")).toHaveAttribute("aria-expanded", "false");
    await expect(mainChat).toHaveCount(0);
    await expect(fold("Assistants")).toHaveCount(0);
    await expect(fold("Side Chats")).toHaveCount(0);
    await expect(fold("Pull Requests")).toBeVisible();
    await expect(fold("Tasks")).toBeVisible();
    await fold("Chat").press("Enter");
    await expect(mainChat).toHaveAttribute("aria-current", "true");
    await expect(fold("Side Chats")).toHaveAttribute("aria-expanded", "false");
    await fold("Side Chats").click();
    // Hovering any part of a split heading paints the whole row exactly once.
    const clear = "rgba(0, 0, 0, 0)";
    for (const name of ["Assistants", "Side Chats", "Tasks"]) {
      const row = card
        .getByRole("group", { name, exact: true })
        .locator(".campaign-section-heading");
      const toggle = fold(name);
      const add = row.locator(".campaign-section-add");
      await toggle.hover();
      const fill = await background(row);
      expect(fill).not.toBe(clear);
      await expect(toggle).toHaveCSS("background-color", clear);
      await toggle.locator(".campaign-row-icon").hover();
      await expect(row).toHaveCSS("background-color", fill);
      await add.hover();
      await expect(row).toHaveCSS("background-color", fill);
      await expect(add).toHaveCSS("background-color", clear);
    }
    await card.screenshot({ path: info.outputPath("campaign-add-hover.png") });
    await page.mouse.move(0, 0);
    const addTask = card.getByRole("button", { name: "New Task", exact: true });
    const taskHeading = card
      .getByRole("group", { name: "Tasks", exact: true })
      .locator(".campaign-section-heading");
    await fold("Tasks").focus();
    await page.keyboard.press("Tab");
    await expect(addTask).toBeFocused();
    await expect(taskHeading).not.toHaveCSS("background-color", clear);
    await card.screenshot({ path: info.outputPath("campaign-add-focus.png") });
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
    // Both the section label and its icon toggle the section.
    await fold("Tasks").locator(".campaign-section-label").click();
    await expect(fold("Tasks")).toHaveAttribute("aria-expanded", "false");
    await fold("Tasks").locator(".campaign-row-icon").click();
    await expect(fold("Tasks")).toHaveAttribute("aria-expanded", "true");
    // The header's chevron and each of the five sections.
    await expect(card.locator("[aria-expanded]")).toHaveCount(6);
    // The Orchestrator leads the assistants, with its own origami handle; the tasks show their steps.
    const assistants = section.getByRole("group", { name: "Assistants", exact: true });
    const orchestrator = assistants.getByRole("button", { name: /^Orchestrator/ });
    const orchestratorIcon = orchestrator.locator(".campaign-row-icon img");
    await expect(orchestratorIcon).toBeVisible();
    const orchestratorUrl = await orchestratorIcon.getAttribute("src");
    if (!orchestratorUrl) throw new Error("Missing Orchestrator handle");
    expect(orchestratorUrl).not.toBe(ownerUrl);
    await expect(orchestrator).toHaveAttribute("data-tooltip", /.+/);
    await expect(row(/^Write the export/)).toContainText("1/2");
    await expect(row(/^Write the export/).locator(".campaign-step")).toHaveCount(2);
    // No workspace files in the sidebar: the chat's Workspace tab lists them.
    await expect(section.getByRole("tree")).toHaveCount(0);
    await expect(section.getByText("campaign.md")).toHaveCount(0);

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

    // An assistant that starts a subagent keeps subagents out of the left sidebar; its task appears under Tasks.
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    await message.fill("Start a checker");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("A checker is on it.", { exact: true })).toBeVisible({
      timeout: PROCESS_CONDITION_WAIT_MS,
    });
    await expect(row("Expand Bug Tracker")).toHaveCount(0);
    await expect(section.getByRole("list", { name: "Subagents of Bug Tracker" })).toHaveCount(0);
    await expect(row(/^Check the bug reports/)).toBeVisible();

    // A reply the person has not read marks its row with a dot until they open it.
    await message.fill("Look in ten seconds");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("I will look soon.", { exact: true })).toBeVisible();
    await mainChat.click();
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
    await mainChat.click();
    await expect(page.getByRole("heading", { name: "Work Owner", exact: true })).toBeVisible();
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
    await expect.poll(async () => (await painted(mainChat)).animation).toBe("label-spotlight");
    await expect(nameOf(mainChat)).toHaveAttribute("data-spotlight", "own");
    await expect(mainChat).toHaveAttribute("aria-description", "Campaign Manager working");
    await expect(title).not.toHaveAttribute("aria-description", /./);
    expect((await painted(mainChat)).spare).toBeLessThanOrEqual(1);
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
    await expect(
      page.getByRole("heading", { name: "Bug Tracker", level: 2, exact: true }),
    ).toBeVisible();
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
    await expect(title).toHaveAttribute("title", "Open Campaign Home\nAn agent inside is working");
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
    await expect(
      page.getByRole("heading", { name: "Bug Tracker", level: 2, exact: true }),
    ).toBeVisible();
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
    await fold("Chat").click();
    await expect(fold("Chat")).toHaveAttribute("aria-description", "An agent inside is working");
    await fold("Chat").click();
    await expect(fold("Assistants")).toHaveAttribute("aria-expanded", "false");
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
    await fold("Chat").click();
    await page.reload();
    await openCampaigns(page);
    await expect(fold("Chat")).toHaveAttribute("aria-expanded", "false");
    await fold("Chat").click();
    await expect(ownerIcon).toHaveAttribute("src", ownerUrl);
    await expect(orchestratorIcon).toHaveAttribute("src", orchestratorUrl);
    await expect(ownWorkers).toHaveCount(0);
    await expect(fold("Pull Requests")).toHaveAttribute("aria-expanded", "false");
    await expect(section.getByText("No open pull requests")).toHaveCount(0);
    await expect(fold("Tasks")).toHaveAttribute("aria-expanded", "true");
    await expect(fold("Assistants")).toHaveAttribute("aria-expanded", "true");

    // Icons and labels each keep one column, at the default width and the narrowest.
    await page.mouse.move(0, 0);
    const handle = page.getByRole("separator", { name: "Resize sidebar" });
    const shots = async (width: string) => {
      const clipped = await labels.evaluateAll((nodes) =>
        nodes.filter((node) => node.scrollWidth > node.clientWidth).map((node) => node.textContent),
      );
      expect(clipped, width).toEqual([]);
      const columns = await accordionColumns(page);
      for (const [name, xs] of Object.entries(columns))
        expect(new Set(xs).size, `${width} ${name}: ${xs.join(", ")}`).toBe(1);
      await expect(card.locator(".campaign-section-add > svg")).toHaveCount(3);
      const headings = await sectionHeadings(page);
      expect(headings.length).toBe(3);
      for (const each of headings) {
        expect(each.toggleRight, `${width} ${each.label}`).toBeCloseTo(each.addLeft, 0);
      }
      // At the narrowest width a long label is cut off before its +.
      if (width === "narrowest")
        for (const each of await sectionHeadings(page, "A section label far too long to fit"))
          expect(each.labelCut && each.labelRight <= each.addLeft, `${each.label}`).toBe(true);
      // At either width the guides pass through the center of their parent icons.
      const indent = width === "narrowest" ? 16 : 24;
      const root = columns.campaignIcon[0] ?? 0;
      expect(columns.campaignGuide).toEqual([root + 8]);
      const labelOffset = width === "narrowest" ? 20 : 24;
      expect(columns.sectionIcons).toEqual(Array(3).fill(root + indent));
      expect(columns.sectionGuides[0]).toBe(root + indent + 8);
      expect(columns.sections[0]).toBe(root + indent + labelOffset);
      expect(columns.nestedIcons.length).toBeGreaterThanOrEqual(6);
      expect(columns.nestedIcons[0]).toBe(root + 2 * indent);
      expect(columns.nestedLabels[0]).toBe(root + 2 * indent + labelOffset);
      expect(columns.boxLabels[0]).toBe(root + 2 * indent + 24);
      expect(columns.agentGuides[0]).toBe(root + 2 * indent + 8);
      expect(columns.agentIcons[0]).toBe(root + 3 * indent);
      expect(columns.agentLabels[0]).toBe(root + 3 * indent + 24);
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
        expect(await background(card)).toBe(surfaces[colorScheme]);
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
      // The first campaign: the one with Bug Tracker.
      const tracking = section.locator(".campaign-card").filter({
        has: page.getByRole("button", { name: /^Bug Tracker/ }),
      });
      await expect(tracking).toHaveCount(1);
      await tracking.getByRole("button", { name: /^Bug Tracker/ }).click();
      await message.fill("Start an asking checker");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(page.getByText("An asking checker is on it.", { exact: true })).toBeVisible({
        timeout: PROCESS_CONDITION_WAIT_MS,
      });
      // Subagents stay out of the left sidebar; the parent assistant stays visible when folded while waiting.
      await expect(tracking.getByRole("button", { name: /^Asking checker/ })).toHaveCount(0);
      await tracking.getByRole("button", { name: "Main Chat", exact: true }).click();
      const folding = tracking
        .getByRole("heading", { name: "Assistants", exact: true })
        .getByRole("button", { name: "Assistants", exact: true });
      await folding.click();
      await expect(folding).toHaveAttribute("aria-expanded", "false");
      await expect(tracking.getByRole("button", { name: /^Orchestrator/ })).toHaveCount(0);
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
