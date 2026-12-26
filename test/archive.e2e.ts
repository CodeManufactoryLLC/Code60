import { execFileSync } from "node:child_process";
import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { loadedProjects } from "../src/bridge/index.js";
import {
  createDatabase,
  onboard,
  openCampaigns,
  openChat,
  openProject,
  openSettingsPage,
} from "./fixtures/browser-actions.js";
import { browserApp } from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";
import { ARCHIVE_JOURNEY_BUDGET_MS, PROCESS_CONDITION_WAIT_MS } from "./support/budgets.js";

test.describe.configure({ timeout: ARCHIVE_JOURNEY_BUDGET_MS });

/** The project chat of a folder that is not a campaign's, as the page's client lists it. */
async function firstChat(page: Page, folder: string): Promise<string> {
  let id: string | undefined;
  await expect
    .poll(async () => {
      const snapshot = await page.evaluate(() => window.code60.snapshot());
      const project = loadedProjects(snapshot).find(({ path }) => path === folder);
      id = snapshot.chats.find(
        (chat) => chat.projectId === project?.id && !chat.campaign && !chat.archived,
      )?.run?.id;
      return id;
    })
    .toBeTruthy();
  return id as string;
}

/** Names a chat and archives it through the page's own client, as its row's actions do. */
async function archiveChat(page: Page, id: string, title: string) {
  await page.evaluate(
    async ({ id, title }) => {
      await window.code60.orchestrationChatAction({ type: "rename", id, title });
      await window.code60.orchestrationChatAction({ type: "archive", id });
    },
    { id, title },
  );
}

