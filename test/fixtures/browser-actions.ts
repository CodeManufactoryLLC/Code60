import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { loadedProjects } from "../../src/bridge/index.js";

/**
 * The folder chooser is a tree that opens at a remembered or default location inside the workspace
 * root, expanded down to it. Click a row's label to select it; the chevron opens or closes a folder.
 */
export function pickerLabel(chooser: Locator, name: string) {
  return chooser
    .getByRole("treeitem", { name, exact: true })
    .locator(".cds--tree-node__label")
    .first();
}

export async function pickerExpand(chooser: Locator, name: string) {
  const item = chooser.getByRole("treeitem", { name, exact: true });
  await expect(item).toBeVisible();
  if ((await item.getAttribute("aria-expanded")) !== "true")
    await item.locator(".cds--tree-parent-node__toggle").first().click();
  await expect(item).toHaveAttribute("aria-expanded", "true");
}

async function chooseRootDirectory(chooser: Locator, directory: string) {
  await expect(chooser.getByRole("tree")).toBeVisible();
  await pickerLabel(chooser, directory).click();
}

/**
 * Shows the left sidebar, which is the chat history beside every page. It is open unless the
 * person hid it with the header's panel button, which is the only thing that hides it.
 */
export async function openNavigation(page: Page) {
  const toggle = page.locator("#navigation-dock-button");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  const sidebar = page.locator("#navigation-sidebar");
  await expect(sidebar).toBeVisible();
  return sidebar;
}

/**
 * Opens Home through the Code60 wordmark. Home has no sidebar row, and once a database is
 * connected it opens Chats instead.
 */
export async function openHome(page: Page) {
  await page.getByRole("link", { name: "Code60", exact: true }).click();
}

/**
 * Hides the sidebar where it covers the page: a very narrow window lays it over the page. Beside
 * the page it stays.
 */
export async function closeNavigationOverlay(page: Page) {
  const sidebar = page.locator("#navigation-sidebar");
  if (!(await sidebar.isVisible())) return;
  if ((await sidebar.evaluate((element) => getComputedStyle(element).position)) !== "fixed") return;
  await page.locator("#navigation-dock-button").click();
  await expect(sidebar).toBeHidden();
}

/** Shows the Settings list in the Primary Sidebar from its Activity Bar icon. */
async function openHub(page: Page) {
  await page.locator("#tab-settings").click();
  const list = page.locator('#navigation-sidebar nav[aria-label="Settings"]');
  await expect(list.locator(".navigation-list")).toBeVisible();
  return list;
}

/** Opens Settings, which lists what the retired System page did. */
export async function openSystem(page: Page) {
  await openHub(page);
}

/** Opens a destination the System page used to list, such as Usage, from Settings. */
export async function openSystemPage(page: Page, label: string) {
  const list = await openHub(page);
  await list.getByRole("button", { name: `Open ${label}`, exact: true }).click();
}

/** Shows the Settings list in the Primary Sidebar from its Activity Bar icon. */
export async function openSettings(page: Page) {
  await openHub(page);
}

/** Opens a destination the Settings list holds, such as GitHub or Appearance, as a tab. */
export async function openSettingsPage(page: Page, label: string) {
  const list = await openHub(page);
  await list.getByRole("button", { name: `Open ${label}`, exact: true }).click();
}

export async function openMcpServers(page: Page) {
  await openSettingsPage(page, "MCP Servers");
}

/** Shows Relay in the Primary Sidebar via the Commands palette. */
export async function openRelayView(page: Page) {
  await runCommand(page, "Show Relay", /^Show Relay/);
  const sidebar = page.locator("#navigation-sidebar");
  await expect(sidebar.getByRole("button", { name: "Open in Chats", exact: true })).toBeVisible();
  return sidebar;
}

/**
 * Opens Chats on Relay, switching the sidebar to the normal Chat History first if needed.
 */
export async function openChat(page: Page) {
  await openNavigation(page);
  if (!(await page.locator('#navigation-sidebar [aria-label="Chat history"]').isVisible())) {
    const openInChats = page
      .locator("#navigation-sidebar")
      .getByRole("button", { name: "Open in Chats", exact: true });
    if (!(await openInChats.isVisible())) {
      await openRelayView(page);
    }
    await openInChats.click();
  }
  await expect(page.locator("cds-aichat-history-shell")).toBeVisible();
  const relay = page.locator('cds-aichat-history-panel-item[name="Relay"]');
  if (await relay.count()) await relay.first().click();
  else if (await page.locator("#panel-chat").isHidden()) await openHome(page);
  await expect(page.locator("#panel-chat")).toBeVisible();
}

/** Shows the Primary Sidebar's Projects view from its folder icon in the activity bar. */
export async function openProjectsView(page: Page) {
  await openNavigation(page);
  await page.locator("#activity-bar #tab-projects").click();
  const list = page.locator('#navigation-sidebar [aria-label="Projects list"]');
  await expect(list).toBeVisible();
  return list;
}

/** Opens a project's page, as a tab, from the Projects view. */
export async function openProjectPage(page: Page, name: string) {
  const list = await openProjectsView(page);
  await list.getByRole("button", { name, exact: true }).click();
  await expect(page.locator("#panel-projects")).toBeVisible();
  return page.getByRole("main", { name: "Projects", exact: true });
}

