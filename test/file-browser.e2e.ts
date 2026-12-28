import { execFileSync } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { loadedProjects } from "../src/bridge/index.js";
import { filesRow, openChat, showExplorer } from "./fixtures/browser-actions.js";
import {
  browserApp,
  createDatabase,
  newProjectSession,
  onboard,
  openProject,
  pickerExpand,
  pickerLabel,
} from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";
import { FILE_POLL_WAIT_MS, FILE_TREE_LARGE_FOLDER_BUDGET_MS } from "./support/budgets.js";

test("browser: database chooser creates a database in a new folder and reopens it", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  const root = fixture.directory;
  try {
    await mkdir(join(root, "Archives"));
    const { page } = await fixture.open();
    await onboard(page);
    const workspace = page.getByRole("button", { name: "Workspace", exact: true });
    await workspace.click();
    const launch = page.locator(".footer-database-create");
    await launch.click();
    const picker = page.getByRole("dialog", { name: "Create database", exact: true });
    await expect(picker.getByRole("tree")).toBeVisible();
    const button = (name: string) => picker.getByRole("button", { name, exact: true });
    const form = picker.locator("form.picker-name-form");

    // The tree opens at the databases folder; choose the workspace root and make a folder.
    await pickerLabel(picker, root).click();
    await button("New folder").click();
    await form.getByLabel("New folder name").press("Escape");
    await expect(form).toHaveCount(0);
    await button("New folder").click();
    await form.getByLabel("New folder name").fill("Uncreated");
    await form.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(form).toHaveCount(0);
    await expect(stat(join(root, "Uncreated"))).rejects.toMatchObject({ code: "ENOENT" });
    await button("New folder").click();
    await form.getByLabel("New folder name").fill("Archives");
    await form.getByLabel("New folder name").press("Enter");
    await expect(picker.getByRole("alert").filter({ hasText: /\S/ })).toBeVisible();
    await form.getByLabel("New folder name").fill("WorkspaceData");
    await form.getByLabel("New folder name").press("Enter");
    await expect(form).toHaveCount(0);
    expect((await stat(join(root, "WorkspaceData"))).isDirectory()).toBe(true);
    await expect(
      picker.getByRole("treeitem", { name: "WorkspaceData", exact: true }),
    ).toHaveAttribute("aria-selected", "true");

    // The new folder is already selected, so naming the file is all that is left.
    await picker.getByLabel("Database filename").fill("Work.sqlite");
    await picker.getByLabel("Database filename").press("Enter");
    await expect(picker).toHaveCount(0);
    const target = join(root, "WorkspaceData", "Work.sqlite");
    expect((await readFile(target)).subarray(0, 16).toString()).toBe("SQLite format 3\0");

    // Creating over an existing database fails without changing it.
    await expect(page.getByRole("banner", { name: "Code60" })).toBeVisible();
    await workspace.click();
    await launch.click();
    await pickerLabel(picker, "WorkspaceData").click();
    await picker.getByLabel("Database filename").fill("Work.sqlite");
    const before = await readFile(target);
    await button("Create database").click();
    await expect(picker.getByRole("alert").filter({ hasText: /\S/ })).toBeVisible();
    expect(await readFile(target)).toEqual(before);
    await button("Cancel").click();
    await expect(picker).toHaveCount(0);

    // Reopen it: files are leaves of the same tree.
    await workspace.click();
    await page.locator(".footer-database-open").click();
    const reopen = page.getByRole("dialog", { name: "Open database", exact: true });
    await expect(reopen.getByRole("tree")).toBeVisible();
    await pickerExpand(reopen, "WorkspaceData");
    await pickerLabel(reopen, "Work.sqlite").click();
    await reopen.getByRole("button", { name: "Open", exact: true }).click();
    await expect(reopen).toHaveCount(0);
    expect((await page.evaluate(() => window.code60.snapshot())).database).toBe(target);
  } finally {
    await fixture.close();
  }
});

