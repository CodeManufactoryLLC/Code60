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
 * Shows the product navigation. In a narrow window it is a hamburger overlay that starts closed
 * and closes again after a destination is chosen, so open it before each sidebar interaction; in
 * a desktop-sized window it is docked and stays open unless the person hid it.
 */
export async function openNavigation(page: Page) {
  // A desktop-sized window docks the navigation and shows Hide sidebar; a narrow one opens it
  // over the page from the menu button. Either button says whether the navigation shows.
  const toggle = page.locator("#navigation-dock-button, #navigation-menu-button").first();
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  const nav = page.getByRole("navigation", { name: "Product navigation" });
  await expect(nav).toBeVisible();
  return nav;
}

/**
 * Opens Home through the Code60 wordmark. Home has no sidebar row, and once a database is
 * connected it opens Chats instead.
 */
export async function openHome(page: Page) {
  await page.getByRole("link", { name: "Code60", exact: true }).click();
}

/**
 * Closes the navigation where it covers the page: the overlay of a narrow window. A docked
 * navigation sits beside the page and stays.
 */
export async function closeNavigationOverlay(page: Page) {
  const toggle = page.locator("#navigation-dock-button, #navigation-menu-button").first();
  if ((await toggle.getAttribute("id")) !== "navigation-menu-button") return;
  if ((await toggle.getAttribute("aria-expanded")) === "true") await toggle.click();
  await expect(page.getByRole("navigation", { name: "Product navigation" })).toBeHidden();
}

/** Opens System from its sidebar row, or Settings from its header icon, on its destinations. */
async function openHub(page: Page, hub: "System" | "Settings") {
  if (hub === "Settings") await page.locator("#tab-settings").click();
  else
    await (await openNavigation(page))
      .getByRole("tablist", { name: "Primary", exact: true })
      .getByRole("tab", { name: hub, exact: true })
      .click();
  const list = page.locator(hub === "System" ? "#panel-system" : "#panel-settings");
  await expect(list.locator(".navigation-list")).toBeVisible();
  return list;
}

/** Opens the System page from its sidebar row. */
export async function openSystem(page: Page) {
  await openHub(page, "System");
}

/** Opens a destination the System page lists, such as Usage. */
export async function openSystemPage(page: Page, label: string) {
  const list = await openHub(page, "System");
  await list.getByRole("button", { name: `Open ${label}`, exact: true }).click();
}

/** Opens the Settings page on its list of destinations from its header icon. */
export async function openSettings(page: Page) {
  await openHub(page, "Settings");
}

/** Opens a destination the Settings page lists, such as GitHub or Appearance. */
export async function openSettingsPage(page: Page, label: string) {
  const list = await openHub(page, "Settings");
  await list.getByRole("button", { name: `Open ${label}`, exact: true }).click();
}

export async function openMcpServers(page: Page) {
  await openSettingsPage(page, "MCP Servers");
}

export async function openChat(page: Page) {
  const nav = await openNavigation(page);
  await nav.getByRole("tab", { name: "Chats", exact: true }).click();
  await expect(page.locator("cds-aichat-history-shell")).toBeVisible();
}

export async function openNewChatModal(page: Page) {
  if (!(await page.locator("cds-aichat-history-toolbar").isVisible())) {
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
}
export async function openProject(page: Page, directory: string, name: string) {
  if (!(await page.locator("cds-aichat-history-toolbar").isVisible())) {
    await openChat(page);
  }
  const snapshot = await page.evaluate(() => window.code60.snapshot());
  await page.locator("cds-aichat-history-toolbar cds-icon-button").click();
  if (loadedProjects(snapshot).length > 0) {
    const newChat = page.getByRole("dialog", { name: "New chat", exact: true });
    await expect(newChat).toBeVisible();
    await newChat.getByRole("button", { name: "Open Project Folder", exact: true }).click();
  }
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

export async function newProjectSession(page: Page, name: string) {
  const newChat = await openNewChatModal(page);
  const row = newChat.locator(".chat-history-project-row").filter({ hasText: name }).first();
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "New Session", exact: true }).click();
}

const documentChoices = {
  "File Explorer": "Open Files",
  Changes: "Open Changes",
  "Memory Recall": "Open Memory Recall",
  Terminal: "Open Terminal",
} as const;

/** Shows a document of the chat on show: its open tab, or else a new tab opened to it. */
export async function showDocument(page: Page, name: string) {
  const strip = page.locator(".chat-tab-strip");
  await expect(strip).toBeVisible();
  const tab = strip.getByRole("tab", { name, exact: true });
  if ((await tab.count()) > 0) {
    await tab.click();
    return;
  }
  await strip.getByRole("button", { name: "New tab", exact: true }).click();
  const choice = documentChoices[name as keyof typeof documentChoices];
  await page.getByRole("button", { name: choice, exact: true }).click();
}

/** Brings back the chat whose document fills the work area. */
export async function showChat(page: Page) {
  await page
    .locator(".chat-tab-strip .chat-tab:is([data-owner], [data-selected]) [data-chat-tab]")
    .click();
}
