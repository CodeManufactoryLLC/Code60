import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
  createDatabase,
  onboard,
  openNavigation,
  openProject,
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
const specDialog = (page: Page) => page.locator("dialog.factory-spec-modal");
async function closeSpec(page: Page) {
  await specDialog(page).getByRole("button", { name: "Close", exact: true }).click();
  await expect(specDialog(page)).toHaveCount(0);
}

// Connecting a new database selects Factory. Wait for that navigation before opening Chats.
async function createSpecDatabase(page: Page, directory: string) {
  await createDatabase(page, directory);
  await expect(
    page
      .getByRole("main", { name: "Factory", exact: true })
      .getByRole("button", { name: "Open Project", exact: true }),
  ).toBeVisible();
}

test("browser: removing the last note after a lost reply reopens the committed spec", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const repo = join(fixture.directory, "retry-project");
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    commitFixture(repo);
    const { page } = await fixture.open();
    await onboard(page);
    await createSpecDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "retry-project");
    const projects = await projectsTab(page);
    await projects.getByRole("button", { name: "New spec", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "New spec" });
    const action = (name: string) => editor.getByRole("button", { name, exact: true });
    await editor.getByLabel("Name", { exact: true }).fill("Lost reply");
    await action("Add note").click();
    await editor.getByLabel("Title", { exact: true }).fill("Original note");
    await editor.getByLabel("Text", { exact: true }).fill("Saved before the reply was lost.");
    await action("Add").click();

    // Let the real host commit, then drop only its first save response.
    const attempts: { creationId?: string; context?: unknown[] }[] = [];
    await page.route("**/api/operation", async (route) => {
      const { operation, value } = route.request().postDataJSON();
      if (operation === "plugin-call" && value.plugin === "tasks" && value.method === "save") {
        attempts.push(value.input);
        if (attempts.length === 1) {
          const response = await route.fetch();
          expect(response.ok()).toBe(true);
          await route.abort("failed");
          return;
        }
      }
      await route.continue();
    });
    await action("Create").click();
    await expect(
      editor.getByRole("alert").filter({ hasText: "Could not save the spec" }),
    ).toBeVisible();
    await action("Remove Original note").click();
    await expect(editor.getByRole("list", { name: "Pending context" })).toHaveCount(0);
    await action("Create").click();
    await expect(editor).toHaveCount(0);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]?.creationId).toBeTruthy();
    expect(attempts[1]?.creationId).toBe(attempts[0]?.creationId);
    expect(attempts[1]).not.toHaveProperty("context");
    const specs = specDialog(page);
    await specs.locator('[data-spec-tab="context"]').click();
    await expect(
      specs.getByRole("region", { name: "Context", exact: true }).getByRole("listitem"),
    ).toHaveText([/Original note/]);
    await closeSpec(page);
    await expect(projects.getByRole("row").filter({ hasText: "Lost reply" })).toHaveCount(1);
  } finally {
    await fixture.close();
  }
});