test("browser: folder chooser keeps its actions visible while browsing and selecting a project", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const name = "A-long-project-folder-name-that-wraps-on-a-phone";
    const repo = join(fixture.directory, name);
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    commitFixture(repo);
    for (let n = 0; n < 16; n++) await mkdir(join(fixture.directory, `folder-${n}`));

    const { page } = await fixture.open();
    await onboard(page);
    await createDatabase(page, fixture.directory);
    // The chooser starts from Chats.
    await openChat(page);
    const launch = page.locator("cds-aichat-history-toolbar cds-icon-button");
    const selector = page.getByRole("dialog", { name: "Projects", exact: true });
    const newProject = selector.getByRole("button", { name: "New Project", exact: true });
    await launch.click();
    await newProject.click();
    const chooser = page.getByRole("dialog", { name: "Choose folder", exact: true });
    await expect(chooser).toBeVisible();
    const tree = chooser.locator(".picker-tree");
    const project = chooser.getByRole("treeitem", { name, exact: true });
    const choose = chooser.getByRole("button", { name: "Choose folder", exact: true });
    await expect(choose).toBeDisabled();
    const selectedFolder = chooser.locator(".picker-selected");
    await expect(selectedFolder).toContainText("None");
    await pickerLabel(chooser, name).click();
    await expect(project).toHaveAttribute("aria-selected", "true");
    await expect(selectedFolder).toContainText(name);
    await expect(selectedFolder).toContainText(repo);
    await expect(choose).toBeEnabled();
    const cancel = chooser.getByRole("button", { name: "Cancel", exact: true });
    for (const [width, height] of [
      [1440, 900],
      [375, 667],
      [375, 300],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(choose).toBeInViewport({ ratio: 1 });
      await expect(cancel).toBeInViewport({ ratio: 1 });
      const left = await cancel.boundingBox();
      const right = await choose.boundingBox();
      const modal = await chooser.boundingBox();
      if (!left || !right || !modal) throw new Error("Missing folder chooser controls");
      expect(Math.abs(left.y - right.y)).toBeLessThan(1);
      expect(Math.abs(left.width - right.width)).toBeLessThan(1);
      expect(Math.abs(right.x + right.width - modal.x - modal.width)).toBeLessThanOrEqual(2);
      expect(Math.abs(right.y + right.height - modal.y - modal.height)).toBeLessThanOrEqual(2);
      expect(await tree.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      expect(await chooser.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      if (height > 300)
        await chooser.screenshot({ path: test.info().outputPath(`choose-folder-${width}.png`) });
    }
    await page.keyboard.press("Escape");
    await expect(chooser).toHaveCount(0);
    expect(loadedProjects(await page.evaluate(() => window.code60.snapshot()))).not.toContainEqual(
      expect.objectContaining({ path: repo }),
    );
    await page.setViewportSize({ width: 375, height: 667 });
    // Leaving the chooser returns to the Project Selector, on the button that opened it.
    await expect(newProject).toBeFocused();
    await newProject.click();
    await pickerLabel(chooser, name).click();
    await choose.click();
    await expect(selector).toHaveCount(0);
    await expect
      .poll(async () => loadedProjects(await page.evaluate(() => window.code60.snapshot())))
      .toContainEqual(expect.objectContaining({ path: repo }));
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" })).toBe(
      "",
    );
  } finally {
    await fixture.close();
  }
});

