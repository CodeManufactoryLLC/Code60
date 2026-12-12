import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
  createDatabase,
  expandNavigation,
  onboard,
  openNavigation,
  openProject,
} from "./fixtures/browser-actions.js";
import { browserApp } from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";

const columnTitles = (page: Page) => page.locator(".project-task-column-title");
const column = (page: Page, name: string) =>
  page.locator(".project-task-column").filter({
    has: page.locator(".project-task-column-title", { hasText: new RegExp(`^${name} \\(`) }),
  });
async function columnMenu(page: Page, name: string, item: string) {
  await page.getByRole("button", { name: `More actions for column ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

test("browser: Projects board adds, renames, moves and deletes columns and saves custom tags", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const repo = join(fixture.directory, "tasks-project");
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    commitFixture(repo);
    const { page } = await fixture.open();
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "tasks-project");
    await openNavigation(page);
    await page.locator("#navigation-sidebar").getByRole("tab", { name: "Projects" }).click();

    // A project starts with the four default columns, then New column.
    await expect(columnTitles(page)).toHaveText([
      "Backlog (0)",
      "Ready (0)",
      "In-Progress (0)",
      "Done (0)",
    ]);

    // Add a column at the end; a taken name is refused before saving.
    await page.getByRole("button", { name: "New column", exact: true }).click();
    const columnDialog = page.getByRole("dialog", { name: "New column", exact: true });
    const name = columnDialog.getByLabel("Name", { exact: true });
    await name.fill("done");
    await columnDialog.getByRole("button", { name: "Add column", exact: true }).click();
    await expect(columnDialog.getByText("Another column has this name")).toBeVisible();
    await name.fill("Review");
    await columnDialog.getByRole("button", { name: "Add column", exact: true }).click();
    await expect(columnDialog).toHaveCount(0);
    await expect(columnTitles(page)).toHaveText([
      "Backlog (0)",
      "Ready (0)",
      "In-Progress (0)",
      "Done (0)",
      "Review (0)",
    ]);

    // Rename it, then move it left of Done.
    await columnMenu(page, "Review", "Rename");
    const rename = page.getByRole("dialog", { name: "Rename column", exact: true });
    await rename.getByLabel("Name", { exact: true }).fill("QA");
    await rename.getByRole("button", { name: "Save", exact: true }).click();
    await expect(rename).toHaveCount(0);
    await columnMenu(page, "QA", "Move left");
    await expect(columnTitles(page)).toHaveText([
      "Backlog (0)",
      "Ready (0)",
      "In-Progress (0)",
      "QA (0)",
      "Done (0)",
    ]);
    await page
      .getByRole("button", { name: "More actions for column Backlog", exact: true })
      .click();
    await expect(page.getByRole("menuitem", { name: "Move left", exact: true })).toBeDisabled();
    await page.keyboard.press("Escape");

    // Create a task in the new column with tags added by Enter and by comma.
    await page.getByRole("button", { name: "New task", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "New task", exact: true });
    await editor.getByLabel("Name", { exact: true }).fill("Write docs");
    await editor.getByLabel("Column", { exact: true }).selectOption({ label: "QA" });
    const tags = editor.getByLabel("Tags", { exact: true });
    await tags.fill("UI");
    await tags.press("Enter");
    await tags.pressSequentially("needs review,");
    const chips = editor.getByRole("list", { name: "Tags on this task" }).getByRole("listitem");
    await expect(chips).toHaveCount(2);
    await expect(chips.nth(0)).toContainText("UI");
    await expect(chips.nth(1)).toContainText("needs review");
    // A tag's remove button takes it off; typing it again puts it back.
    await editor.getByRole("button", { name: "Remove needs review", exact: true }).click();
    await expect(chips).toHaveCount(1);
    await tags.fill("needs review");
    await tags.press("Enter");
    await expect(chips).toHaveCount(2);
    await expect(tags).toHaveValue("");
    await editor.getByRole("button", { name: "Create task", exact: true }).click();
    await expect(editor).toHaveCount(0);
    const card = column(page, "QA").locator(".project-task-card");
    await expect(card).toHaveCount(1);
    await expect(card.getByRole("list", { name: "Tags" }).getByRole("listitem")).toHaveText([
      "UI",
      "needs review",
    ]);
    await page.screenshot({ path: test.info().outputPath("project-board-custom.png") });

    // Columns and tags are saved in the database, so a reload keeps them.
    await page.reload();
    await expect(columnTitles(page)).toHaveText([
      "Backlog (0)",
      "Ready (0)",
      "In-Progress (0)",
      "QA (1)",
      "Done (0)",
    ]);
    await expect(column(page, "QA").getByText("needs review", { exact: true })).toBeVisible();

    // Deleting a column asks first and moves its tasks to the column before it.
    await columnMenu(page, "QA", "Delete");
    const confirm = page.getByRole("dialog", { name: "Delete column?", exact: true });
    await expect(confirm).toContainText('Delete "QA"? Its 1 task will move to "In-Progress".');
    await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(columnTitles(page)).toHaveCount(5);
    await columnMenu(page, "QA", "Delete");
    await confirm.getByRole("button", { name: "Delete column", exact: true }).click();
    await expect(columnTitles(page)).toHaveText([
      "Backlog (0)",
      "Ready (0)",
      "In-Progress (1)",
      "Done (0)",
    ]);
    await expect(column(page, "In-Progress").getByText("UI", { exact: true })).toBeVisible();
  } finally {
    await fixture.close();
  }
});

test("browser: Factory shows a card for each Factory and creates one with New Factory", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    for (const name of ["factory-one", "factory-two"]) {
      const repo = join(fixture.directory, name);
      await mkdir(repo);
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
      commitFixture(repo);
    }
    const { page } = await fixture.open();
    page.setDefaultTimeout(10_000);
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "factory-one");
    await openProject(page, fixture.directory, "factory-two");
    await expandNavigation(page, "Settings");
    const nav = await openNavigation(page);
    await nav.getByRole("tab", { name: "Plugins", exact: true }).click();
    const factorySwitch = page.getByRole("switch", { name: "Factory", exact: true });
    // The toggle's own label covers its button, so it is switched from the keyboard.
    await factorySwitch.focus();
    await page.keyboard.press("Space");
    await expect(factorySwitch).toBeChecked();
    await expect
      .poll(async () => (await page.evaluate(() => window.code60.snapshot())).plugins?.factory)
      .toBe(true);
    await page.getByRole("link", { name: "Code60", exact: true }).click();
    await page.getByRole("button", { name: "Open Apps", exact: true }).click();
    await page.getByRole("button", { name: "Open Factory", exact: true }).click();

    const main = page.getByRole("main", { name: "Factory", exact: true });
    await expect(main.getByText("No Factories yet.", { exact: true })).toBeVisible();

    // New Factory walks Project, Build, Review and Merge, then turns the Factory on.
    await main.getByRole("button", { name: "New Factory", exact: true }).click();
    const wizard = page.getByRole("dialog", { name: "New Factory" });
    await wizard.getByLabel("Project", { exact: true }).selectOption({ label: "factory-one" });
    for (let step = 0; step < 3; step++)
      await wizard.getByRole("button", { name: "Next", exact: true }).click();
    await wizard.getByRole("button", { name: "Create Factory", exact: true }).click();
    await expect(wizard).toBeHidden();

    const cards = main.getByRole("list", { name: "Factories", exact: true }).getByRole("listitem");
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText("factory-one");
    await expect(cards.first()).toContainText("On");

    // The gear opens the settings, with the switch on.
    await cards.first().getByRole("button", { name: "factory-one settings", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "factory-one settings" });
    await expect(settings.getByRole("switch", { name: "Factory", exact: true })).toBeChecked();
    await settings.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(settings).toBeHidden();
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.screenshot({ path: test.info().outputPath("factory-projects.png"), fullPage: true });
  } finally {
    await fixture.close();
  }
});

test("browser: OpenSpec lists every project's changes under its name", async ({ browser }) => {
  const fixture = await browserApp(browser);
  try {
    for (const [name, change] of [
      ["spec-one", "add-sign-in"],
      ["spec-two", "add-search"],
    ] as const) {
      const repo = join(fixture.directory, name);
      await mkdir(join(repo, "openspec", "changes", change), { recursive: true });
      await writeFile(
        join(repo, "openspec", "changes", change, "tasks.md"),
        "## 1. Build\n- [x] 1.1 Start\n- [ ] 1.2 Finish\n",
      );
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
      commitFixture(repo);
    }
    const { page } = await fixture.open();
    page.setDefaultTimeout(10_000);
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "spec-one");
    await openProject(page, fixture.directory, "spec-two");
    await page.getByRole("link", { name: "Code60", exact: true }).click();
    await page.getByRole("button", { name: "Open Apps", exact: true }).click();
    await page.getByRole("button", { name: "Open OpenSpec", exact: true }).click();

    const list = page.getByRole("navigation", { name: "Changes", exact: true });
    // Projects keep the order the database lists them in, the newest first.
    await expect(list.getByRole("heading")).toHaveText(["spec-two", "spec-one"]);
    await expect(list.getByRole("region", { name: "spec-two", exact: true })).toContainText(
      "add-search1 of 2 tasks done",
    );
    // Choosing the other project's change opens it; the filter then narrows the list to one.
    await list.getByRole("button", { name: /^add-sign-in/ }).click();
    await expect(page.getByRole("region", { name: "add-sign-in", exact: true })).toBeVisible();
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.screenshot({ path: test.info().outputPath("openspec-projects.png") });
    await page
      .getByRole("tabpanel", { name: "OpenSpec", exact: true })
      .getByLabel("Project", { exact: true })
      .selectOption({ label: "spec-two" });
    await expect(list.getByRole("heading")).toHaveCount(0);
    await expect(list.getByRole("button", { name: /^add-sign-in/ })).toHaveCount(0);
    await expect(list.getByRole("button", { name: /^add-search/ })).toBeVisible();
  } finally {
    await fixture.close();
  }
});

test("browser: Worktrees lists every loaded project's worktrees in one table", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    for (const name of ["tree-one", "tree-two"]) {
      const repo = join(fixture.directory, name);
      await mkdir(repo, { recursive: true });
      await writeFile(join(repo, "README.md"), `# ${name}\n`);
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
      commitFixture(repo);
    }
    // The first project has a second worktree of its own.
    execFileSync(
      "git",
      ["worktree", "add", "-q", "-b", "side", join(fixture.directory, "tree-one-side")],
      { cwd: join(fixture.directory, "tree-one") },
    );
    const { page } = await fixture.open();
    page.setDefaultTimeout(10_000);
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "tree-one");
    await openProject(page, fixture.directory, "tree-two");
    await page.getByRole("link", { name: "Code60", exact: true }).click();
    await page.getByRole("button", { name: "Open Apps", exact: true }).click();
    await page.getByRole("button", { name: "Open Data Viewer", exact: true }).click();
    await page.getByRole("button", { name: "Open Worktrees", exact: true }).click();

    const panel = page.getByRole("main", { name: "Worktrees", exact: true });
    const table = panel.getByRole("table");
    const row = (path: string) =>
      table.getByRole("row").filter({ hasText: join(fixture.directory, path) });
    // Both projects' worktrees, each named by its project, whatever chat the window shows.
    await expect(row("tree-one-side")).toContainText("tree-one");
    await expect(row("tree-two")).toContainText("tree-two");
    await expect(table.getByRole("row")).toHaveCount(4);
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.screenshot({ path: test.info().outputPath("worktrees-projects.png") });
    await page
      .getByRole("tabpanel", { name: "Worktrees", exact: true })
      .getByLabel("Project", { exact: true })
      .selectOption({ label: "tree-one" });
    await expect(row("tree-two")).toHaveCount(0);
    await expect(row("tree-one-side")).toBeVisible();
    await expect(table.getByRole("row")).toHaveCount(3);
  } finally {
    await fixture.close();
  }
});