test("browser: New spec keeps an unreadable file draft and retries once with all context", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const repo = join(fixture.directory, "context-project");
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    commitFixture(repo);
    await writeFile(join(repo, "guide.md"), "Project background");
    const { page } = await fixture.open();
    await onboard(page);
    await createSpecDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "context-project");
    const projects = await projectsTab(page);
    await projects.getByRole("button", { name: "New spec", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "New spec" });
    const action = (name: string) => editor.getByRole("button", { name, exact: true });
    const field = (name: string) => editor.getByLabel(name, { exact: true });
    await field("Name").fill("Review guide");
    await field("Description").fill("Check the examples.");
    await field("Tags").fill("docs");
    await field("Tags").press("Enter");
    await action("Add note").click();
    await field("Title").fill("Scope");
    await field("Text").fill("Review all examples");
    await action("Add").click();
    await action("Add file").click();
    await field("Path in the project folder").fill("definitely-absent-7942.md");
    await action("Add").click();
    await action("Add link").click();
    const body = editor.locator(".cds--modal-content");
    await expect(body).toHaveCSS("mask-image", "none");
    await body.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await expect(action("Discard changes")).toBeInViewport({ ratio: 1 });
    await field("Address").fill("https://example.org/guide");
    await action("Add").click();
    await action("Create").click();
    await expect(editor.getByRole("alert").filter({ hasText: "Context item 2" })).toContainText(
      "There is no file",
    );
    await expect(projects.getByText("No specs yet.", { exact: true })).toBeVisible();
    await expect(field("Name")).toHaveValue("Review guide");
    await expect(field("Description")).toHaveValue("Check the examples.");
    await expect(editor.getByRole("list", { name: "Tags on this spec" })).toContainText("docs");
    await expect(
      editor.getByRole("list", { name: "Pending context" }).getByRole("listitem"),
    ).toHaveCount(3);
    await action("Edit definitely-absent-7942.md").click();
    await field("Path in the project folder").fill("guide.md");
    await action("Apply changes").click();
    await field("Name").press("Control+Enter");
    await expect(editor).toHaveCount(0);
    const specs = specDialog(page);
    await specs.locator('[data-spec-tab="context"]').click();
    const rows = specs.getByRole("region", { name: "Context", exact: true }).getByRole("listitem");
    await expect(rows).toHaveCount(3);
    await expect(rows).toContainText(["Scope", "guide.md", "https://example.org/guide"]);
    await closeSpec(page);
    await expect(projects.getByRole("row").filter({ hasText: "Review guide" })).toHaveCount(1);
    await writeFile(join(repo, "guide.md"), "Revised guide");
    await taskMenu(page, "Review guide", "Open spec");
    await specs.locator('[data-spec-tab="context"]').click();
    await expect(rows).toHaveCount(3);
    await taskMenu(page, "Scope", "Edit");
    const edit = page.getByRole("dialog", { name: "Edit note" });
    await expect(edit.getByLabel("Text", { exact: true })).toHaveValue("Review all examples");
    await edit.getByLabel("Text", { exact: true }).fill("Check examples");
    await edit.getByRole("button", { name: "Save", exact: true }).click();
    await expect(rows.nth(0)).toContainText("14 characters");
    await expect(rows.nth(1)).toContainText("18 characters");
    await taskMenu(page, "guide.md", "Refresh");
    await expect(rows.nth(1)).toContainText("13 characters");
    await taskMenu(page, "https://example.org/guide", "Remove");
    await page
      .getByRole("dialog", { name: "Remove https://example.org/guide?" })
      .getByRole("button", { name: "Remove", exact: true })
      .click();
    await expect(rows).toHaveCount(2);
    await expect(rows).toContainText(["Scope", "guide.md"]);
  } finally {
    await fixture.close();
  }
});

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
    await createSpecDatabase(page, fixture.directory);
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
    const desktop = page.viewportSize();
    const checkWidths = async () => {
      const boxes = await views.getByRole("tab").evaluateAll((tabs) =>
        tabs.map((tab) => {
          const { left, right, width } = tab.getBoundingClientRect();
          return { left, right, width };
        }),
      );
      const widths = boxes.map((box) => box.width);
      for (const [index, box] of boxes.entries()) {
        const next = boxes[index + 1];
        if (next) expect(Math.abs(next.left - box.right)).toBeLessThanOrEqual(1);
      }
      expect(Math.min(...widths)).toBeGreaterThan(0);
      expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(1);
    };
    await checkWidths();
    await page.setViewportSize({ width: 480, height: 800 });
    await checkWidths();
    await views.getByRole("tab", { name: "Specs", exact: true }).press("End");
    await expect(views.getByRole("tab", { name: "Settings", exact: true })).toBeInViewport();
    await page.keyboard.press("Home");
    if (desktop) await page.setViewportSize(desktop);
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
    const action = (name: string) => editor.getByRole("button", { name, exact: true });
    await action("Add note").press("Enter");
    await editor.getByLabel("Title", { exact: true }).fill("Scope");
    await editor.getByLabel("Text", { exact: true }).fill("Draft notes");
    await editor.getByLabel("Text", { exact: true }).press("Control+Enter");
    await expect(action("Create")).toBeDisabled();
    await action("Add").press("Enter");
    await action("Edit Scope").click();
    await expect(editor.getByLabel("Text", { exact: true })).toHaveValue("Draft notes");
    await editor.getByLabel("Title", { exact: true }).fill("Goals");
    await action("Apply changes").click();
    await action("Add link").click();
    await editor.getByLabel("Address", { exact: true }).fill("invalid");
    await expect(action("Add")).toBeDisabled();
    await expect(
      editor.getByRole("alert").filter({ hasText: "Could not use this link" }),
    ).toContainText("http");
    await editor.getByLabel("Address", { exact: true }).fill("https://example.org");
    await action("Add").click();
    await action("Remove Goals").press("Space");
    await expect(
      editor.getByRole("list", { name: "Pending context" }).getByRole("listitem"),
    ).toHaveCount(1);
    await action("Cancel").click();
    await page.getByRole("button", { name: "New spec", exact: true }).click();
    await expect(editor.getByRole("list", { name: "Pending context" })).toHaveCount(0);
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
    await editor.getByRole("button", { name: "Create", exact: true }).click();
    await expect(editor).toHaveCount(0);

    // The new draft opens over Projects without navigating to the directory.
    await expect(page.getByRole("dialog", { name: "Write docs", exact: true })).toBeVisible();
    await expect(page.locator("#panel-projects")).toBeVisible();
    await expect(page.locator("#panel-specs")).toBeHidden();
    await expect(
      specDialog(page)
        .getByRole("main", { name: "Specs" })
        .getByRole("region", { name: "Write docs", exact: true }),
    ).toBeVisible();
    // The draft opens on the intent, with the next request to write requirements.
    await expect(specDialog(page).locator(".spec-title")).toHaveCSS("font-size", "32px");
    await expect(specDialog(page).locator(".specs-main > .table-controls")).toHaveCSS(
      "margin-bottom",
      "8px",
    );
    const stageTab = (id: string) => specDialog(page).locator(`[data-stage="${id}"]`);
    const documentTab = specDialog(page).getByRole("tab", { name: "Spec", exact: true });
    await expect(specDialog(page).getByRole("tab")).toHaveCount(5);
    await expect(documentTab).toHaveAttribute("aria-selected", "true");
    await expect(
      specDialog(page).getByRole("heading", { name: "Intent", exact: true }),
    ).toBeVisible();

    await expect(
      page.getByRole("button", { name: "Next: Write requirements", exact: true }),
    ).toBeVisible();
    await expect(specDialog(page).getByRole("button", { name: /^Next: Approve/ })).toHaveCount(0);
    await expect(
      specDialog(page).getByRole("button", { name: "Generate full spec", exact: true }),
    ).toBeVisible();
    await documentTab.click();
    await expect(
      specDialog(page).getByRole("heading", { name: "Intent", exact: true }),
    ).toBeVisible();
    await expect(specDialog(page)).toContainText("Explain the Factory queue.");
    // Delivery separates the seven stages from the document and file views.
    await documentTab.press("ArrowRight");
    await expect(specDialog(page).getByRole("tab", { name: "Files", exact: true })).toBeFocused();
    await specDialog(page).getByRole("tab", { name: "Delivery", exact: true }).click();
    await expect(stageTab("intent")).toHaveAttribute("data-standing", "current");
    await expect(
      specDialog(page).getByRole("tablist", { name: "Delivery stages" }).getByRole("tab"),
    ).toHaveCount(7);
    await stageTab("factory-building").click();
    await expect(
      specDialog(page).getByRole("heading", { name: "Active", exact: true }),
    ).toBeVisible();
    // The arrow keys move between the tabs.
    await stageTab("factory-building").press("ArrowUp");
    await expect(stageTab("factory-queued")).toHaveAttribute("aria-selected", "true");
    await expect(stageTab("factory-queued")).toBeFocused();

    const owner = specDialog(page).getByRole("complementary", { name: "Work Owner" });
    await expect(owner.getByRole("button", { name: "Start Work Owner" })).toHaveCount(0);
    const details = specDialog(page).locator(".specs-main");
    const bounds = await details.boundingBox();
    expect((await owner.boundingBox())?.x).toBeGreaterThanOrEqual(
      (bounds?.x ?? 0) + (bounds?.width ?? 0),
    );
    const message = owner.getByRole("textbox", { name: "Message", exact: true });
    await expect(message).toBeEnabled();
    await message.fill("Work Owner draft");

    await page.keyboard.press("ControlOrMeta+KeyK");
    const ask = page.getByRole("complementary", { name: "Ask", exact: true });
    await expect(ask).toBeHidden();
    await expect(message).toHaveValue("Work Owner draft");
    await message.fill(JSON.stringify([{ message: "Owner reply" }]));
    await message.press("Enter");
    await expect(owner.getByRole("article", { name: "Assistant" })).toContainText("Owner reply");
    await expect(message).toHaveValue("");
    await closeSpec(page);
    await expect(projects).toBeVisible();
    await page.keyboard.press("ControlOrMeta+KeyK");
    await expect(ask.locator(".ask-drawer-heading")).toHaveText("Relay");
    await expect(ask.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await expect(ask).not.toContainText("Start Work Owner");
    await expect(ask.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("");
    await expect(ask).not.toContainText("Owner reply");
    await ask.getByRole("button", { name: "Close", exact: true }).click();
    await expect(ask).toBeHidden();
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
      specDialog(page)
        .getByRole("main", { name: "Specs" })
        .getByRole("region", { name: "Write the docs", exact: true }),
    ).toBeVisible();

    // Deleting the task, once confirmed, deletes its spec too.
    await closeSpec(page);
    await openSystemPage(page, "Specs");
    const directory = page.locator("#panel-specs");
    await directory.getByRole("button", { name: "Write the docs", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Write the docs", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(specDialog(page)).toHaveCount(0);
    await expect(
      directory.getByRole("button", { name: "Write the docs", exact: true }),
    ).toBeFocused();
    projects = await projectsTab(page);
    await taskMenu(page, "Write the docs", "Delete");
    await page.getByRole("button", { name: "Delete task", exact: true }).click();
    await expect(projects.getByRole("row").filter({ hasText: "Write the docs" })).toHaveCount(0);
    await openSystemPage(page, "Specs");
    await expect(directory.getByRole("button", { name: "Write the docs" })).toHaveCount(0);
    // System → Specs with no spec chosen lists every spec; none is left.
    await expect(directory.getByText("No specs.", { exact: true })).toBeVisible();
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
    await createSpecDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "factory-one");
    await openProject(page, fixture.directory, "factory-two");
    // Each project's Factory stays off until a person turns it on (SEC-2.4.1).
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
      "1 Draft (0)",
      "2 Ready (0)",
      "3 Queued (0)",
      "4 Active (0)",
      "5 Review (0)",
      "6 Merging (0)",
      "7 Done (0)",
    ]);
    await expect(main.locator(".factory-line-spec")).toHaveCount(0);
    await expect(main.getByLabel("Stage")).toHaveCount(0);
    // The page has no title or header button: New spec is Draft's + button alone.
    const panel = page.locator("#panel-factory");
    await expect(panel.getByRole("heading", { level: 1 })).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "New spec", exact: true })).toHaveCount(0);
    await expect(
      panel
        .getByRole("region", { name: "1 Draft", exact: true })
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
    const next = wizard.getByRole("button", { name: "Next", exact: true });
    await next.click();
    await wizard.getByLabel("Build with").selectOption("claude");
    await wizard.getByLabel("Model", { exact: true }).selectOption("fixture-two");
    await wizard.getByLabel("Reasoning").selectOption("high");
    await next.click();
    await wizard.getByLabel("Verify with").selectOption("claude");
    await wizard.getByLabel("Verifier Model").selectOption("fixture-model");
    await wizard.getByLabel("Verifier Reasoning").selectOption("low");
    await next.click();
    await wizard.getByRole("button", { name: "Create", exact: true }).click();
    await expect(wizard).toBeHidden();

    // The Factory shows when it next pulls, its switch and its settings, and no stages: the
    // Factory line shows those. It has never built, so once the Factory has checked its queues
    // it pulls at the next check, at most 30 seconds away.
    await expect(detail.getByRole("heading", { name: "Factory", exact: true })).toBeVisible();
    const timer = detail.getByRole("timer");
    if (await timer.count()) await expect(timer).toHaveText(/^Next pull in 0:([0-2]\d|30)\.$/);
    await expect(detail.getByRole("switch", { name: "Factory", exact: true })).toBeChecked();
    await expect(detail.getByLabel("Model", { exact: true })).toHaveValue("fixture-two");
    await expect(detail.getByLabel("Reasoning", { exact: true })).toHaveValue("high");
    await expect(detail.getByRole("button", { name: "Save", exact: true })).toBeVisible();
    await expect(detail.getByRole("tab")).toHaveCount(0);
    await expect(detail.getByRole("region", { name: "Needs attention", exact: true })).toHaveCount(
      0,
    );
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

    await expect(detail.getByLabel("Reasoning", { exact: true })).toHaveValue("high");
    await detail.getByLabel("Model", { exact: true }).selectOption("fixture-model");
    await expect(detail.getByLabel("Reasoning", { exact: true })).toHaveValue("");
    await detail.getByRole("button", { name: "Save", exact: true }).click();
    await expect(detail.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    // Leaving the page and coming back keeps the tab, which reads the Factory again.
    await openFactoryPage();
    await projectsTab(page);
    await expect(detail.getByRole("switch", { name: "Factory", exact: true })).toBeChecked();
    await expect(page.getByRole("dialog", { name: "New Factory" })).toHaveCount(0);
    await expect(detail.getByLabel("Model", { exact: true })).toHaveValue("fixture-model");
    await expect(detail.getByLabel("Reasoning", { exact: true })).toHaveValue("");

    await expect(detail.getByLabel("Verify with")).toHaveValue("claude");
    await expect(detail.getByLabel("Verifier Model")).toHaveValue("fixture-model");
    await expect(detail.getByLabel("Verifier Reasoning")).toHaveValue("low");

    // New spec on the line asks for the project and opens the new spec in the spec editor.
    main = await openFactoryPage();
    await main
      .getByRole("region", { name: "1 Draft", exact: true })
      .getByRole("button", { name: "Add spec", exact: true })
      .click();
    const editor = page.getByRole("dialog", { name: "New spec", exact: true });
    await expect(editor).toBeVisible();
    const project = editor.getByLabel("Project", { exact: true });
    await project.selectOption({ label: "factory-one" });
    const action = (name: string) => editor.getByRole("button", { name, exact: true });
    for (const path of ["README.md", "docs.md"]) {
      await action("Add file").click();
      await editor.getByLabel("Path in the project folder").fill(path);
      await action("Add in factory-one").click();
    }
    await project.selectOption({ label: "factory-two" });
    await expect(action("Create")).toBeDisabled();
    await action("Confirm README.md in factory-two").press("Enter");
    await expect(action("Create")).toBeDisabled();
    await action("Edit docs.md").click();
    await editor.getByLabel("Path in the project folder").fill("guide.md");
    await action("Apply changes in factory-two").click();
    await expect(action("Create")).toBeEnabled();
    await expect(action("Remove guide.md")).toBeVisible();
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(editor).toHaveCount(0);
    await main
      .getByRole("region", { name: "1 Draft", exact: true })
      .getByRole("button", { name: "Add spec", exact: true })
      .click();
    await editor.getByLabel("Project", { exact: true }).selectOption({ label: "factory-one" });
    await writeFile(join(fixture.directory, "factory-one", "orders.md"), "Order format");
    await editor.getByLabel("Name", { exact: true }).fill("Export orders");
    await editor.getByLabel("Description", { exact: true }).fill("Export orders as CSV.");
    await action("Add note").click();
    await editor.getByLabel("Title", { exact: true }).fill("Columns");
    await editor.getByLabel("Text", { exact: true }).fill("Include quantity.");
    await action("Add").click();
    await action("Add file").click();
    await editor.getByLabel("Path in the project folder").fill("orders.md");
    await action("Add in factory-one").click();
    await action("Add link").click();
    await editor.getByLabel("Address", { exact: true }).fill("https://example.org/orders");
    await action("Add").click();
    await editor.getByRole("button", { name: "Create", exact: true }).click();
    await expect(
      specDialog(page)
        .getByRole("main", { name: "Specs" })
        .getByRole("region", { name: "Export orders", exact: true }),
    ).toBeVisible();

    await specDialog(page).locator('[data-spec-tab="context"]').click();
    const retained = specDialog(page)
      .getByRole("region", { name: "Context", exact: true })
      .getByRole("listitem");
    await expect(retained).toHaveCount(3);
    await expect(retained).toContainText(["Columns", "orders.md", "https://example.org/orders"]);

    // The line lists it by its title in Draft, with its project
    // on hover; play at the card's upper right writes that step, and its Actions are the
    // Projects list's.
    await closeSpec(page);
    const draft = main.getByRole("region", { name: "1 Draft", exact: true });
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

async function openReceiptDraft(fixture: Awaited<ReturnType<typeof browserApp>>) {
  const repo = join(fixture.directory, "receipts");
  await mkdir(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  commitFixture(repo);
  const { page } = await fixture.open();
  await onboard(page);
  await createSpecDatabase(page, fixture.directory);
  await openProject(page, fixture.directory, "receipts");
  const projects = await projectsTab(page);
  await projects.getByRole("button", { name: "New spec", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New spec" });
  await dialog.getByLabel("Name", { exact: true }).fill("Receipt emails");
  await dialog.getByLabel("Description", { exact: true }).fill("Send a receipt.");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  const specs = specDialog(page);
  await expect(specs.locator('[data-spec-tab="intent"]')).toBeVisible();
  const base = join(fixture.directory, ".code60_workspace", "Capabilities");
  const [project] = await readdir(base);
  if (!project) throw new Error("No project folder");
  const [capability] = await readdir(join(base, project));
  if (!capability) throw new Error("No capability folder");
  const folder = join(base, project, capability);
  expect(await readFile(join(folder, "intent.md"), "utf8")).toContain("Send a receipt.");
  const path = join(folder, "requirements.md");
  await writeFile(path, "- Include the order number.");
  await specs.locator('[data-spec-tab="files"]').click();
  return { page, specs, repo, path };
}

test("browser: Files continues past page limits and opens the current result", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { specs, path } = await openReceiptDraft(fixture);
    const folder = dirname(path);
    for (let i = 0; i < 101; i++)
      await writeFile(
        join(folder, "Shared-" + String(i).padStart(3, "0") + ".txt"),
        "Common receipt",
      );
    const search = specs.getByRole("searchbox", { name: "Search all project capabilities" });
    await search.fill("Common receipt");
    await search.press("Enter");
    const next = specs.getByRole("button", { name: "Show more results", exact: true });
    await expect(next).toBeVisible();
    const last = specs.getByRole("link", { name: "Receipt emails / Shared-100.txt", exact: true });
    await expect(last).toHaveCount(0);
    await next.click();
    await expect(last).toBeVisible();
    await expect(next).toHaveCount(0);
    await writeFile(join(folder, "Shared-100.txt"), "Edited after search");
    await last.click();
    await expect(specs.getByRole("region", { name: "Capability files" })).toContainText(
      "Edited after search",
    );
  } finally {
    await fixture.close();
  }
});

test("browser: identical capability titles and filenames have distinct links and reveal actions", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page, specs, path } = await openReceiptDraft(fixture);
    const first = dirname(path);
    await writeFile(join(first, "Tax.md"), "Original receipt");
    await closeSpec(page);
    const projects = await projectsTab(page);
    await projects.getByRole("button", { name: "New spec", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "New spec", exact: true });
    const action = (name: string) => editor.getByRole("button", { name, exact: true });
    await editor.getByLabel("Name", { exact: true }).fill("Receipt emails");
    await action("Add note").click();
    await editor.getByLabel("Title", { exact: true }).fill("Tax");
    await editor.getByLabel("Text", { exact: true }).fill("New receipt");
    await action("Add").click();
    await action("Create").click();
    await specs.locator('[data-spec-tab="files"]').click();
    const search = specs.getByRole("searchbox", { name: "Search all project capabilities" });
    await search.fill("Tax.md");
    await search.press("Enter");
    const folders = await readdir(dirname(first));
    expect(folders).toHaveLength(2);
    for (const folder of folders) {
      const label = "Receipt emails (" + folder.split(" ").at(-1) + ") / Tax.md";
      await expect(specs.getByRole("link", { name: label, exact: true })).toBeVisible();
      await expect(specs.getByRole("button", { name: label })).toBeVisible();
    }
    await specs
      .getByRole("link", {
        name: "Receipt emails (" + first.split(" ").at(-1) + ") / Tax.md",
        exact: true,
      })
      .click();
    await expect(specs.getByRole("region", { name: "Capability files" })).toContainText(
      "Original receipt",
    );
  } finally {
    await fixture.close();
  }
});