/** Opens the Campaigns sidebar from its flag icon in the activity bar. */
export async function openCampaigns(page: Page) {
  await page.locator("#activity-campaigns").click();
  await expect(page.locator('#navigation-sidebar [aria-label="Campaigns history"]')).toBeVisible();
  return page.getByRole("region", { name: "Campaigns", exact: true });
}

export async function openNewChatModal(page: Page) {
  if (!(await page.locator('#navigation-sidebar [aria-label="Chat history"]').isVisible())) {
    await openChat(page);
  }
  await page.locator("cds-aichat-history-toolbar cds-icon-button").click();
  const dialog = page.getByRole("dialog", { name: "New chat", exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function onboard(page: Page) {
  const wizard = page.locator(".agent-setup-dialog");
  await expect(wizard).toBeVisible();
  await expect(page.locator("dialog:modal")).toHaveCount(1);
  await expect(wizard.getByRole("button", { name: "Claude", exact: true })).toHaveClass(
    /cds--tile--clickable/,
  );
  await wizard.getByRole("button", { name: "Claude", exact: true }).click();
  await expect(wizard.getByRole("status")).toHaveText("Claude connected");
  await wizard.getByRole("button", { name: "Close provider setup", exact: true }).click();
}
/** A fresh verified browser opens an existing, retained project through visible controls. */
export async function reopenRetainedProject(page: Page, directory: string, database: string) {
  await expect(page.getByRole("banner", { name: "Code60", exact: true })).toBeVisible();
  await expect(page.locator(".agent-setup-dialog")).toHaveCount(0);
  await expect
    .poll(async () => (await page.evaluate(() => window.code60.snapshot())).database)
    .toBe(database);
  // Stored projects live in Commands.
  const repo = join(directory, "project with spaces");
  await runCommand(page, "project with spaces", /^Open project: project with spaces/);
  await expect
    .poll(async () => loadedProjects(await page.evaluate(() => window.code60.snapshot())))
    .toContainEqual(expect.objectContaining({ path: repo }));
  await openChat(page);
  await expect(
    page
      .locator(".orchestration-chat-page:visible")
      .getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEditable();
}
/** Runs a command from the header Commands palette. */
async function runCommand(page: Page, query: string, option: RegExp) {
  await page.getByRole("button", { name: "Commands", exact: true }).click();
  const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
  await palette.getByRole("combobox").fill(query);
  await palette.getByRole("option", { name: option }).click();
}

export async function createDatabase(page: Page, directory: string) {
  const notice = page
    .locator(".database-notice")
    .getByRole("button", { name: "New database…", exact: true })
    .first();
  if (await notice.isVisible()) {
    await notice.click();
  } else {
    await page.getByRole("button", { name: "Workspace", exact: true }).click();
    await page.locator(".footer-database-create").click();
  }
  const chooser = page.getByRole("dialog", { name: "Create database", exact: true });
  await expect(chooser).toBeVisible();
  await chooseRootDirectory(chooser, directory);
  await chooser.getByLabel("Database filename", { exact: true }).fill("projects.sqlite");
  await chooser.getByRole("button", { name: "Create database", exact: true }).click();
  await expect(chooser).toHaveCount(0);
  // The picker closes before the switch completes. The switch closes any open project dialog.
  await expect
    .poll(async () => (await page.evaluate(() => window.code60.snapshot())).database)
    .toBe(join(directory, "projects.sqlite"));
}
export async function openProject(page: Page, directory: string, name: string) {
  if (!(await page.locator('#navigation-sidebar [aria-label="Chat history"]').isVisible())) {
    await openChat(page);
  }
  // The renderer may still be applying the database change. Follow the dialog it opened.
  const selector = page.getByRole("dialog", { name: "Projects", exact: true });
  const newChat = page.getByRole("dialog", { name: "New chat", exact: true });
  await page.locator("cds-aichat-history-toolbar cds-icon-button").click();
  await expect(selector.or(newChat).first()).toBeVisible();
  if (await newChat.isVisible()) {
    await newChat.getByRole("button", { name: "Select Project", exact: true }).click();
  }
  await selector.getByRole("button", { name: "New Project", exact: true }).click();
  const chooser = page.getByRole("dialog", { name: "Choose folder", exact: true });
  await expect(chooser).toBeVisible();
  await expect(chooser.getByRole("tree")).toBeVisible();
  await pickerLabel(chooser, name).click();
  await chooser.getByRole("button", { name: "Choose folder", exact: true }).click();
  const target = join(directory, name);
  await expect
    .poll(async () => {
      const current = await page.evaluate(() => window.code60.snapshot());
      const projectId = loadedProjects(current).find((project) => project.path === target)?.id;
      if (!projectId) return false;
      if (!current.agentSetup?.primary) return true;
      return Boolean(
        projectId &&
          current.chats.some(
            (chat) => chat.kind === "project" && chat.projectId === projectId && !chat.archived,
          ),
      );
    })
    .toBe(true);
}

/** Chooses a project by folder name in a page, through the Project Selector. */
export async function chooseProject(page: Page, within: Locator, name: string) {
  await within.getByRole("button", { name: "Select Project", exact: true }).click();
  const selector = page.getByRole("dialog", { name: "Projects", exact: true });
  await selector.getByRole("searchbox", { name: "Search projects", exact: true }).fill(name);
  await selector.getByRole("radio", { name: new RegExp(`^${name}\\b`) }).check({ force: true });
  await selector.getByRole("button", { name: "Select", exact: true }).click();
  await expect(selector).toHaveCount(0);
  await expect(
    within.getByRole("button", { name: "Select Project", exact: true }),
  ).toHaveAccessibleDescription(name);
}

export async function newProjectSession(page: Page, name: string) {
  const newChat = await openNewChatModal(page);
  const row = newChat.locator(".chat-history-project-row").filter({ hasText: name }).first();
  await expect(row).toBeVisible();
  const tabs = page.getByRole("tablist", { name: "Open tabs", exact: true });
  const previous = await tabs
    .locator("[data-chat-tab]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-chat-tab")));
  await row.getByRole("button", { name: "New Session", exact: true }).click();
  await expect(newChat).toHaveCount(0);
  // The previous session's sidecar can still accept clicks until the new tab takes over.
  await expect
    .poll(async () => {
      const selected = await tabs
        .locator('[aria-selected="true"][data-chat-tab]')
        .getAttribute("data-chat-tab");
      return !!selected && !previous.includes(selected);
    })
    .toBe(true);
}

/** The Chat Sidecar's row of open tabs: Explorer, associated files, Terminals, Changes, Recall. */
export const filesRow = (page: Page) =>
  page.getByRole("tablist", { name: "Sidecar tabs", exact: true });

/** Brings back the shown chat's conversation over any left-pane document or narrow Sidecar overlay. */
export async function showChat(page: Page) {
  const sidecar = page.locator("#chat-sidecar");
  if (
    (await sidecar.isVisible()) &&
    (await sidecar.evaluate((element) => getComputedStyle(element).position === "absolute"))
  ) {
    const toggle = page.locator("#header-sidecar-toggle");
    if ((await toggle.getAttribute("aria-expanded")) === "true") await toggle.click();
  }
  const tab = page
    .locator(
      ".chat-conversations .chat-tab-strip .chat-tab:is([data-owner], [data-selected]) [data-chat-tab]",
    )
    .first();
  if ((await tab.count()) > 0) await tab.click();
}

/** Opens or focuses a Chat Sidecar tab (`Changes`, `Files`, `Memory Recall`, `Subagents`, `Terminal`) or returns to `Chat`. */
export async function showView(
  page: Page,
  name: "Chat" | "Changes" | "Files" | "Memory Recall" | "Subagents" | "Terminal",
  source: "project" | "relay" = "project",
) {
  if (name === "Chat") {
    await showChat(page);
    return;
  }
  const toggle = page.locator("#header-sidecar-toggle");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  const sidecar = page.locator("#chat-sidecar");
  await expect(sidecar).toBeVisible();
  const menuLabel = name === "Files" ? "File Explorer" : name;
  const tabLabel = name === "Files" ? (source === "project" ? "Files: Repo" : "Explorer") : name;
  const newTabPage = sidecar.locator(".chat-sidecar-new-tab:visible");
  if (await newTabPage.isVisible()) {
    await newTabPage.getByRole("button", { name: menuLabel, exact: true }).click();
  } else {
    const existing =
      name === "Terminal"
        ? filesRow(page)
            .getByRole("tab", { name: /^Terminal( \d+)?$/ })
            .first()
        : filesRow(page).getByRole("tab", { name: tabLabel, exact: true });
    if ((await existing.count()) > 0) {
      await existing.click();
    } else {
      await sidecar.getByRole("button", { name: "Open sidecar tab", exact: true }).click();
      await page.getByRole("menuitem", { name: menuLabel, exact: true }).click();
    }
  }
  if (name === "Terminal") {
    await expect(
      filesRow(page)
        .locator('[role="tab"][aria-selected="true"]')
        .filter({ hasText: /^Terminal( \d+)?$/ }),
    ).toHaveCount(1);
  } else {
    await expect(filesRow(page).getByRole("tab", { name: tabLabel, exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  }
}

/** Shows the active chat's File Explorer tab in the Chat Sidecar. */
export async function showExplorer(page: Page, source: "project" | "relay" = "project") {
  await showView(page, "Files", source);
}

/** Opens a subagent from the active chat's Sidecar Subagents tab, then switches to full Chat. */
export async function openSubagentFromSidecar(page: Page, label: string) {
  await showView(page, "Subagents");
  const sidecar = page.locator("#chat-sidecar");
  const item = sidecar.getByRole("button", { name: new RegExp(label) }).first();
  await expect(item).toBeVisible();
  await item.click();
  const modal = page.getByRole("dialog", { name: new RegExp(label) });
  await expect(modal).toBeVisible();
  await modal.getByRole("button", { name: "Open in full Chat", exact: true }).click();
  await expect(modal).toHaveCount(0);
}