test("browser: project Explorer selects, expands and reuses an owned preview", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  const file = "Long mixed CASE filename for a read-only preview.txt";
  try {
    for (const name of ["alpha", "beta"]) {
      const repo = join(fixture.directory, name);
      await mkdir(join(repo, "src"), { recursive: true });
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
      await writeFile(join(repo, "src", file), `${name} project contents\n`);
      execFileSync("git", ["add", "."], { cwd: repo });
      commitFixture(repo);
    }
    const { page } = await fixture.open();
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await expect(page.getByRole("banner", { name: "Code60" })).toBeVisible();
    const explorer = page.getByRole("region", { name: "File Explorer", exact: true });
    const tabsRow = filesRow(page);
    const tree = explorer.getByRole("tree");
    const folder = tree.getByRole("treeitem", { name: "src", exact: true });
    const entry = tree.getByRole("treeitem", { name: file, exact: true });
    const preview = page.getByRole("complementary", { name: "File preview" });
    const row = (item: Locator) => item.locator(".cds--tree-node__label").first();
    for (const name of ["alpha", "beta"]) {
      await openProject(page, fixture.directory, name);
      await newProjectSession(page, name);
      const chat = page
        .locator(
          `cds-aichat-history-panel-menu[data-history-group="${name}"] cds-aichat-history-panel-item`,
        )
        .first();
      await chat.click();
      await expect(chat).toHaveAttribute("selected", "");
      await showExplorer(page);
      // The File Explorer opens in the Chat Sidecar beside the active chat conversation.
      const card = await page.locator(".chat-conversations").boundingBox();
      const panel = await page.locator("#chat-sidecar .file-panel:visible").boundingBox();
      expect(card?.width ?? 0).toBeGreaterThan(240);
      expect(panel?.width ?? 0).toBeGreaterThan(240);
      expect(panel?.x ?? 0).toBeGreaterThanOrEqual((card?.x ?? 0) + (card?.width ?? 0));
      expect(panel?.height).toBeGreaterThan(100);
      // A single click selects without expanding; the chevron toggles, and a double-click on the
      // chevron toggles only once.
      await row(folder).click();
      await expect(folder).toHaveAttribute("aria-selected", "true");
      await expect(folder).toHaveAttribute("aria-expanded", "false");
      const chevron = folder.locator(".cds--tree-parent-node__toggle").first();
      await chevron.click();
      await expect(folder).toHaveAttribute("aria-expanded", "true");
      await chevron.dblclick();
      await expect(folder).toHaveAttribute("aria-expanded", "false");
      await row(folder).dblclick();
      await expect(folder).toHaveAttribute("aria-expanded", "true");
      // Compact IDE rows; a single click on a file selects it without opening it.
      expect((await row(entry).boundingBox())?.height).toBeCloseTo(24, 0);
      await row(entry).click();
      await expect(entry).toHaveAttribute("aria-selected", "true");
      await expect(preview).toHaveCount(0);
      if (name === "alpha") {
        for (const [width, label] of [
          [1440, "desktop"],
          [420, "narrow"],
        ] as const) {
          await page.setViewportSize({ width, height: 800 });
          await entry.scrollIntoViewIfNeeded();
          await explorer.screenshot({ path: test.info().outputPath(`explorer-${label}.png`) });
        }
        await page.emulateMedia({ colorScheme: "dark" });
        await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "dark");
        await explorer.screenshot({ path: test.info().outputPath("explorer-dark.png") });
        await page.emulateMedia({ forcedColors: "active" });
        await explorer.screenshot({ path: test.info().outputPath("explorer-forced.png") });
        await page.emulateMedia({ forcedColors: "none", colorScheme: "light" });
        await page.setViewportSize({ width: 1440, height: 900 });
      }
      await entry.press("Enter");
      await expect(preview).toContainText(`${name} project contents`);
      await showExplorer(page);
      await expect(folder).toHaveAttribute("aria-expanded", "true");
      await entry.press("Enter");
      await expect(preview).toContainText(`${name} project contents`);
      await expect(tabsRow.getByRole("tab", { name: file, exact: true })).toHaveCount(1);
    }
    // Expanded folders and the selected file survive switching back to the first project.
    const first = page
      .locator(
        'cds-aichat-history-panel-menu[data-history-group="alpha"] cds-aichat-history-panel-item',
      )
      .first();
    await first.click();
    await expect(first).toHaveAttribute("selected", "");
    await showExplorer(page);
    await expect(folder).toHaveAttribute("aria-expanded", "true");
    await expect(entry).toHaveAttribute("aria-selected", "true");
  } finally {
    await fixture.close();
  }
});