test("browser: Intent and Files share attachments in the Projects and Factory dialogs", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page, specs, path } = await openReceiptDraft(fixture);
    await specs.locator('[data-spec-tab="intent"]').click();
    const attachments = specs.getByRole("region", { name: "Context", exact: true });
    await attachments.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByRole("menuitem", { name: "Note", exact: true }).click();
    const add = page.getByRole("dialog", { name: "Add note", exact: true });
    await add.getByLabel("Title", { exact: true }).fill("Tax guide");
    await add.getByLabel("Text", { exact: true }).fill("Include tax.");
    await add.getByRole("button", { name: "Add", exact: true }).click();
    await expect(attachments).toContainText("Tax guide.md");
    const note = join(dirname(path), "Tax guide.md");
    expect(await readFile(note, "utf8")).toBe("Include tax.");
    // Stop at the OS boundary so this test never opens the user's file manager.
    const reveals: { id: string; path: string }[] = [];
    await page.route("**/api/operation", async (route) => {
      const { operation, value } = route.request().postDataJSON();
      if (operation === "plugin-call" && value.plugin === "specs" && value.method === "reveal") {
        reveals.push(value.input);
        return route.fulfill({ json: true });
      }
      await route.continue();
    });
    const expected = { id: dirname(note).split(" ").at(-1), path: "Tax guide.md" };
    await attachments.getByRole("link", { name: "Tax guide · Tax guide.md" }).click();
    await expect(specs.getByRole("region", { name: "Capability files" })).toContainText(
      "Include tax.",
    );
    await specs.getByRole("link", { name: "Files", exact: true }).click();
    await specs
      .getByRole("button", { name: /Open in .* · Receipt emails \/ Tax guide\.md/ })
      .click();
    await expect.poll(() => reveals).toMatchObject([expected]);
    await specs.getByRole("link", { name: "Tax guide.md", exact: true }).click();
    await expect(specs.getByRole("region", { name: "Capability files" })).toContainText(
      "Include tax.",
    );
    await writeFile(note, "Edited in Finder.");
    await closeSpec(page);
    const nav = await openNavigation(page);
    await nav.getByRole("tab", { name: "Factory", exact: true }).click();
    await page
      .getByRole("main", { name: "Factory", exact: true })
      .getByRole("button", { name: "Receipt emails", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Receipt emails", exact: true });
    await expect(dialog.getByRole("region", { name: "Context", exact: true })).toContainText(
      "Tax guide.md",
    );
    const actions = dialog.getByRole("button", { name: "Actions for Tax guide" });
    await dialog
      .getByRole("region", { name: "Context", exact: true })
      .getByRole("button", { name: "Add", exact: true })
      .click();
    await dialog.getByRole("menuitem", { name: "Link", exact: true }).click();
    const link = page.getByRole("dialog", { name: "Add link", exact: true });
    await link.getByLabel("Address").fill("https://example.org/tax");
    await link.getByRole("button", { name: "Add", exact: true }).click();
    await expect(dialog.getByRole("region", { name: "Context", exact: true })).toContainText(
      "example.org.txt",
    );
    await actions.click();
    await dialog
      .getByRole("menuitem", { name: /Open in (Finder|File Explorer|file manager)/ })
      .click();
    await expect.poll(() => reveals).toMatchObject([expected, expected]);
    await writeFile(note, "Edited in Finder again.");
    await dialog.getByRole("link", { name: "Tax guide · Tax guide.md" }).click();
    await expect(dialog.getByRole("region", { name: "Capability files" })).toContainText(
      "Edited in Finder again.",
    );
    await dialog.getByRole("link", { name: "Files", exact: true }).click();
    const search = dialog.getByRole("searchbox", { name: "Search all project capabilities" });
    await search.fill("edited in finder");
    await search.press("Enter");
    await dialog.getByRole("link", { name: "Receipt emails / Tax guide.md" }).click();
    await expect(dialog.getByRole("region", { name: "Capability files" })).toContainText(
      "Edited in Finder again.",
    );
    await writeFile(note, "x".repeat(524289));
    await dialog.locator('[data-spec-tab="intent"]').click();
    await expect(dialog.getByText("Preview unavailable")).toBeVisible();
    await actions.click();
    const reveal = dialog.getByRole("menuitem", {
      name: /Open in (Finder|File Explorer|file manager)/,
    });
    await reveal.click();
    await expect.poll(() => reveals).toMatchObject([expected, expected, expected]);
    await dialog.locator('[data-spec-tab="files"]').click();
    await unlink(note);
    await dialog.locator('[data-spec-tab="intent"]').click();
    await expect(dialog.getByText("File missing or unsafe")).toBeVisible();
    await actions.click();
    await expect(reveal).toHaveCount(0);
    await dialog.getByRole("menuitem", { name: "Remove", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Remove Tax guide.md?" })
      .getByRole("button", { name: "Remove", exact: true })
      .click();
    await expect(actions).toHaveCount(0);
    await expect(dialog.getByRole("region", { name: "Context", exact: true })).toContainText(
      "example.org.txt",
    );
  } finally {
    await fixture.close();
  }
});

test("browser: the Factory spec dialog has the workspace's file, approval and queue actions", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await openReceiptDraft(fixture);
    await page.emulateMedia({ colorScheme: "dark" });
    await closeSpec(page);
    const nav = await openNavigation(page);
    await nav.getByRole("tab", { name: "Factory", exact: true }).click();
    const factory = page.getByRole("main", { name: "Factory", exact: true });
    await factory.getByRole("button", { name: "Receipt emails", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Receipt emails", exact: true });
    const button = (name: string) => dialog.getByRole("button", { name, exact: true });
    await expect(button("Edit intent")).toBeEnabled();
    await expect(button("Edit requirements")).toBeEnabled();
    await expect(button("Next: Approve and queue")).toBeEnabled();
    const insets = await dialog.locator(".specs-workspace").evaluate((workspace) => {
      const frame = workspace.closest("dialog")?.getBoundingClientRect();
      if (!frame) throw new Error("Missing spec dialog");
      const area = workspace.getBoundingClientRect();
      return [
        area.left - frame.left,
        area.top - frame.top,
        frame.right - area.right,
        frame.bottom - area.bottom,
      ];
    });
    expect(insets).toEqual([17, 9, 17, 17]);
    const top = (selector: string) =>
      dialog.locator(selector).evaluate((el) => el.getBoundingClientRect().top);
    expect(await top(".specs-chat")).toBeCloseTo(await top(".spec-advance > button"), 0);
    const chatLeft = await dialog
      .locator(".specs-chat")
      .evaluate((el) => el.getBoundingClientRect().left);
    const gapToChat = async (selector: string) =>
      chatLeft -
      (await dialog.locator(selector).evaluate((el) => el.getBoundingClientRect().right));
    expect(await gapToChat(".spec-paper")).toBe(insets[0]);
    const sections = dialog.getByRole("tablist", { name: "Spec sections" });
    await expect(sections.getByRole("tab", { name: "Spec", exact: true })).toBeVisible();
    const widths = await sections
      .getByRole("tab")
      .evaluateAll((tabs) => tabs.map((tab) => tab.getBoundingClientRect().width));
    expect(new Set(widths).size).toBe(1);
    const bottom = (selector: string) =>
      dialog.locator(selector).evaluate((el) => el.getBoundingClientRect().bottom);
    expect(await bottom(".spec-paper")).toBeCloseTo(await bottom(".specs-chat"), 0);
    await page.screenshot({ path: test.info().outputPath("factory-actions.png") });
    await button("Approval options").click();
    const later = dialog.getByRole("menuitem", { name: "Approve now, queue later" });
    await expect(later).toBeVisible();
    await page.keyboard.press("Escape");
    await dialog.getByRole("tab", { name: "Files", exact: true }).click();
    await expect(button("Next: Approve and queue")).toHaveCount(0);
    await button("New").click();
    await dialog.getByRole("menuitem", { name: "New file" }).click();
    await button("Cancel").click();
    await dialog.getByRole("link", { name: "requirements.md", exact: true }).click();
    await expect(button("Notify Work Owner")).toBeEnabled();
    await button("More").click();
    await dialog.getByRole("menuitem", { name: "Version history" }).click();
    await button("Back to file").click();
    await button("Edit").click();
    await dialog.getByLabel("requirements.md").fill("Include the order date.");
    await button("Save").click();
    await expect(dialog.getByRole("status")).toContainText("Saved");
    await dialog.locator('[data-spec-tab="intent"]').click();
    await expect(dialog).toContainText("Include the order date.");
    await button("Approval options").click();
    await later.click();
    await expect(dialog.locator(".spec-title")).toHaveCSS("font-size", "32px");
    await expect(dialog.locator(".specs-main > .table-controls")).toHaveCSS("margin-bottom", "8px");
    await button("Next: Add to Factory queue").click();
    const queue = page.getByRole("dialog", { name: "Add to Factory queue", exact: true });
    const buildTab = queue.getByRole("tab", { name: "Build", exact: true });
    const verifyTab = queue.getByRole("tab", { name: "Verify", exact: true });
    const provider = queue.getByLabel("Provider", { exact: true });
    const model = queue.getByLabel("Model", { exact: true });
    const reasoning = queue.getByLabel("Reasoning", { exact: true });
    const expectMatchingWidths = async () => {
      const [providerWidth, modelWidth, reasoningWidth] = await Promise.all(
        [provider, model, reasoning].map((field) =>
          field.evaluate((element) => element.getBoundingClientRect().width),
        ),
      );
      expect(providerWidth).toBeGreaterThan(0);
      expect(providerWidth).toBe(modelWidth);
      expect(providerWidth).toBe(reasoningWidth);
    };
    await expect(buildTab).toHaveAttribute("aria-selected", "true");
    await provider.selectOption("claude");
    await model.selectOption("fixture-two");
    await reasoning.selectOption("high");
    await verifyTab.click();
    await expect(queue.getByRole("tabpanel", { name: "Verify" })).toBeVisible();
    await expect(provider).toHaveValue("");
    await provider.selectOption("claude");
    await model.selectOption("fixture-model");
    await reasoning.selectOption("low");
    await verifyTab.press("ArrowLeft");
    await expect(queue.getByRole("tabpanel", { name: "Build" })).toBeVisible();
    await expect(model).toHaveValue("fixture-two");
    await expect(reasoning).toHaveValue("high");
    await expectMatchingWidths();
    await page.screenshot({ path: test.info().outputPath("factory-build.png") });
    await verifyTab.click();
    await expect(model).toHaveValue("fixture-model");
    await expect(reasoning).toHaveValue("low");
    await expect(queue.getByLabel("Permissions")).toHaveCount(0);
    await expectMatchingWidths();
    await page.screenshot({ path: test.info().outputPath("factory-build-model.png") });
    await queue.getByRole("button", { name: "Add to queue" }).click();
    await expect(queue).toHaveCount(0);
    await expect(button("Next: Add to Factory queue")).toHaveCount(0);
    await dialog.getByRole("tab", { name: "Delivery", exact: true }).click();
    await expect(dialog.locator('[data-stage="factory-queued"]')).toHaveAttribute(
      "data-standing",
      "current",
    );
    const stages = dialog.getByRole("tablist", { name: "Delivery stages" });
    await expect(stages).toHaveAttribute("aria-orientation", "vertical");
    expect(await gapToChat(".spec-delivery")).toBe(insets[0]);
    expect(await bottom(".spec-delivery")).toBeCloseTo(await bottom(".specs-chat"), 0);
    await page.screenshot({ path: test.info().outputPath("delivery-stages.png") });
    await page.setViewportSize({ width: 1600, height: 460 });
    const panel = dialog.locator(".spec-tab-panel:visible");
    const title = dialog.locator(".spec-title");
    const navigation = dialog.locator(".spec-navigation");
    const titleBox = await title.boundingBox();
    const navBox = await navigation.boundingBox();
    await panel.hover();
    await page.mouse.wheel(0, 500);
    await expect.poll(() => panel.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect(await title.boundingBox()).toEqual(titleBox);
    expect(await navigation.boundingBox()).toEqual(navBox);
    await page.screenshot({ path: test.info().outputPath("scrolled-delivery.png") });
    await stages.getByRole("tab", { selected: true }).press("ArrowUp");
    await expect(stages.getByRole("tab", { selected: true })).toHaveAttribute(
      "data-stage",
      "ready",
    );
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(factory).toBeVisible();
  } finally {
    await fixture.close();
  }
});

test("browser: a first Work Owner message survives a failed start and sends exactly once from Factory", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page, specs } = await openReceiptDraft(fixture);
    const starts: string[] = [];
    const sent: string[] = [];
    await page.route("**/api/operation", async (route) => {
      const { operation, value } = route.request().postDataJSON();
      if (operation === "orchestration-chat") {
        if (value.type === "new" && value.spec?.id) {
          starts.push(value.spec.id);
          if (starts.length === 1) return route.abort("failed");
        }
        if (value.type === "send") sent.push(value.text);
      }
      await route.continue();
    });
    const draft = JSON.stringify([{ message: "First reply" }]);
    const original = specs
      .getByRole("complementary", { name: "Work Owner" })
      .getByRole("textbox", { name: "Message", exact: true });
    await original.fill(draft);
    await closeSpec(page);
    const nav = await openNavigation(page);
    await nav.getByRole("tab", { name: "Factory", exact: true }).click();
    const card = page
      .getByRole("main", { name: "Factory", exact: true })
      .getByRole("button", { name: "Receipt emails", exact: true });
    await card.click();
    const dialog = page.getByRole("dialog", { name: "Receipt emails", exact: true });
    const owner = dialog.getByRole("complementary", { name: "Work Owner" });
    const input = owner.getByRole("textbox", { name: "Message", exact: true });
    await expect(input).toHaveValue(draft);
    expect(starts).toHaveLength(0);
    await input.press("Enter");
    await expect(owner.getByRole("alert")).toBeVisible();
    await expect(input).toHaveValue(draft);
    expect(sent).toHaveLength(0);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await card.click();
    await expect(input).toHaveValue(draft);
    await owner.getByRole("button", { name: "Send", exact: true }).click();
    await expect(owner.getByRole("article", { name: "Assistant" })).toContainText("First reply");
    await expect(input).toHaveValue("");
    await expect(owner.getByRole("alert")).toHaveCount(0);
    expect(starts).toHaveLength(2);
    expect(starts[0]).toBe(starts[1]);
    expect(sent).toEqual([draft]);
    const layout = await owner.evaluate((panel) => {
      const transcript = panel.querySelector<HTMLElement>(".chat-transcript");
      const composer = panel.querySelector(".chat-composer")?.getBoundingClientRect();
      const row = panel.querySelector(".chat-row");
      if (!transcript || !composer || !row) throw new Error("Missing Work Owner chat layout");
      const initiallyScrollable = transcript.scrollHeight > transcript.clientHeight;
      const before = row.getBoundingClientRect();
      const original = transcript.style.maxHeight;
      transcript.style.maxHeight = "2rem";
      const after = row.getBoundingClientRect();
      const scrollable = transcript.scrollHeight > transcript.clientHeight;
      transcript.style.maxHeight = original;
      return {
        initiallyScrollable,
        before: before.width,
        after: after.width,
        scrollable,
        right: after.right,
        composerRight: composer.right,
        leftGap: composer.left - panel.getBoundingClientRect().left,
        rightGap: panel.getBoundingClientRect().right - composer.right,
      };
    });
    expect(layout.initiallyScrollable).toBe(false);
    expect(layout.scrollable).toBe(true);
    expect(layout.after).toBe(layout.before);
    expect(layout.right).toBeCloseTo(layout.composerRight, 0);
    expect(layout.leftGap).toBeCloseTo(layout.rightGap, 0);
  } finally {
    await fixture.close();
  }
});

