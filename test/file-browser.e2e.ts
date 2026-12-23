import { execFileSync } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { loadedProjects } from "../src/bridge/index.js";
import { openChat } from "./fixtures/browser-actions.js";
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
import { FILE_TREE_LARGE_FOLDER_BUDGET_MS } from "./support/budgets.js";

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
    await launch.click();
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
    await launch.click();
    await pickerLabel(chooser, name).click();
    await choose.click();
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
    const selector = page.getByRole("combobox", { name: "Files view", exact: true });
    const tree = explorer.getByRole("tree");
    const folder = tree.getByRole("treeitem", { name: "src", exact: true });
    const entry = tree.getByRole("treeitem", { name: file, exact: true });
    const preview = page.getByRole("complementary", { name: "File preview" });
    const row = (item: Locator) => item.locator(".cds--tree-node__label").first();
    const showExplorer = async () => {
      await selector.click();
      await page.getByRole("option", { name: "File Explorer", exact: true }).click();
    };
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
      const toggle = page.getByRole("button", { name: "Toggle files panel", exact: true });
      if (!(await selector.isVisible()))
        await toggle.and(page.locator('[aria-expanded="false"]')).click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      const grip = page.getByRole("button", { name: "Resize files panel", exact: true });
      await expect(grip).toBeVisible();
      const panel = page.getByRole("complementary", { name: "Files panel", exact: true });
      const divider = await page
        .locator(".chat-history-rail")
        .evaluate((rail) => getComputedStyle(rail).borderInlineEnd);
      await expect(panel).toHaveCSS("border-inline-start", divider);
      const bounds = await grip.boundingBox();
      expect(bounds?.width).toBeLessThanOrEqual(8);
      expect(bounds?.height).toBeGreaterThan(100);
      await showExplorer();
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
      await showExplorer();
      await expect(folder).toHaveAttribute("aria-expanded", "true");
      await entry.dblclick();
      await expect(preview).toContainText(`${name} project contents`);
      await selector.click();
      await expect(page.getByRole("option", { name: file, exact: true })).toHaveCount(1);
      await selector.press("Escape");
    }
    // Expanded folders and the selected file survive switching back to the first project.
    const first = page
      .locator(
        'cds-aichat-history-panel-menu[data-history-group="alpha"] cds-aichat-history-panel-item',
      )
      .first();
    await first.click();
    await expect(first).toHaveAttribute("selected", "");
    await showExplorer();
    await expect(folder).toHaveAttribute("aria-expanded", "true");
    await expect(entry).toHaveAttribute("aria-selected", "true");
  } finally {
    await fixture.close();
  }
});

test("browser: file tabs of one panel share a single preview editor", async ({ browser }) => {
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
    const selector = page.getByRole("combobox", { name: "Files view", exact: true });
    const toggle = page.getByRole("button", { name: "Toggle files panel", exact: true });
    if (!(await selector.isVisible()))
      await toggle.and(page.locator('[aria-expanded="false"]')).click();
    const show = async (name: string) => {
      await selector.click();
      await page.getByRole("option", { name, exact: true }).click();
    };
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

test("browser: Add Project opens 3 sibling projects, the tree reopens at their parent, and a new folder can be made", async ({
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

    // Empty Chats rail immediately exposes the Projects / Add Project CTA.
    const addProject = page.getByRole("button", { name: "Add Project", exact: true });
    await expect(addProject).toBeVisible();
    await addProject.click();

    // Add Project always opens the folder tree.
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

    // Project 2 (web): Add Project opens the tree again, with the parent (acme) expanded.
    await addProject.click();
    await expect(chooser.getByRole("treeitem", { name: "web", exact: true })).toBeVisible();
    await pickerLabel(chooser, "web").click();
    await choose.click();
    await expect
      .poll(async () => loadedProjects(await page.evaluate(() => window.code60.snapshot())))
      .toContainEqual(expect.objectContaining({ path: webRepo }));

    // Project 3 (scratch, non-Git with .env): Git setup leaves .env unchecked.
    await addProject.click();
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
    await page.getByRole("button", { name: "Add Project", exact: true }).click();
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
    const selector = page.getByRole("combobox", { name: "Files view", exact: true });
    const toggle = page.getByRole("button", { name: "Toggle files panel", exact: true });
    if (!(await selector.isVisible()))
      await toggle.and(page.locator('[aria-expanded="false"]')).click();
    await selector.click();
    await page.getByRole("option", { name: "File Explorer", exact: true }).click();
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