test("browser: file tabs of one chat share a single preview editor", async ({ browser }) => {
  const fixture = await browserApp(browser);
  try {
    const repo = join(fixture.directory, "alpha");
    await mkdir(repo, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    for (const name of ["one", "two"]) await writeFile(join(repo, `${name}.txt`), `${name} text\n`);
    execFileSync("git", ["add", "."], { cwd: repo });
    commitFixture(repo);
    const { page } = await fixture.open();
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "alpha");
    await newProjectSession(page, "alpha");
    const show = (name: string) =>
      name === "File Explorer"
        ? showExplorer(page)
        : filesRow(page).getByRole("tab", { name, exact: true }).click();
    const tree = page.getByRole("region", { name: "File Explorer", exact: true }).getByRole("tree");
    const preview = page.getByRole("complementary", { name: "File preview" });
    const editor = page.locator(".file-preview-editor-host");
    await show("File Explorer");
    await tree.getByRole("treeitem", { name: "one.txt", exact: true }).press("Enter");
    await expect(preview).toContainText("one text");
    // A mark on the editor's element survives only if later tabs reuse that same editor.
    await editor.evaluate((element) => element.setAttribute("data-kept", "true"));
    await show("File Explorer");
    await tree.getByRole("treeitem", { name: "two.txt", exact: true }).press("Enter");
    await expect(preview).toContainText("two text");
    // Returning to an open file shows its kept contents at once: no loading status in between.
    await page.evaluate(() => {
      const seen = { loading: false };
      Object.assign(window, { previewLoading: seen });
      new MutationObserver(() => {
        if (document.querySelector(".file-inspector .files-status")) seen.loading = true;
      }).observe(document.body, { childList: true, subtree: true });
    });
    await show("one.txt");
    await expect(preview).toContainText("one text");
    await expect(preview).not.toContainText("two text");
    expect(
      await page.evaluate(
        () => (window as unknown as { previewLoading: { loading: boolean } }).previewLoading,
      ),
    ).toEqual({ loading: false });
    await expect(editor).toHaveCount(1);
    await expect(editor).toHaveAttribute("data-kept", "true");
    const bounds = await editor.boundingBox();
    expect(bounds?.width).toBeGreaterThan(100);
    expect(bounds?.height).toBeGreaterThan(100);
  } finally {
    await fixture.close();
  }
});