test("browser: the Factory spec dialog resumes the same Work Owner across visits", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page, specs } = await openReceiptDraft(fixture);
    await page.emulateMedia({ colorScheme: "dark" });
    const workspace = specs.getByRole("complementary", { name: "Work Owner" });
    await expect(workspace.getByRole("button", { name: "Start Work Owner" })).toHaveCount(0);
    const message = workspace.getByRole("textbox", { name: "Message", exact: true });
    await message.fill(JSON.stringify([{ message: "The receipt includes the order number." }]));
    await message.press("Enter");
    await expect(workspace.getByRole("article", { name: "Assistant" })).toContainText(
      "The receipt includes",
    );
    await message.fill("Also include the date.");

    await closeSpec(page);
    const nav = await openNavigation(page);
    await nav.getByRole("tab", { name: "Factory", exact: true }).click();
    const factory = page.getByRole("main", { name: "Factory", exact: true });
    const title = factory.getByRole("button", { name: "Receipt emails", exact: true });
    await title.click();
    const dialog = page.getByRole("dialog", { name: "Receipt emails", exact: true });
    const owner = dialog.getByRole("complementary", { name: "Work Owner" });
    const input = owner.getByRole("textbox", { name: "Message", exact: true });
    await expect(owner).toContainText("The receipt includes");
    await expect(input).toHaveValue("Also include the date.");
    await expect(input).toBeInViewport();
    await input.fill(JSON.stringify([{ message: "I added the date." }]));
    await input.press("Enter");
    await expect(owner.getByRole("article", { name: "Assistant" }).last()).toContainText(
      "I added the date.",
    );
    await page.setViewportSize({ width: 1280, height: 800 });
    const composer = owner.locator(".chat-composer");
    const controls = owner.getByRole("region", { name: "Session information" });
    await expect(controls).toBeVisible();
    const fits = () =>
      composer.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return Array.from(element.querySelectorAll(".chat-composer-actions button")).every(
          (button) => {
            const rect = button.getBoundingClientRect();
            return !rect.width || (rect.left >= box.left && rect.right <= box.right);
          },
        );
      });
    await expect.poll(fits).toBe(true);
    await input.fill("What about the time zone?");
    await page.screenshot({ path: test.info().outputPath("factory-work-owner.png") });
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(title).toBeFocused();

    await factory
      .getByRole("region", { name: "1 Draft", exact: true })
      .getByRole("button", { name: "Draft", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "Draft (1)" })
      .getByRole("button", { name: "Receipt emails" })
      .click();
    await expect(input).toHaveValue("What about the time zone?");
    await expect(owner).toContainText("I added the date.");
    await page.setViewportSize({ width: 650, height: 880 });
    await expect(input).toBeInViewport();
    await expect.poll(fits).toBe(true);
    await page.screenshot({ path: test.info().outputPath("factory-work-owner-narrow.png") });
    await owner.getByRole("button", { name: "Open in Chats" }).click();
    await expect(page.locator("dialog:modal")).toHaveCount(0);
    await expect(page.locator("#panel-chat")).toContainText("I added the date.");
  } finally {
    await fixture.close();
  }
});

