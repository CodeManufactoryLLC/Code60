import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { createDatabase, onboard, openChat, openProject } from "./fixtures/browser-actions.js";
import { browserApp } from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";
import { PROCESS_CONDITION_WAIT_MS } from "./support/budgets.js";

test("browser: a workstream is created, agreed on, worked on and kept across a restart", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser, ["--session-info", "--workstream", "--restore"]);
  const saved = async (page: import("@playwright/test").Page, name: string) => {
    const path = info.outputPath(`${name}.png`);
    await page.screenshot({ path });
    return path;
  };
  const shot = async (page: import("@playwright/test").Page, name: string) =>
    info.attach(name, { path: await saved(page, name), contentType: "image/png" });
  try {
    const repo = join(fixture.directory, "shop");
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    commitFixture(repo);
    const { page } = await fixture.open();
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "shop");
    await openChat(page);
    const section = page.getByRole("region", { name: "Workstreams", exact: true });
    const row = (name: string | RegExp) => section.getByRole("treeitem", { name });

    // It asks only what to do and where.
    await section.getByRole("button", { name: "Create Workstream", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create Workstream" });
    await shot(page, "1-create");
    await expect(dialog.getByRole("button", { name: "Create", exact: true })).toBeDisabled();
    await dialog.getByLabel("What do you want to do?").fill("Export orders as CSV");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dialog).toHaveCount(0);

    // The Work Owner names it, writes a spec and shows it.
    const question = page.getByRole("region", { name: "Question from the Work Owner" });
    await expect(question).toContainText("Every order is one row.");
    await expect(page.getByRole("heading", { name: "Orders export", exact: true })).toBeVisible();
    await expect(row(/^Orders export, Needs you/)).toBeVisible();
    await shot(page, "2-question");

    await question.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(question).toHaveCount(0);
    const task = row(/^Write the export, 1 of 2 steps done, next: Write the file/);
    await expect(task).toBeVisible();
    await expect(row(/^Export writer/)).toBeVisible();
    await expect(task.locator(".workstream-step")).toHaveCount(2);

    // Its change stays on its own branch.
    await expect
      .poll(() =>
        execFileSync("git", ["branch", "--list", "code60/*"], { cwd: repo, encoding: "utf8" }),
      )
      .not.toBe("");
    expect(await readdir(repo)).not.toContain("export.txt");

    // The person edits a task without an agent.
    await task.click();
    const panel = page.getByRole("complementary", { name: "Task", exact: true });
    await panel.locator(".workstream-task-step").nth(1).locator("label").first().click();
    await expect(panel.getByLabel("Step 2 done")).toBeChecked();
    await panel.getByRole("button", { name: "Add step", exact: true }).click();
    await panel.getByLabel("Step 3", { exact: true }).fill("Tell Dana");
    await shot(page, "3-task");
    await panel.getByRole("button", { name: "Save", exact: true }).click();
    await expect(row(/^Write the export, 2 of 3 steps done, next: Tell Dana/)).toBeVisible();

    await expect(panel.getByText("changed while you were editing")).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "Save", exact: true })).toBeDisabled();

    // Unsaved typing is still there after closing the task.
    await panel.getByLabel("Notes").fill("Ask about refunds");
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await row(/^Write the export/).click();
    await expect(panel.getByLabel("Notes")).toHaveValue("Ask about refunds");
    await panel.getByRole("button", { name: "Discard Changes", exact: true }).click();
    await expect(panel.getByLabel("Notes")).toHaveValue("");

    // A file another program wrote shows by itself.
    const tasks = execFileSync(
      "find",
      [fixture.directory, "-path", "*Workstreams*", "-type", "d", "-name", "tasks"],
      { encoding: "utf8" },
    ).trim();
    await mkdir(join(tasks, "by-hand"));
    await writeFile(
      join(tasks, "by-hand", "task.json"),
      JSON.stringify({ format: 1, id: "by-hand", title: "Added by hand", status: "open" }),
    );
    await expect(row("Added by hand")).toBeVisible({ timeout: PROCESS_CONDITION_WAIT_MS });

    // Workspace files open beside the chat and can be changed.
    await row("Workspace").click();
    await row("workstream.md").click();
    const file = page.getByRole("complementary", { name: "workstream.md", exact: true });
    await expect(file).toContainText("Owners download their orders.");
    await file.getByRole("button", { name: "Edit", exact: true }).click();
    await file.getByLabel("workstream.md").fill("# Orders export\n\nNo specs.");
    await file.getByRole("button", { name: "Save", exact: true }).click();
    await expect(file).toContainText("No specs.");
    expect(await readFile(join(tasks, "..", "workstream.md"), "utf8")).toContain("No specs.");
    await shot(page, "4-file");
    await page.setViewportSize({ width: 900, height: 900 });
    await shot(page, "5-narrow");
    await page.setViewportSize({ width: 1600, height: 1000 });

    // Another conversation, then back: the row opens the same Work Owner.
    await page.context().close();
    await fixture.restart();
    const again = (await fixture.open()).page;
    await openChat(again);
    const tree = again.getByRole("region", { name: "Workstreams", exact: true });
    // The first conversation shown can be another one, so choose the workstream by its own label.
    await tree.getByText("Orders export", { exact: true }).first().click();
    await expect(again.getByText("Work has started on the export.")).toBeVisible();
    await expect(tree.getByRole("treeitem", { name: /^Write the export, 2 of 3/ })).toBeVisible();
    await expect(tree.getByRole("treeitem", { name: /^Export writer/ })).toBeVisible();
    await shot(again, "6-restart");

    // Archiving closes it; choosing it in Archived opens it again.
    await again.getByRole("button", { name: "Actions", exact: true }).click();
    await again.getByRole("menuitem", { name: "Archive", exact: true }).click();
    const confirm = again.getByRole("dialog", { name: "Archive Orders export?" });
    await confirm.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(tree.getByRole("treeitem", { name: /^Write the export/ })).toHaveCount(0);
    await tree.getByRole("treeitem", { name: "Archived" }).click();
    await tree.getByRole("treeitem", { name: "Orders export" }).click();
    await expect(again.getByText("Work has started on the export.")).toBeVisible();
  } finally {
    await fixture.close();
  }
});
