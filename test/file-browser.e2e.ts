import { execFileSync } from "node:child_process";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  browserApp,
  createDatabase,
  newProjectSession,
  onboard,
  openProject,
} from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";

test("browser: host chooser navigates, recovers, and creates and reopens the chosen database", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  const root = fixture.directory;
  const longName = "Quarterly project notes ".repeat(5).trim();
  try {
    await mkdir(join(root, longName));
    await mkdir(join(root, "Archives"));
    const { page } = await fixture.open({ hasTouch: true });
    await onboard(page);
    await page.getByRole("button", { name: "Workspace", exact: true }).click();
    await page.getByRole("button", { name: "Select or create database" }).click();
    const launch = page.getByRole("button", { name: "Create database…", exact: true });
    await launch.click();
    const picker = page.getByRole("dialog", { name: "Create database", exact: true });
    const button = (name: string) => picker.getByRole("button", { name, exact: true });
    const row = (name: string) => picker.getByRole("option", { name, exact: true });
    const at = (location: string) =>
      expect(picker.locator(".picker-location")).toHaveText(location);
    // Database picker starts directly in the default databases directory inside root.
    await expect(picker.locator(".picker-location")).toContainText("databases");
    await picker
      .getByRole("navigation", { name: "Folder path", exact: true })
      .getByRole("button", { name: root, exact: true })
      .click();
    await at(root);
    await expect(button("Up")).toBeDisabled();
    await row("Archives").tap();
    await expect(row("Archives")).toHaveAttribute("aria-selected", "true");
    await at(root);
    await button("Open Archives").tap();
    await at(join(root, "Archives"));
    await button("Up").click();
    await at(root);
    await button("Back").click();
    await at(join(root, "Archives"));
    await button("Forward").click();
    await at(root);
    await row(longName).click();
    await row(longName).press("a");
    await expect(row("Archives")).toBeFocused();
    await rename(join(root, "Archives"), join(root, "Moved"));
    await row("Archives").press("Enter");
    await expect(picker.getByRole("alert").filter({ hasText: /\S/ })).toBeVisible();
    await at(root);
    await rename(join(root, "Moved"), join(root, "Archives"));
    await button("Retry").click();
    await at(join(root, "Archives"));
    await button("Back").click();
    await row(longName).dblclick();
    await at(join(root, longName));
    await expect(button("Forward")).toBeDisabled();
    await expect(picker.getByText("No items in this location.")).toBeVisible();
    await button("Up").click();
    await at(root);
    for (const [width, name] of [
      [1280, "desktop"],
      [390, "narrow"],
    ] as const) {
      await page.setViewportSize({ width, height: 760 });
      await page.screenshot({ path: test.info().outputPath(`chooser-${name}.png`) });
      expect(await picker.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "dark");
    await page.screenshot({ path: test.info().outputPath("chooser-dark.png") });
    await page.emulateMedia({ forcedColors: "active" });
    await row(longName).click();
    await expect(row(longName)).toHaveAttribute("aria-selected", "true");
    await page.screenshot({ path: test.info().outputPath("chooser-forced.png") });
    await page.emulateMedia({ forcedColors: "none" });
    await button("New folder").click();
    const name = picker.getByLabel("New folder name");
    await name.press("Escape");
    await expect(name).toHaveCount(0);
    await expect(button("New folder")).toBeFocused();
    await button("New folder").click();
    await name.fill("Uncreated");
    await button("Dismiss").click();
    await expect(name).toHaveCount(0);
    await expect(stat(join(root, "Uncreated"))).rejects.toMatchObject({ code: "ENOENT" });
    await button("New folder").click();
    await name.fill("Archives");
    await name.press("Enter");
    await expect(picker.getByRole("alert").filter({ hasText: /\S/ })).toBeVisible();
    await expect(name).toHaveValue("Archives");
    await name.fill("WorkspaceData");
    await name.press("Enter");
    await at(join(root, "WorkspaceData"));
    expect((await stat(join(root, "WorkspaceData"))).isDirectory()).toBe(true);
    await picker.getByLabel("Database filename").fill("Work.sqlite");
    await picker.getByLabel("Database filename").press("Enter");
    await expect(picker).toHaveCount(0);
    const target = join(root, "WorkspaceData", "Work.sqlite");
    expect((await readFile(target)).subarray(0, 16).toString()).toBe("SQLite format 3\0");
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByRole("banner", { name: "Code60" })).toBeVisible();
    await page.getByRole("button", { name: "Workspace", exact: true }).click();
    const databases = page.getByRole("button", { name: "Select or create database" });
    await databases.click();
    await launch.click();
    await picker
      .getByRole("navigation", { name: "Folder path", exact: true })
      .getByRole("button", { name: root, exact: true })
      .click();
    await row("WorkspaceData").dblclick();
    await picker.getByLabel("Database filename").fill("Work.sqlite");
    const before = await readFile(target);
    await button("Create database").click();
    await expect(picker.getByRole("alert").filter({ hasText: /\S/ })).toBeVisible();
    expect(await readFile(target)).toEqual(before);
    await button("Cancel").click();
    await expect(picker).toHaveCount(0);
    const open = page.getByRole("button", { name: "Open existing database…" });
    if (!(await open.isVisible())) await databases.click();
    await open.click();
    const reopen = page.getByRole("dialog", { name: "Open database", exact: true });
    await reopen
      .getByRole("navigation", { name: "Folder path", exact: true })
      .getByRole("button", { name: root, exact: true })
      .click();
    await reopen.getByRole("option", { name: "WorkspaceData", exact: true }).dblclick();
    await reopen.getByRole("option", { name: "Work.sqlite", exact: true }).click();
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
    const launch = page.locator("cds-aichat-history-toolbar cds-icon-button");
    await launch.click();
    const chooser = page.getByRole("dialog", { name: "Choose folder", exact: true });
    await expect(chooser).toBeVisible();
    const list = chooser.getByRole("listbox");
    const project = chooser.getByRole("option", { name, exact: true });
    await project.click();
    await expect(project).toHaveAttribute("aria-selected", "true");
    await expect(
      chooser.getByRole("region", { name: "Selection summary", exact: true }),
    ).toContainText(repo);
    const cancel = chooser.getByRole("button", { name: "Cancel", exact: true });
    const choose = chooser.getByRole("button", { name: "Choose folder", exact: true });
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
      expect(
        await list.evaluate(
          (el) => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth + 1,
        ),
      ).toBe(true);
      expect(await chooser.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      if (height > 300)
        await chooser.screenshot({ path: test.info().outputPath(`choose-folder-${width}.png`) });
    }
    await page.keyboard.press("Escape");
    await expect(chooser).toHaveCount(0);
    expect((await page.evaluate(() => window.code60.snapshot())).directory).not.toBe(repo);
    await page.setViewportSize({ width: 375, height: 667 });
    await launch.click();
    await project.click();
    await choose.click();
    await expect
      .poll(async () => (await page.evaluate(() => window.code60.snapshot())).directory)
      .toBe(repo);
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
      const bounds = await grip.boundingBox();
      expect(bounds?.width).toBeLessThanOrEqual(8);
      expect(bounds?.height).toBeGreaterThan(100);
      await selector.click();
      await page.getByRole("option", { name: "File Explorer", exact: true }).click();
      await folder.click();
      await expect(folder).toHaveAttribute("aria-expanded", "false");
      await folder.locator("[data-disclosure]").click();
      await entry.click();
      await expect(entry).toHaveAttribute("aria-selected", "true");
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
      const preview = page.getByRole("complementary", { name: "File preview" });
      await expect(preview).toContainText(`${name} project contents`);
      await selector.click();
      await page.getByRole("option", { name: "File Explorer", exact: true }).click();
      await expect(folder).toHaveAttribute("aria-expanded", "true");
      await entry.dblclick();
      await expect(preview).toContainText(`${name} project contents`);
      await selector.click();
      await expect(page.getByRole("option", { name: file, exact: true })).toHaveCount(1);
      await selector.press("Escape");
    }
  } finally {
    await fixture.close();
  }
});