test("browser: Events and Messages filter every known project's history", async ({ browser }) => {
  const fixture = await browserApp(browser);
  try {
    for (const name of ["history-one", "history-two"]) {
      const repo = join(fixture.directory, name);
      await mkdir(repo, { recursive: true });
      await writeFile(join(repo, "README.md"), `# ${name}\n`);
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
      commitFixture(repo);
    }
    const { page } = await fixture.open();
    page.setDefaultTimeout(10_000);
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "history-one");
    await openProject(page, fixture.directory, "history-two");
    for (const name of ["Events", "Messages"]) {
      await page.getByRole("link", { name: "Code60", exact: true }).click();
      await page.getByRole("button", { name: "Open Apps", exact: true }).click();
      await page.getByRole("button", { name: "Open Data Viewer", exact: true }).click();
      await page.getByRole("button", { name: `Open ${name}`, exact: true }).click();
      const filter = page
        .getByRole("tabpanel", { name, exact: true })
        .getByLabel("Project", { exact: true });
      await expect(filter.getByRole("option")).toHaveText([
        "All projects",
        "history-one",
        "history-two",
      ]);
      if (name === "Events") {
        // Every project's history by default; either project can be chosen.
        await expect(filter).toHaveValue("");
        await filter.selectOption({ label: "history-two" });
      }
      // Events and Messages share one filter.
      await expect(filter.locator("option:checked")).toHaveText("history-two");
    }
  } finally {
    await fixture.close();
  }
});

