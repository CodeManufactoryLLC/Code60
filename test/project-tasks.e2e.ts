import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
  createDatabase,
  onboard,
  openNavigation,
  openProject,
  openSettingsPage,
  openSystemPage,
} from "./fixtures/browser-actions.js";
import { browserApp } from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";

async function taskMenu(page: Page, task: string, item: string) {
  await page.getByRole("button", { name: `Actions for ${task}`, exact: true }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}
const projectsTab = async (page: Page) => {
  await openNavigation(page);
  await page.locator("#navigation-sidebar").getByRole("tab", { name: "Projects" }).click();
  return page.getByRole("main", { name: "Projects", exact: true });
};
const specsPage = (page: Page) => page.getByRole("main", { name: "Specs", exact: true });

test("browser: Projects lists tasks that each have a spec, made, renamed and deleted together", async ({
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
    let projects = await projectsTab(page);

    // The list is the only view: no board, columns or view switch.
    await expect(projects.getByText("No specs yet.", { exact: true })).toBeVisible();
    // The project's tabs open on Specs. Pull requests reads GitHub, which is not connected here,
    // and says so in one line.
    const views = projects.getByRole("tablist", { name: "Project views", exact: true });
    await expect(views.getByRole("tab")).toHaveText([
      "Specs",
      "Pull requests",
      "Issues",
      "Chats",
      "Settings",
    ]);
    await expect(views.getByRole("tab", { name: "Specs", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await views.getByRole("tab", { name: "Pull requests", exact: true }).click();
    await expect(projects.getByText("GitHub is not connected", { exact: true })).toBeVisible();
    await expect(projects.getByText("No specs yet.", { exact: true })).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("project-pull-requests.png") });
    await views.getByRole("tab", { name: "Specs", exact: true }).click();
    await expect(projects.getByText("No specs yet.", { exact: true })).toBeVisible();
    await expect(projects.locator(".project-task-board")).toHaveCount(0);
    await expect(page.getByRole("radiogroup", { name: "Task view" })).toHaveCount(0);

    // Create a task with tags added by Enter and by comma; the editor has no status field.
    await page.getByRole("button", { name: "New spec", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "New spec", exact: true });
    await editor.getByLabel("Name", { exact: true }).fill("Write docs");
    await editor.getByLabel("Description", { exact: true }).fill("Explain the Factory queue.");
    await expect(editor.getByLabel("Column", { exact: true })).toHaveCount(0);
    await expect(editor.getByLabel("Status", { exact: true })).toHaveCount(0);
    const tags = editor.getByLabel("Tags", { exact: true });
    await tags.fill("UI");
    await tags.press("Enter");
    await tags.pressSequentially("needs review,");
    const chips = editor.getByRole("list", { name: "Tags on this spec" }).getByRole("listitem");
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
    await editor.getByRole("button", { name: "Create spec", exact: true }).click();
    await expect(editor).toHaveCount(0);

    // A new task makes its spec, which opens on the Specs page.
    await expect(
      specsPage(page).getByRole("region", { name: "Write docs", exact: true }),
    ).toBeVisible();
    // The stage the spec is in sits beside its title: its intent is written, so it is on
    // Requirements, the tab it opens on, and play at the upper right writes that step. No step
    // is approved on its own, and the full spec can be written in one turn.
    await expect(
      page.getByRole("tabpanel", { name: "Specs" }).getByText("2 Requirements", { exact: true }),
    ).toBeVisible();
    const stageTab = (id: string) => specsPage(page).locator(`#spec-tab-${id}`);
    await expect(specsPage(page).getByRole("tab")).toHaveCount(12);
    await expect(stageTab("requirements")).toHaveAttribute("aria-selected", "true");
    await expect(
      specsPage(page).getByRole("heading", { name: "Requirements", exact: true }),
    ).toBeVisible();
    await expect(specsPage(page)).toContainText("This spec is here.");
    await expect(
      page.getByRole("button", { name: "Write requirements", exact: true }),
    ).toBeVisible();
    await expect(specsPage(page).getByRole("button", { name: /^Approve/ })).toHaveCount(0);
    await expect(
      specsPage(page).getByRole("button", { name: "Generate full spec", exact: true }),
    ).toBeVisible();
    // Every stage's tab opens. A finished one shows what was written.
    await stageTab("intent").click();
    await expect(
      specsPage(page).getByRole("heading", { name: "Intent", exact: true }),
    ).toBeVisible();
    await expect(specsPage(page)).toContainText("Explain the Factory queue.");
    // One not reached yet says so, where the spec is instead, and what happens there.
    await stageTab("factory-building").click();
    await expect(
      specsPage(page).getByRole("heading", { name: "Building", exact: true }),
    ).toBeVisible();
    await expect(specsPage(page)).toContainText("Not reached yet: this spec is at 2 Requirements.");
    // The arrow keys move between the tabs.
    await stageTab("factory-building").press("ArrowUp");
    await expect(stageTab("factory-queued")).toHaveAttribute("aria-selected", "true");
    await expect(stageTab("factory-queued")).toBeFocused();

    // The one assistant, Relay, is in the Ask drawer, not a column of the page, and there is no
    // assistant to switch to. The spec goes with each message as a tag the person can remove.
    // Opening it with the keyboard sends nothing.
    await expect(specsPage(page).locator(".specs-chat")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+KeyK");
    const ask = page.getByRole("complementary", { name: "Ask", exact: true });
    await expect(ask.getByRole("tablist", { name: "Ask view", exact: true })).toHaveCount(0);
    await expect(ask.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    const shown = ask.getByRole("list", { name: "Page", exact: true });
    await expect(shown).toContainText("Spec: Write docs");
    await shown.getByRole("button", { name: "Remove Spec: Write docs", exact: true }).click();
    await shown.getByRole("button", { name: "Add Spec: Write docs", exact: true }).click();
    await expect(
      shown.getByRole("button", { name: "Remove Spec: Write docs", exact: true }),
    ).toBeVisible();
    await ask.getByRole("button", { name: "Close", exact: true }).click();
    await expect(ask).toBeHidden();

    // The breadcrumb's project opens that project on Projects. There the spec is in Draft until
    // every step of its spec is approved.
    await page
      .getByRole("navigation", { name: "Spec location", exact: true })
      .getByRole("link", { name: "tasks-project", exact: true })
      .click();
    projects = page.getByRole("main", { name: "Projects", exact: true });
    await expect(projects).toBeVisible();
    const row = projects.getByRole("row").filter({ hasText: "Write docs" });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("Draft");
    await expect(row).toContainText("UI, needs review");
    // Mark done waits for an approved spec, and Open spec is always there.
    await page.getByRole("button", { name: "Actions for Write docs", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Open spec", exact: true })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Mark done", exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("menuitem", { name: "Add to Factory queue", exact: true }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.screenshot({ path: test.info().outputPath("project-tasks-list.png") });

    // Tasks and tags are saved in the database, so a reload keeps them.
    await page.reload();
    projects = await projectsTab(page);
    await expect(projects.getByRole("row").filter({ hasText: "needs review" })).toHaveCount(1);

    // Renaming the task renames its spec.
    await taskMenu(page, "Write docs", "Edit");
    const edit = page.getByRole("dialog", { name: "Edit spec", exact: true });
    await expect(edit.getByLabel("Description", { exact: true })).toHaveCount(0);
    await edit.getByLabel("Name", { exact: true }).fill("Write the docs");
    await edit.getByRole("button", { name: "Save", exact: true }).click();
    await expect(edit).toHaveCount(0);
    await expect(projects.getByRole("row").filter({ hasText: "Write the docs" })).toContainText(
      "Draft",
    );
    await taskMenu(page, "Write the docs", "Open spec");
    await expect(
      specsPage(page).getByRole("region", { name: "Write the docs", exact: true }),
    ).toBeVisible();

    // Deleting the task, once confirmed, deletes its spec too.
    projects = await projectsTab(page);
    await taskMenu(page, "Write the docs", "Delete");
    await page.getByRole("button", { name: "Delete task", exact: true }).click();
    await expect(projects.getByRole("row").filter({ hasText: "Write the docs" })).toHaveCount(0);
    await openSystemPage(page, "Specs");
    await expect(specsPage(page).getByRole("region", { name: "Write the docs" })).toHaveCount(0);
    // System → Specs with no spec chosen lists every spec; none is left.
    await expect(specsPage(page).getByText("No specs.", { exact: true })).toBeVisible();
  } finally {
    await fixture.close();
  }
});

test("browser: each project's Factory is on its Settings tab, and the Line changes every project's specs", async ({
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
    // The Factory is part of Code60 and always on, so Plugins has no switch for it; each project's
    // Factory stays off until a person turns it on (SEC-2.3.1).
    await openSettingsPage(page, "Plugins");
    await expect(page.getByRole("switch", { name: "OpenSpec", exact: true })).toBeVisible();
    await expect(page.getByRole("switch", { name: "Factory", exact: true })).toHaveCount(0);
    await expect
      .poll(async () => (await page.evaluate(() => window.code60.snapshot())).plugins?.factory)
      .toBe(true);
    const openFactoryPage = async () => {
      const nav = await openNavigation(page);
      await nav.getByRole("tab", { name: "Factory", exact: true }).click();
      return page.getByRole("main", { name: "Factory", exact: true });
    };
    let main = await openFactoryPage();
    // The page is the line of every project's specs, with no tabs.
    await expect(main.getByRole("tab")).toHaveCount(0);
    // The line lists every stage, with or without specs, and has no stage filter.
    const stages = main.getByRole("heading", { level: 2 });
    // Each stage's name is followed by how many specs it holds: none yet.
    await expect(stages).toHaveText([
      "1 Intent (0)",
      "2 Requirements (0)",
      "3 Design (0)",
      "4 Plan (0)",
      "5 Ready (0)",
      "6 Queued (0)",
      "7 Building (0)",
      "8 In review (0)",
      "9 Deploying (0)",
      "10 Done (0)",
    ]);
    await expect(main.locator(".factory-line-spec")).toHaveCount(0);
    await expect(main.getByLabel("Stage")).toHaveCount(0);
    // The page has no title or header button: New spec is Intent's + button alone.
    const panel = page.locator("#panel-factory");
    await expect(panel.getByRole("heading", { level: 1 })).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "New spec", exact: true })).toHaveCount(0);
    await expect(
      panel
        .getByRole("region", { name: "1 Intent", exact: true })
        .getByRole("button", { name: "Add spec", exact: true }),
    ).toBeVisible();

    // Projects shows one project at a time, with no All projects choice.
    await projectsTab(page);
    const projectsPanel = page.getByRole("tabpanel", { name: "Projects", exact: true });
    const chooser = projectsPanel.getByLabel("Project", { exact: true });
    await expect(chooser.getByRole("option")).toHaveCount(2);
    await expect(chooser.getByRole("option", { name: "All projects" })).toHaveCount(0);
    await chooser.selectOption({ label: "factory-one" });

    // The project's Settings tab holds its Factory. Without one it offers New Factory, which
    // walks Project, Build, Review and Merge, then turns the Factory on and shows it.
    await projectsPanel.getByRole("tab", { name: "Settings", exact: true }).click();
    const detail = projectsPanel.getByRole("region", { name: "Factory", exact: true });
    await detail.getByRole("button", { name: "New Factory", exact: true }).click();
    const wizard = page.getByRole("dialog", { name: "New Factory" });
    await expect(wizard.getByLabel("Project", { exact: true })).toHaveValue("factory-one");
    for (let step = 0; step < 3; step++)
      await wizard.getByRole("button", { name: "Next", exact: true }).click();
    await wizard.getByRole("button", { name: "Create Factory", exact: true }).click();
    await expect(wizard).toBeHidden();

    // The Factory shows when it next pulls, its switch and settings, then its stages: a
    // flowchart with a card for each stage, from Draft to Done. An empty stage shows only its
    // name and count. It has never built, so once the Factory has checked its queues it pulls
    // at the next check, at most 30 seconds away.
    await expect(detail.getByRole("heading", { name: "Factory", exact: true })).toBeVisible();
    const timer = detail.getByRole("timer");
    if (await timer.count()) await expect(timer).toHaveText(/^Next pull in 0:([0-2]\d|30)\.$/);
    await expect(detail.getByRole("switch", { name: "Factory", exact: true })).toBeChecked();
    await expect(detail.getByRole("button", { name: "Save", exact: true })).toBeVisible();
    await expect(detail.getByRole("tab")).toHaveCount(0);
    for (const stage of [
      "Draft",
      "Queued",
      "Building",
      "In review",
      "Deploying",
      "Needs attention",
      "Done",
    ])
      await expect(detail.getByRole("region", { name: stage, exact: true })).toHaveText(stage);
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.screenshot({
      path: test.info().outputPath("project-settings-factory.png"),
      fullPage: true,
    });

    // The tab stays as the project changes: the other project has no Factory yet.
    await chooser.selectOption({ label: "factory-two" });
    await expect(projectsPanel.getByRole("tab", { name: "Settings", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(detail.getByRole("button", { name: "New Factory", exact: true })).toBeVisible();
    await chooser.selectOption({ label: "factory-one" });
    await expect(detail.getByRole("switch", { name: "Factory", exact: true })).toBeChecked();

    // Leaving the page and coming back keeps the tab, which reads the Factory again.
    await openFactoryPage();
    await projectsTab(page);
    await expect(detail.getByRole("switch", { name: "Factory", exact: true })).toBeChecked();
    await expect(page.getByRole("dialog", { name: "New Factory" })).toHaveCount(0);

    // New spec on the line asks for the project and opens the new spec in the spec editor.
    main = await openFactoryPage();
    await main
      .getByRole("region", { name: "1 Intent", exact: true })
      .getByRole("button", { name: "Add spec", exact: true })
      .click();
    const editor = page.getByRole("dialog", { name: "New spec", exact: true });
    await expect(editor).toBeVisible();
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(editor).toHaveCount(0);
    await main
      .getByRole("region", { name: "1 Intent", exact: true })
      .getByRole("button", { name: "Add spec", exact: true })
      .click();
    await editor.getByLabel("Project", { exact: true }).selectOption({ label: "factory-one" });
    await editor.getByLabel("Name", { exact: true }).fill("Export orders");
    await editor.getByRole("button", { name: "Create spec", exact: true }).click();
    await expect(
      specsPage(page).getByRole("region", { name: "Export orders", exact: true }),
    ).toBeVisible();

    // The line lists it by its title on Requirements, its next step to write, with its project
    // on hover; play at the card's upper right writes that step, and its Actions are the
    // Projects list's.
    main = await openFactoryPage();
    const draft = main.getByRole("region", { name: "2 Requirements", exact: true });
    const exportOrders = draft.getByRole("button", { name: "Export orders", exact: true });
    await expect(exportOrders).toBeVisible();
    await expect(
      draft.getByRole("button", { name: "Write requirements: Export orders", exact: true }),
    ).toBeEnabled();
    await expect(exportOrders).toHaveAttribute("title", "Export orders\nProject: factory-one");
    await page.screenshot({ path: test.info().outputPath("factory-line.png"), fullPage: true });
    await taskMenu(page, "Export orders", "Edit");
    const edit = page.getByRole("dialog", { name: "Edit spec", exact: true });
    await edit.getByLabel("Name", { exact: true }).fill("Export all orders");
    await edit.getByRole("button", { name: "Save", exact: true }).click();
    await expect(edit).toHaveCount(0);
    await expect(draft.getByRole("listitem").filter({ hasText: "Export all orders" })).toHaveCount(
      1,
    );

    // The project's Factory shows it in Draft too; opening its row shows what it waits for.
    await projectsTab(page);
    await chooser.selectOption({ label: "factory-one" });
    const inProgress = detail.getByRole("region", { name: "Draft", exact: true });
    const note = inProgress.getByText("Being written", { exact: true });
    await expect(note).toBeHidden();
    await inProgress.getByText("Export all orders", { exact: true }).click();
    await expect(note).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath("factory-detail-spec-row.png"),
      fullPage: true,
    });
    await inProgress.getByRole("button", { name: "Open spec", exact: true }).click();
    await expect(
      specsPage(page).getByRole("region", { name: "Export all orders", exact: true }),
    ).toBeVisible();

    // Delete on the line, once confirmed, deletes the spec.
    main = await openFactoryPage();
    await taskMenu(page, "Export all orders", "Delete");
    await page.getByRole("button", { name: "Delete task", exact: true }).click();
    await expect(main.getByRole("button", { name: "Export all orders", exact: true })).toHaveCount(
      0,
    );
    await expect(main.locator(".factory-line-spec")).toHaveCount(0);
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
    await openSystemPage(page, "OpenSpec");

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
    await openSystemPage(page, "Data Viewer");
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
      await openSystemPage(page, "Data Viewer");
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
    await openSystemPage(page, "Data Viewer");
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
    await openSettingsPage(page, "Memory Tester");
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