test("browser: New Project opens 3 sibling projects, the tree reopens at their parent, and a new folder can be made", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const team = join(fixture.directory, "acme");
    const apiRepo = join(team, "api");
    const webRepo = join(team, "web");
    const scratch = join(team, "scratch");
    await mkdir(apiRepo, { recursive: true });
    await mkdir(webRepo, { recursive: true });
    await mkdir(scratch, { recursive: true });
    await mkdir(join(team, ".hidden-dir"), { recursive: true });
    for (const repo of [apiRepo, webRepo]) {
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
      commitFixture(repo);
    }
    await writeFile(join(scratch, "README.md"), "# Scratch\n");
    await writeFile(join(scratch, ".env"), "APP_MODE=local-fixture\n");

    const { page } = await fixture.open();
    await onboard(page);
    // Setup connects the default database, which opens Chats; it holds the rail.
    await openChat(page);

    // Empty Chats rail immediately exposes the Projects / Select Project CTA.
    const openProjectSelector = page.getByRole("button", { name: "Select Project", exact: true });
    const newProject = page
      .getByRole("dialog", { name: "Projects", exact: true })
      .getByRole("button", { name: "New Project", exact: true });
    const addProject = async () => {
      await openProjectSelector.click();
      await newProject.click();
    };
    await expect(openProjectSelector).toBeVisible();
    await addProject();

    // New Project in the Project Selector opens the folder tree.
    const chooser = page.getByRole("dialog", { name: "Choose folder", exact: true });
    await expect(chooser).toBeVisible();
    const choose = chooser.getByRole("button", { name: "Choose folder", exact: true });
    await expect(choose).toBeDisabled();

    // New folders are made inside the selected folder, and hidden folders are not listed.
    await pickerExpand(chooser, "acme");
    await expect(chooser.getByRole("treeitem", { name: ".hidden-dir", exact: true })).toHaveCount(
      0,
    );
    await pickerLabel(chooser, "acme").click();
    const selectedFolder = chooser.locator(".picker-selected");
    await expect(selectedFolder).toContainText("acme");
    await chooser.getByRole("button", { name: "New folder", exact: true }).click();
    await chooser.getByLabel("New folder name").fill("fresh");
    await chooser.getByRole("button", { name: "Create folder", exact: true }).click();
    await expect(chooser.getByRole("treeitem", { name: "fresh", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(selectedFolder).toContainText("fresh");
    await expect(selectedFolder).toContainText(join(team, "fresh"));
    await expect(stat(join(team, "fresh"))).resolves.toMatchObject({});

    // Project 1 (api).
    await pickerLabel(chooser, "api").click();
    await choose.click();
    await expect(chooser).toHaveCount(0);
    await expect
      .poll(async () => loadedProjects(await page.evaluate(() => window.code60.snapshot())))
      .toContainEqual(expect.objectContaining({ path: apiRepo }));

    // Project 2 (web): New Project opens the tree again, with the parent (acme) expanded.
    await addProject();
    await expect(chooser.getByRole("treeitem", { name: "web", exact: true })).toBeVisible();
    await pickerLabel(chooser, "web").click();
    await choose.click();
    await expect
      .poll(async () => loadedProjects(await page.evaluate(() => window.code60.snapshot())))
      .toContainEqual(expect.objectContaining({ path: webRepo }));

    // Project 3 (scratch, non-Git with .env): Git setup leaves .env unchecked.
    await addProject();
    await pickerLabel(chooser, "scratch").click();
    await choose.click();
    await expect
      .poll(async () => loadedProjects(await page.evaluate(() => window.code60.snapshot())))
      .toContainEqual(expect.objectContaining({ path: scratch }));

    await page.getByRole("button", { name: "Set up Git", exact: true }).click();
    const gitDialog = page.getByRole("dialog", { name: "Set up Git", exact: true });
    await expect(gitDialog.getByLabel("README.md", { exact: true })).toBeChecked();
    await expect(gitDialog.getByLabel(".env", { exact: true })).not.toBeChecked();
    await expect(gitDialog).toContainText("Possible secret");
    await gitDialog.getByRole("button", { name: "Close", exact: true }).click();
  } finally {
    await fixture.close();
  }
});

test("browser: choosing a restricted folder asks for confirmation first", async ({ browser }) => {
  const fixture = await browserApp(browser);
  try {
    // The fixture's home directory is its workspace root, and home is a restricted folder.
    const { page } = await fixture.open();
    await onboard(page);
    await openChat(page);
    await page.getByRole("button", { name: "Select Project", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Projects", exact: true })
      .getByRole("button", { name: "New Project", exact: true })
      .click();
    const chooser = page.getByRole("dialog", { name: "Choose folder", exact: true });
    const choose = chooser.getByRole("button", { name: "Choose folder", exact: true });
    await pickerLabel(chooser, fixture.directory).click();
    await choose.click();
    const confirm = page.getByRole("dialog", { name: "Open this folder?", exact: true });
    await expect(confirm).toContainText("home directory");
    await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(chooser).toBeVisible();
    expect(loadedProjects(await page.evaluate(() => window.code60.snapshot()))).not.toContainEqual(
      expect.objectContaining({ path: fixture.directory }),
    );
    await choose.click();
    await page
      .getByRole("dialog", { name: "Open this folder?", exact: true })
      .getByRole("button", { name: "Open folder", exact: true })
      .click();
    await expect(chooser).toHaveCount(0);
    await expect
      .poll(async () => loadedProjects(await page.evaluate(() => window.code60.snapshot())))
      .toContainEqual(expect.objectContaining({ path: fixture.directory }));
  } finally {
    await fixture.close();
  }
});

test("browser: File Explorer stays responsive with a 2,000-entry folder", async ({ browser }) => {
  const fixture = await browserApp(browser);
  try {
    const repo = join(fixture.directory, "large");
    const big = join(repo, "big");
    await mkdir(big, { recursive: true });
    await Promise.all(
      Array.from({ length: 2_000 }, (_, n) =>
        writeFile(join(big, `file-${String(n).padStart(4, "0")}.txt`), ""),
      ),
    );
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    commitFixture(repo);
    const { page } = await fixture.open();
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "large");
    await newProjectSession(page, "large");
    const chat = page
      .locator(
        'cds-aichat-history-panel-menu[data-history-group="large"] cds-aichat-history-panel-item',
      )
      .first();
    await chat.click();
    await showExplorer(page);
    const tree = page.getByRole("region", { name: "File Explorer", exact: true }).getByRole("tree");
    const folder = tree.getByRole("treeitem", { name: "big", exact: true });
    const chevron = folder.locator(".cds--tree-parent-node__toggle").first();
    const last = tree.getByRole("treeitem", { name: "file-1999.txt", exact: true });
    const budget = { timeout: FILE_TREE_LARGE_FOLDER_BUDGET_MS };

    let started = Date.now();
    await chevron.click();
    await expect(last).toBeAttached(budget);
    const expand = Date.now() - started;
    started = Date.now();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport(budget);
    const scroll = Date.now() - started;
    started = Date.now();
    await chevron.click();
    await expect(last).toHaveCount(0, budget);
    const collapse = Date.now() - started;
    test.info().annotations.push({
      type: "performance",
      description: `2,000 entries: expand ${expand} ms, scroll ${scroll} ms, collapse ${collapse} ms`,
    });
    for (const elapsed of [expand, scroll, collapse])
      expect(elapsed).toBeLessThan(FILE_TREE_LARGE_FOLDER_BUDGET_MS);
  } finally {
    await fixture.close();
  }
});

/**
 * Answers Open with requests in the page, so a test never starts a program on this computer.
 * Listing apps reaches the backend, which asks the system and changes nothing. As the backend
 * does, an unconfirmed Open of a script (here `.sh`) opens nothing and names it instead.
 */
async function stubOpening(page: Page, failures: { path: string; reason: string }[] = []) {
  type Request = { paths: string[]; choice: { kind: string; id?: string }; confirmed?: true };
  const opened: Request[] = [];
  await page.route("**/api/operation", async (route) => {
    const body = route.request().postDataJSON() as { operation?: string; value?: Request };
    if (body.operation !== "open-with" || !body.value) return route.continue();
    const { paths, choice, confirmed } = body.value;
    opened.push({ paths, choice, ...(confirmed ? { confirmed } : {}) });
    const runnable =
      confirmed || choice.kind !== "default" ? [] : paths.filter((path) => path.endsWith(".sh"));
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        cancelled: false,
        app: "TextEdit",
        failures: runnable.length ? [] : failures.splice(0),
        runnable,
      }),
    });
  });
  return { opened, fail: (path: string, reason = "missing") => failures.push({ path, reason }) };
}

