import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createDatabase,
  onboard,
  openNavigation,
  openProject,
  openSystemPage,
} from "./fixtures/browser-actions.js";
import { browserApp } from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";

test("browser: Projects shows one project at a time in tabs and opens its chats", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    for (const name of ["page-one", "page-two"]) {
      const repo = join(fixture.directory, name);
      await mkdir(repo);
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
      commitFixture(repo);
    }
    const { page } = await fixture.open();
    await onboard(page);
    await createDatabase(page, fixture.directory);
    const openProjects = async () => {
      const nav = await openNavigation(page);
      await nav.getByRole("tab", { name: "Projects", exact: true }).click();
      return page.getByRole("main", { name: "Projects", exact: true });
    };
    let projects = await openProjects();
    // Without a project the page offers to open one, and has no tabs.
    await expect(projects.getByText("No projects yet", { exact: true })).toBeVisible();
    await expect(projects.getByRole("button", { name: "Open Project", exact: true })).toBeVisible();
    await expect(projects.getByRole("tab")).toHaveCount(0);

    await openProject(page, fixture.directory, "page-one");
    projects = await openProjects();
    // The project's tabs open on Chats.
    const views = projects.getByRole("tablist", { name: "Project views", exact: true });
    const tab = (name: string) => views.getByRole("tab", { name, exact: true });
    await expect(views.getByRole("tab")).toHaveText(["Pull requests", "Issues", "Chats"]);
    await expect(tab("Chats")).toHaveAttribute("aria-selected", "true");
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
    await tab("Chats").press("Home");
    await expect(tab("Pull requests")).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("End");
    await expect(tab("Chats")).toBeInViewport();
    await expect(tab("Chats")).toHaveAttribute("aria-selected", "true");
    if (desktop) await page.setViewportSize(desktop);

    // Pull requests and Issues read GitHub, which is not connected here, and say so in one line.
    const chats = projects.getByRole("table", { name: "Chats", exact: true });
    for (const name of ["Pull requests", "Issues"]) {
      await tab(name).click();
      await expect(projects.getByText("GitHub is not connected", { exact: true })).toBeVisible();
      await expect(chats).toHaveCount(0);
    }
    await page.screenshot({ path: test.info().outputPath("project-issues.png") });

    // The tab stays as the project changes.
    await openProject(page, fixture.directory, "page-two");
    projects = await openProjects();
    const picker = page
      .getByRole("tabpanel", { name: "Projects", exact: true })
      .getByLabel("Project", { exact: true });
    for (const label of ["page-one", "page-two"]) {
      await picker.selectOption({ label });
      await expect(tab("Issues")).toHaveAttribute("aria-selected", "true");
    }

    // A chat's row opens that project's chat.
    await tab("Chats").click();
    await expect(chats.getByRole("row")).toHaveCount(2);
    await chats.getByRole("button", { name: "Chat 1", exact: true }).click();
    await expect(page.locator("#panel-chat")).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 1, name: "Chat 1", exact: true }),
    ).toBeVisible();
    const opened = await page.evaluate(() => window.code60.snapshot());
    const two = opened.chats.filter((chat) => chat.kind === "project" && !chat.archived);
    expect(two).toHaveLength(2);
    await expect(
      page.locator(
        'cds-aichat-history-panel-menu[data-history-group="page-two"] cds-aichat-history-panel-item[selected]',
      ),
    ).toHaveCount(1);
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