test("browser: Polling lists every loaded project's own sources", async ({ browser }) => {
  const fixture = await browserApp(browser);
  try {
    for (const name of ["poll-one", "poll-two"]) {
      const repo = join(fixture.directory, name);
      await mkdir(repo, { recursive: true });
      await writeFile(join(repo, "README.md"), `# ${name}\n`);
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
      commitFixture(repo);
    }
    const { page } = await fixture.open();
    page.setDefaultTimeout(10_000);
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "poll-one");
    await openProject(page, fixture.directory, "poll-two");
    await page.getByRole("link", { name: "Code60", exact: true }).click();
    await page.getByRole("button", { name: "Open Apps", exact: true }).click();
    await page.getByRole("button", { name: "Open Data Viewer", exact: true }).click();
    await page.getByRole("button", { name: "Open Polling", exact: true }).click();

    const table = page
      .getByRole("main", { name: "Polling monitor", exact: true })
      .getByRole("table");
    const history = (project: string) =>
      table.getByRole("row").filter({ hasText: "Run history" }).filter({ hasText: project });
    // Each loaded project's run history, named by its project, beside the shared sources.
    await expect(history("poll-one")).toHaveCount(1);
    await expect(history("poll-two")).toHaveCount(1);
    await expect(table.getByRole("row").filter({ hasText: "Agent config" })).toHaveCount(1);
    await page
      .getByRole("tabpanel", { name: "Polling", exact: true })
      .getByLabel("Project", { exact: true })
      .selectOption({ label: "poll-two" });
    await expect(history("poll-one")).toHaveCount(0);
    await expect(history("poll-two")).toHaveCount(1);
    await expect(table.getByRole("row").filter({ hasText: "Agent config" })).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});

test("browser: Memory Tester extracts from any loaded project", async ({ browser }) => {
  const fixture = await browserApp(browser);
  try {
    for (const name of ["memory-one", "memory-two"]) {
      const repo = join(fixture.directory, name);
      await mkdir(repo, { recursive: true });
      await writeFile(join(repo, "README.md"), `# ${name}\n`);
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
      commitFixture(repo);
    }
    const { page } = await fixture.open();
    page.setDefaultTimeout(10_000);
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "memory-one");
    await openProject(page, fixture.directory, "memory-two");
    await expandNavigation(page, "Contributor Tools");
    await page.locator("#tab-episodic-memory").click();
    const picker = page.locator("#panel-episodic-memory").getByLabel("Project", { exact: true });
    await expect(picker.getByRole("option")).toHaveText(["memory-one", "memory-two"]);
    await picker.selectOption({ label: "memory-one" });
    await expect(picker.locator("option:checked")).toHaveText("memory-one");
    // A project with no sessions has nothing to extract.
    await expect(
      page.locator("#panel-episodic-memory").getByRole("button", { name: "Extract from 0 events" }),
    ).toBeDisabled();
  } finally {
    await fixture.close();
  }
});