test("browser: Explorer rows open in installed apps from a right-click menu", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const repo = join(fixture.directory, "apps");
    await mkdir(join(repo, "src"), { recursive: true });
    await writeFile(join(repo, "notes.txt"), "notes\n");
    await writeFile(join(repo, "src", "main.txt"), "main\n");
    await writeFile(join(repo, "run.sh"), "echo run\n");
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    commitFixture(repo);
    const { page } = await fixture.open();
    const stub = await stubOpening(page);
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "apps");
    await newProjectSession(page, "apps");
    const chat = page
      .locator(
        'cds-aichat-history-panel-menu[data-history-group="apps"] cds-aichat-history-panel-item',
      )
      .first();
    await chat.click();
    await showExplorer(page);
    const explorer = page.getByRole("region", { name: "File Explorer", exact: true });
    const tree = explorer.getByRole("tree");
    const folder = tree.getByRole("treeitem", { name: "src", exact: true });
    const notes = tree.getByRole("treeitem", { name: "notes.txt", exact: true });
    const label = (item: Locator) => item.locator(".cds--tree-node__label").first();
    const preview = page.getByRole("complementary", { name: "File preview" });
    const toasts = page
      .getByRole("region", { name: "Notifications" })
      .locator(".carbon-toast-owner");
    const menu = page.locator(".tree-open-menu");
    const offered = (await page.evaluate(() => window.code60.snapshot())).openWith === true;
    expect(offered).toBe(process.platform !== "linux");

    // A double-click on a file opens it in its default app instead of a preview; on a folder it
    // still expands it.
    await label(notes).dblclick();
    await expect.poll(() => stub.opened.length).toBe(1);
    expect(stub.opened[0]).toEqual({ paths: ["notes.txt"], choice: { kind: "default" } });
    await expect(preview).toHaveCount(0);
    await label(folder).dblclick();
    await expect(folder).toHaveAttribute("aria-expanded", "true");
    expect(stub.opened).toHaveLength(1);

    // Right-click: Open above Open with, whose apps come from the system.
    await label(notes).click({ button: "right" });
    await expect(menu).toBeVisible();
    const open = menu.getByRole("menuitem", { name: "Open", exact: true });
    await expect(open).toBeVisible();
    const openWith = menu.getByRole("menuitem", { name: "Open with", exact: true });
    if (offered) {
      await openWith.hover();
      const other = menu.getByRole("menuitem", { name: "Other…", exact: true });
      await expect(other).toBeVisible();
      const items = menu.locator('[role="menu"] [role^="menuitem"]');
      await expect(items.first()).not.toHaveText("Finding apps…");
      const first = await items.first().textContent();
      // The default app, when the system has one for text files, is listed first and marked.
      if ((await items.count()) > 1) expect(first).toMatch(/\(default\)$/);
      await page.screenshot({ path: test.info().outputPath("open-with-submenu.png") });
      await explorer.screenshot({ path: test.info().outputPath("open-with-explorer.png") });
      if ((await items.count()) > 1) {
        await items.first().click();
        await expect(menu).toHaveCount(0);
        await expect.poll(() => stub.opened.length).toBe(2);
        expect(stub.opened[1]?.choice.kind).toBe("app");
      } else await page.keyboard.press("Escape");
    } else {
      await expect(openWith).toHaveCount(0);
      await page.keyboard.press("Escape");
    }
    await expect(menu).toHaveCount(0);

    // Several selected: Open applies to each, and every failure has its own toast.
    const main = tree.getByRole("treeitem", { name: "main.txt", exact: true });
    await label(notes).click();
    await label(main).click({ modifiers: ["ControlOrMeta"] });
    await expect(notes).toHaveAttribute("aria-selected", "true");
    await expect(main).toHaveAttribute("aria-selected", "true");
    await label(main).click({ button: "right" });
    await expect(page.getByRole("menu", { name: "2 selected items" })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("open-with-menu-selection.png") });
    const before = stub.opened.length;
    stub.fail("src/main.txt");
    stub.fail("notes.txt", "failed");
    await menu.getByRole("menuitem", { name: "Open", exact: true }).click();
    await expect.poll(() => stub.opened.length).toBe(before + 1);
    expect(stub.opened.at(-1)).toEqual({
      paths: ["notes.txt", "src/main.txt"],
      choice: { kind: "default" },
    });
    await expect(toasts.filter({ hasText: "“main.txt” was moved or deleted." })).toBeVisible();
    await expect(
      toasts.filter({ hasText: "Could not open “notes.txt” in TextEdit." }),
    ).toBeVisible();
    // The tree is left as it was.
    await expect(main).toHaveAttribute("aria-selected", "true");
    await expect(folder).toHaveAttribute("aria-expanded", "true");

    // A script runs as a program: a double-click asks first, with Cancel as the default, and
    // Cancel opens nothing.
    const script = tree.getByRole("treeitem", { name: "run.sh", exact: true });
    const ask = page.getByRole("dialog", { name: "Run “run.sh”?" });
    const asked = stub.opened.length;
    await label(script).dblclick();
    await expect(ask).toBeVisible();
    await expect(ask).toContainText("will run as a program on this computer");
    await expect(ask.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await page.screenshot({ path: test.info().outputPath("open-run-confirmation.png") });
    await ask.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(ask).toHaveCount(0);
    expect(stub.opened.slice(asked)).toEqual([{ paths: ["run.sh"], choice: { kind: "default" } }]);
    // Run opens it.
    await label(script).dblclick();
    await ask.getByRole("button", { name: "Run", exact: true }).click();
    await expect(ask).toHaveCount(0);
    await expect.poll(() => stub.opened.length).toBe(asked + 3);
    expect(stub.opened.at(-1)).toEqual({
      paths: ["run.sh"],
      choice: { kind: "default" },
      confirmed: true,
    });
    // Several selected with one script: one question naming it, then one Open for all.
    await label(notes).click();
    await label(script).click({ modifiers: ["ControlOrMeta"] });
    await label(script).click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Open", exact: true }).click();
    await expect(ask).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await ask.getByRole("button", { name: "Run", exact: true }).click();
    await expect.poll(() => stub.opened.length).toBe(asked + 5);
    expect(stub.opened.at(-1)).toEqual({
      paths: ["notes.txt", "run.sh"],
      choice: { kind: "default" },
      confirmed: true,
    });
  } finally {
    await fixture.close();
  }
});