test("browser: Settings, Archive lists, filters, restores and deletes archived items", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser, ["--session-info", "--campaign", "--restore"]);
  // Screenshots go to CODE60_PREVIEW_DIR when it is set, else beside the test's results.
  const preview = process.env.CODE60_PREVIEW_DIR;
  const shot = async (page: Page, name: string) => {
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
      const file = `archive-${name}-${colorScheme}.png`;
      const path = preview ? join(preview, file) : info.outputPath(file);
      await page.screenshot({ path });
      if (!preview) await info.attach(file, { path, contentType: "image/png" });
    }
    await page.emulateMedia({ colorScheme: "light" });
  };
  try {
    for (const name of ["shop", "web", "old"]) {
      const repo = join(fixture.directory, name);
      await mkdir(repo);
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
      commitFixture(repo);
    }
    const { page } = await fixture.open();
    await onboard(page);
    await createDatabase(page, fixture.directory);
    const shop = join(fixture.directory, "shop");
    const web = join(fixture.directory, "web");
    const old = join(fixture.directory, "old");

    // A campaign in shop, as the person makes one.
    await openProject(page, fixture.directory, "shop");
    const campaigns = await openCampaigns(page);
    await campaigns.getByRole("button", { name: "Create Campaign", exact: true }).click();
    const create = page.getByRole("dialog", { name: "Create Campaign" });
    await create.getByLabel("What do you want to do?").fill("Export orders as CSV");
    await create.getByRole("button", { name: "Create", exact: true }).click();
    await expect(create).toHaveCount(0);
    await expect(campaigns.getByRole("button", { name: /^Orders export/ }).first()).toBeVisible({
      timeout: PROCESS_CONDITION_WAIT_MS,
    });
    // The chat says something Search can find before it is archived.
    await openChat(page);
    const login = await firstChat(page, shop);
    await page.evaluate(
      (id) =>
        window.code60.orchestrationChatAction({
          type: "send",
          id,
          text: "Please fix the cedarwood login form",
        }),
      login,
    );
    await expect
      .poll(async () => {
        const snapshot = await page.evaluate(() => window.code60.snapshot());
        return snapshot.chats.find((chat) => chat.run?.id === login)?.run?.status;
      })
      .toBe("idle");
    await archiveChat(page, login, "Fix login");
    await openProject(page, fixture.directory, "web");
    await archiveChat(page, await firstChat(page, web), "Update docs");
    await openProject(page, fixture.directory, "old");
    await archiveChat(page, await firstChat(page, old), "Old notes");

    // The campaign is archived from its header, which closes its Work Owner too.
    await openCampaigns(page);
    await campaigns.getByText("Orders export", { exact: true }).first().click();
    await page.getByRole("button", { name: "Actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
    const archiveCampaign = page.getByRole("dialog", { name: "Archive Orders export?" });
    await archiveCampaign.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(archiveCampaign).toHaveCount(0);
    await expect(campaigns.getByRole("button", { name: /^Orders export/ })).toHaveCount(0);

    // An assistant that belongs to no project, archived after a confirmation.
    const assistant = await page.evaluate(async () => {
      const made = await window.code60.customAgent?.({
        type: "create",
        name: "Login helper",
        instructions: "Help with the login page.",
      });
      return made?.agent?.id as string;
    });
    const archiving = page.evaluate(
      (id) => window.code60.customAgent?.({ type: "archive", id, revision: 1 }),
      assistant,
    );
    await page.getByRole("button", { name: "Archive assistant", exact: true }).click();
    await archiving;

    // Chat History and Campaigns History list none of them, and offer no Restore anywhere (REQ-015, REQ-016).
    await openChat(page);
    const history = page.locator("cds-aichat-history-shell");
    await expect(history.locator('cds-aichat-history-panel-item[name="Login helper"]')).toHaveCount(
      0,
    );
    await expect(history.getByText("Archived Assistants", { exact: true })).toHaveCount(0);
    await expect(history.locator('cds-aichat-history-panel-item[name="Fix login"]')).toHaveCount(0);
    await shot(page, "chats-history");
    await openCampaigns(page);
    await expect(campaigns.getByRole("button", { name: /^Archived/ })).toHaveCount(0);

    // Search lists no archived chat either (REQ-016).
    const searchFor = async (text: string) => {
      await page
        .locator("#activity-bar")
        .getByRole("button", { name: "Search", exact: true })
        .click();
      const panel = page.locator("#search-view");
      const query = panel.getByRole("searchbox", { name: "Query", exact: true });
      await query.fill(text);
      await query.press("Enter");
      return panel;
    };
    const searched = await searchFor("cedarwood");
    await expect(searched.getByText("No results", { exact: true })).toBeVisible();
    await expect(searched.getByRole("list", { name: "Search results" })).toHaveCount(0);
    await shot(page, "search-results");

    // One list of every kind and project, newest archived first (REQ-001, REQ-003, REQ-004).
    await openSettingsPage(page, "Archive");
    const archive = page.locator("section.archive-page");
    const rows = archive.locator("tbody tr");
    const names = () => rows.locator(".archive-name").allInnerTexts();
    await expect(rows).toHaveCount(6);
    expect(await names()).toEqual([
      "Login helper",
      "Work Owner",
      "Orders export",
      "Old notes",
      "Update docs",
      "Fix login",
    ]);
    const row = (name: string) => rows.filter({ has: page.getByText(name, { exact: true }) });
    await expect(row("Fix login")).toContainText("Chat");
    await expect(row("Fix login")).toContainText("shop");
    await expect(row("Work Owner")).toContainText("Campaign: Orders export");
    await expect(row("Orders export").first()).toContainText("Campaign");
    await expect(row("Login helper")).toContainText("Custom assistant");
    await expect(row("Login helper")).toContainText("None");
    await shot(page, "list");

    // The project filter keeps that project's items and those of no project (REQ-005).
    const filter = archive.getByLabel("Project", { exact: true });
    await filter.selectOption({ label: "web" });
    await expect(rows).toHaveCount(2);
    expect(await names()).toEqual(["Login helper", "Update docs"]);
    await shot(page, "filter");
    await filter.selectOption({ label: "All projects" });

    // Search keeps names that contain the text, ignoring letter case (REQ-013, REQ-014).
    const search = archive.getByRole("searchbox", { name: "Search" });
    await search.fill("LOGIN");
    expect(await names()).toEqual(["Login helper", "Fix login"]);
    await shot(page, "search");
    await filter.selectOption({ label: "shop" });
    expect(await names()).toEqual(["Login helper", "Fix login"]);
    await search.fill("");
    await filter.selectOption({ label: "All projects" });

    const act = async (name: string, action: "Restore" | "Delete") => {
      await row(name)
        .getByRole("button", { name: `Actions for ${name}` })
        .first()
        .click();
      await page.getByRole("menuitem", { name: action, exact: true }).click();
    };
    const toasts = page
      .getByRole("region", { name: "Notifications" })
      .locator(".carbon-toast-owner");

    // Delete asks, naming the item; Cancel changes nothing (REQ-009, REQ-010, REQ-012).
    await act("Update docs", "Delete");
    // The backend's own confirmation asks, so no request can delete without the person.
    const confirmDelete = page.getByRole("dialog", { name: "Delete for good?" });
    await expect(confirmDelete).toContainText("Update docs is deleted for good.");
    await expect(confirmDelete).toContainText("This cannot be undone.");
    await expect(confirmDelete.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await shot(page, "delete-confirm");
    await confirmDelete.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(confirmDelete).toHaveCount(0);
    await expect(rows).toHaveCount(6);
    // Confirmed, it is gone for good, from the list and the backend (REQ-011).
    await act("Update docs", "Delete");
    await confirmDelete.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(row("Update docs")).toHaveCount(0);
    await expect(toasts.filter({ hasText: "Deleted Update docs." })).toBeVisible();
    const listed = await page.evaluate(() => window.code60.archiveList?.());
    expect(listed?.items.map((item) => item.name)).not.toContain("Update docs");

    // An item of an archived campaign asks to restore both; Cancel leaves both (REQ-017, REQ-019).
    await act("Work Owner", "Restore");
    const both = page.getByRole("dialog", { name: "Restore Orders export too?" });
    await expect(both).toContainText("Work Owner belongs to the archived campaign Orders export.");
    await shot(page, "restore-both");
    await both.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(row("Work Owner")).toHaveCount(1);
    await expect(row("Orders export")).toHaveCount(1);
    // Restore both brings back the campaign and then its chat (REQ-018).
    await act("Work Owner", "Restore");
    await both.getByRole("button", { name: "Restore both", exact: true }).click();
    await expect(row("Work Owner")).toHaveCount(0);
    await expect(row("Orders export")).toHaveCount(0);
    await expect(toasts.filter({ hasText: "Restored Work Owner." })).toBeVisible();

    // Restore keeps the page open and names the item in a toast with Open (REQ-006, REQ-007).
    await act("Fix login", "Restore");
    const restored = toasts.filter({ hasText: "Restored Fix login." });
    await expect(restored).toBeVisible();
    await expect(archive).toBeVisible();
    await expect(row("Fix login")).toHaveCount(0);
    await shot(page, "toast");
    // Open leaves Settings and shows the chat (REQ-008).
    await restored.getByRole("button", { name: "Open", exact: true }).click();
    await expect(page.locator("#panel-chat")).toBeVisible();
    await expect(archive).toBeHidden();
    // The Primary Sidebar still shows Search, which stays until another view is chosen.
    await page.locator("#activity-chats").click();
    await expect(
      history.locator('cds-aichat-history-panel-item[name="Fix login"]').first(),
    ).toHaveAttribute("selected", /.*/);
    // The campaign restored with its Work Owner is back in Campaigns History.
    await openCampaigns(page);
    await expect(campaigns.getByRole("button", { name: /^Orders export/ }).first()).toBeVisible();
    // Restored, the chat is found by Search again.
    const found = await searchFor("cedarwood");
    await expect(
      found.getByRole("list", { name: "Search results" }).getByRole("listitem").first(),
    ).toContainText(/cedarwood/i);

    // A missing project folder keeps its item archived, and the page says so (REQ-020).
    await rename(old, join(fixture.directory, "old-moved"));
    await openSettingsPage(page, "Archive");
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(row("Old notes")).toContainText("Project folder is missing");
    await row("Old notes").getByRole("button", { name: "Actions for Old notes" }).click();
    await expect(page.getByRole("menuitem", { name: "Restore", exact: true })).toBeDisabled();
    await shot(page, "missing-folder");
    await page.keyboard.press("Escape");

    // Deleting the rest leaves the empty list.
    await page.mouse.move(0, 0);
    for (const name of ["Old notes", "Login helper"]) {
      await act(name, "Delete");
      await page
        .getByRole("dialog", { name: "Delete for good?" })
        .getByRole("button", { name: "Delete", exact: true })
        .click();
      await expect(row(name)).toHaveCount(0);
    }
    await expect(archive.getByText("Nothing is archived.", { exact: true })).toBeVisible();
    await shot(page, "empty");
  } finally {
    await fixture.close();
  }
});