test("browser: approval options let a person keep a draft in Ready on a narrow screen", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page, specs } = await openReceiptDraft(fixture);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 600, height: 900 });
    await specs.locator('[data-spec-tab="intent"]').click();
    await expect(specs).toContainText("Include the order number.");
    const options = page.getByRole("button", { name: "Approval options", exact: true });
    await options.press("Enter");
    await expect(
      page.getByRole("button", { name: "Next: Approve and queue", exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("approval-narrow.png") });
    await page.getByRole("menuitem", { name: "Approve now, queue later" }).click();
    await expect(page.getByRole("button", { name: "Add to Factory queue" })).toBeEnabled();
  } finally {
    await fixture.close();
  }
});

test("browser: capability files round trip between an external editor, Files and Draft", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page, specs, repo, path } = await openReceiptDraft(fixture);
    await page.emulateMedia({ colorScheme: "dark" });
    const files = specs.getByRole("region", { name: "Capability files" });
    const requirements = files.getByRole("link", { name: "requirements.md", exact: true });
    await expect(requirements).toBeVisible();
    const approve = page.getByRole("button", { name: "Next: Approve and queue", exact: true });
    await expect(approve).toHaveCount(0);
    const search = files.getByRole("searchbox", { name: "Search all project capabilities" });
    await search.fill("order number");
    await search.press("Enter");
    await expect(
      files.getByRole("link", { name: "Receipt emails / requirements.md" }),
    ).toBeVisible();
    await files.getByRole("button", { name: "Clear search" }).click();
    await expect(requirements).toBeVisible();
    await files.getByRole("button", { name: "New", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "New folder" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.screenshot({ path: test.info().outputPath("capability-files.png") });
    await requirements.click();
    await expect(files).toContainText("Include the order number.");
    await expect(approve).toHaveCount(0);
    await files.getByRole("button", { name: "More", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Version history" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.screenshot({ path: test.info().outputPath("capability-file.png") });
    await files.getByRole("button", { name: "Edit", exact: true }).click();
    await files.getByLabel("requirements.md").fill("- Include the invoice number.");
    await files.getByRole("button", { name: "Save", exact: true }).click();
    await expect(files.getByRole("status")).toContainText("Saved");
    expect(await readFile(path, "utf8")).toBe("- Include the invoice number.");
    await specs.locator('[data-spec-tab="intent"]').click();
    await expect(specs).toContainText("Include the invoice number.");
    await expect(approve).toBeEnabled();
    const options = page.getByRole("button", { name: "Approval options", exact: true });
    await options.click();
    await expect(page.getByRole("menuitem", { name: "Approve now, queue later" })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("approval-options.png") });
    await page.keyboard.press("Escape");
    await page.screenshot({ path: test.info().outputPath("capability-draft.png") });
    await approve.click();
    const queue = page.getByRole("dialog", { name: "Approve and queue", exact: true });
    await expect(queue.getByRole("tab", { name: "Build", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await queue.getByRole("tab", { name: "Verify", exact: true }).click();
    await expect(queue.getByLabel("Provider", { exact: true })).toHaveValue("");
    await queue.getByRole("button", { name: "Approve and queue", exact: true }).click();
    const queued = specs.locator('[data-stage="factory-queued"]');
    await expect(approve).toHaveCount(0);
    await writeFile(path, "- Include the invoice number and tax.");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const changes = specs.locator(".spec-comparison");
    await changes.getByText("Changes since approval").click();
    await expect(changes).toContainText("Include the invoice number.");
    await expect(changes).toContainText("Include the invoice number and tax.");
    await specs.locator('[data-spec-tab="delivery"]').click();
    await expect(queued).toHaveAttribute("data-standing", "current");
    await page.screenshot({ path: test.info().outputPath("capability-changes.png") });
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" })).toBe(
      "",
    );
  } finally {
    await fixture.close();
  }
});