test("browser: an HTML file shows as a page beside the chat, apart from Code60", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const repo = join(fixture.directory, "site");
    await mkdir(join(repo, "dist", "assets"), { recursive: true });
    await mkdir(join(repo, "docs"));
    const page1 = (title: string) =>
      `<!doctype html><title>Site</title><link rel="stylesheet" href="./assets/site.css"><h1>${title}</h1><p id="script">no script</p><a href="../docs">Docs</a><script type="module" src="/assets/app.js"></script>`;
    await writeFile(join(repo, "dist", "index.html"), page1("First build"));
    await writeFile(join(repo, "dist", "assets", "site.css"), "h1 { color: rgb(1, 2, 3); }");
    await writeFile(
      join(repo, "dist", "assets", "app.js"),
      'localStorage.setItem("seen", "yes"); document.querySelector("#script").textContent = "script ran";',
    );
    await writeFile(join(repo, "docs", "index.html"), "<h1>The docs</h1>");
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    commitFixture(repo);
    const { page } = await fixture.open();
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "site");
    await newProjectSession(page, "site");
    await page
      .locator(
        'cds-aichat-history-panel-menu[data-history-group="site"] cds-aichat-history-panel-item',
      )
      .first()
      .click();
    await showExplorer(page);
    const tree = page.getByRole("region", { name: "File Explorer", exact: true }).getByRole("tree");
    const label = (name: string) =>
      tree.getByRole("treeitem", { name, exact: true }).locator(".cds--tree-node__label").first();
    await label("dist").dblclick();
    await label("index.html").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Preview", exact: true }).click();

    const inspector = page.getByRole("complementary", { name: "File preview" });
    const frame = inspector.frameLocator("iframe");
    await expect(frame.getByRole("heading", { name: "First build" })).toBeVisible();
    await expect(frame.getByRole("heading")).toHaveCSS("color", "rgb(1, 2, 3)");
    await expect(frame.locator("#script")).toHaveText("script ran");
    const bounds = await inspector.locator("iframe").boundingBox();
    expect(bounds?.height).toBeGreaterThan(300);
    await page.screenshot({ path: test.info().outputPath("html-preview.png") });
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "dark");
    await page.screenshot({ path: test.info().outputPath("html-preview-dark.png") });

    // Its origin is not Code60's: it can neither read the backend nor reach into the window.
    const shown = page
      .frames()
      .find((each) => /^http:\/\/[0-9a-f]{32}\.localhost/.test(each.url()));
    if (!shown) throw new Error("No preview frame");
    const app = new URL(page.url()).origin;
    expect(
      await shown.evaluate(async (origin) => {
        const reach = async (action: () => unknown) => {
          try {
            await action();
            return "reached";
          } catch {
            return "refused";
          }
        };
        return [
          await reach(() => window.parent.document.title),
          await reach(() => fetch(`${origin}/api/session`, { method: "POST", body: "{}" })),
        ];
      }, app),
    ).toEqual(["refused", "refused"]);
    const outside = await page.request.get(`${new URL(shown.url()).origin}/.git/config`);
    expect(outside.status()).toBe(404);

    // The page loads again when the file changes, and its source stays one switch away.
    await writeFile(join(repo, "dist", "index.html"), page1("Second build"));
    await expect(frame.getByRole("heading", { name: "Second build" })).toBeVisible({
      timeout: FILE_POLL_WAIT_MS,
    });
    await frame.getByRole("link", { name: "Docs" }).click();
    await expect(frame.getByRole("heading", { name: "The docs" })).toBeVisible();
    await inspector.getByRole("button", { name: "Reload preview" }).click();
    await expect(frame.getByRole("heading", { name: "Second build" })).toBeVisible();
    await expect(inspector.getByRole("link", { name: "Open in browser" })).toHaveAttribute(
      "href",
      /^http:\/\/[0-9a-f]{32}\.localhost:\d+\/dist\/index\.html$/,
    );
    await inspector.getByRole("tab", { name: "Source", exact: true }).click();
    await expect(inspector.locator(".monaco-editor")).toBeVisible();
    await expect(inspector.locator("iframe")).toHaveCount(0);
    await inspector.getByRole("tab", { name: "Preview", exact: true }).click();
    await expect(frame.getByRole("heading", { name: "Second build" })).toBeVisible();
  } finally {
    await fixture.close();
  }
});