test("browser: post-registration Add Project opens 3 sibling projects remembering parent, supports deselect/trust controls, and leaves .env unchecked in Git setup", async ({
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

    // Empty Chats rail immediately exposes the Projects / Add Project CTA.
    const addProject = page.getByRole("button", { name: "Add Project", exact: true });
    await expect(addProject).toBeVisible();
    await addProject.click();

    // Recent projects are empty, so Add Project jumps straight to HostPicker.
    const chooser = page.getByRole("dialog", { name: "Choose folder", exact: true });
    await expect(chooser).toBeVisible();

    // The home directory is never the silent default target: nothing is chosen, and no warning
    // is shown, until the user picks a folder or explicitly uses the current one.
    const opening = chooser.getByRole("region", { name: "Selection summary", exact: true });
    await expect(opening).toContainText("Select a folder to open.");
    await expect(chooser.getByRole("alert").filter({ hasText: "Restricted folder" })).toHaveCount(
      0,
    );
    await expect(
      chooser.getByRole("button", { name: "Choose folder", exact: true }),
    ).toBeDisabled();
    await chooser.getByRole("button", { name: "Use current folder", exact: true }).click();
    await expect(chooser.getByRole("alert").filter({ hasText: "Restricted folder" })).toBeVisible();
    await expect(
      chooser.getByRole("button", { name: "Choose folder", exact: true }),
    ).toBeDisabled();

    await chooser.getByRole("button", { name: "Open acme", exact: true }).click();
    await expect(chooser.locator(".picker-location")).toContainText("acme");

    // Dotfiles hidden by default; Show hidden folders reveals .hidden-dir.
    await expect(chooser.getByRole("option", { name: ".hidden-dir", exact: true })).toHaveCount(0);
    await chooser.getByText("Show hidden folders", { exact: true }).click();
    await expect(chooser.getByLabel("Show hidden folders", { exact: true })).toBeChecked();
    await expect(chooser.getByRole("option", { name: ".hidden-dir", exact: true })).toBeVisible();
    await chooser.getByText("Show hidden folders", { exact: true }).click();
    await expect(chooser.getByLabel("Show hidden folders", { exact: true })).not.toBeChecked();

    // Selecting a child updates target preview; deselecting reverts target to current folder.
    const summary = chooser.getByRole("region", { name: "Selection summary", exact: true });
    const apiOption = chooser.getByRole("option", { name: "api", exact: true });
    await apiOption.click();
    await expect(summary).toContainText(`Selected: ${apiRepo}`);
    await expect(summary).toContainText("Repository: changes stay in isolated worktrees");
    await expect(summary).toContainText("None. Agents run with your OS user permissions.");
    await chooser.getByRole("button", { name: "Use current folder", exact: true }).click();
    await expect(summary).toContainText(`Selected: ${team}`);

    // Select Project 1 (api) and turn off auto-approve inline before opening.
    await apiOption.click();
    await chooser.getByText("Turn off auto-approve before opening", { exact: true }).click();
    await expect(
      chooser.getByLabel("Turn off auto-approve before opening", { exact: true }),
    ).toBeChecked();
    await chooser.getByRole("button", { name: "Choose folder", exact: true }).click();
    await expect(chooser).toHaveCount(0);
    await expect
      .poll(async () => {
        const snap = await page.evaluate(() => window.code60.snapshot());
        return snap.directory === apiRepo && snap.orchestration.allowAll === false;
      })
      .toBe(true);

    // Project 2 (web): chooser remembers the parent directory (acme) directly.
    await addProject.click();
    await page
      .getByRole("dialog", { name: "Open Project", exact: true })
      .getByRole("button", { name: "Open Folder", exact: true })
      .click();
    await expect(chooser.locator(".picker-location")).toContainText("acme");
    await chooser.getByRole("option", { name: "web", exact: true }).click();
    await chooser.getByRole("button", { name: "Choose folder", exact: true }).click();
    await expect
      .poll(async () => (await page.evaluate(() => window.code60.snapshot())).directory)
      .toBe(webRepo);

    // Project 3 (scratch, non-Git with .env): chooser opens in acme, warns No Git, and GitSetup leaves .env unchecked.
    await addProject.click();
    await page
      .getByRole("dialog", { name: "Open Project", exact: true })
      .getByRole("button", { name: "Open Folder", exact: true })
      .click();
    await expect(chooser.locator(".picker-location")).toContainText("acme");
    await chooser.getByRole("option", { name: "scratch", exact: true }).click();
    await expect(summary).toContainText("Not a repository: agents edit these files in place");
    await chooser.getByRole("button", { name: "Choose folder", exact: true }).click();
    await expect
      .poll(async () => (await page.evaluate(() => window.code60.snapshot())).directory)
      .toBe(scratch);

    await page.getByRole("button", { name: "Set up Git", exact: true }).click();
    const gitDialog = page.getByRole("dialog", { name: "Set up Git", exact: true });
    await expect(gitDialog.getByLabel("README.md", { exact: true })).toBeChecked();
    await expect(gitDialog.getByLabel(".env", { exact: true })).not.toBeChecked();
    await expect(gitDialog).toContainText("Possible secret file: unchecked by default");
    await gitDialog.getByRole("button", { name: "Close", exact: true }).click();
  } finally {
    await fixture.close();
  }
});
