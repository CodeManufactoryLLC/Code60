import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, type Locator, test } from "@playwright/test";
import {
  createDatabase,
  filesRow,
  newProjectSession,
  onboard,
  openCampaigns,
  openChat,
  openProject,
  openSettingsPage,
  openSubagentFromSidecar,
  showExplorer,
} from "./fixtures/browser-actions.js";
import { browserApp } from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";
import { fixturePage } from "./fixtures/static-page.js";
import { CAMPAIGN_JOURNEY_BUDGET_MS, PROCESS_CONDITION_WAIT_MS } from "./support/budgets.js";
import { fakeGithub, json, pullFixture, signedInKeychain } from "./support/fake-github.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

/** Restores an item from Settings, Archive, then opens it from the toast. */
async function restoreFromArchive(page: import("@playwright/test").Page, name: string) {
  await openSettingsPage(page, "Archive");
  const archive = page.locator("section.archive-page");
  await archive.getByRole("button", { name: `Actions for ${name}` }).click();
  await page.getByRole("menuitem", { name: "Restore", exact: true }).click();
  const toast = page
    .getByRole("region", { name: "Notifications" })
    .locator(".carbon-toast-owner")
    .filter({ hasText: `Restored ${name}.` });
  await toast.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.locator("#panel-chat")).toBeVisible();
}

test.describe.configure({ timeout: CAMPAIGN_JOURNEY_BUDGET_MS });

test("browser: a campaign is created, agreed on, worked on and kept across a restart", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser, ["--session-info", "--campaign", "--restore"]);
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
    await expect(page.getByRole("region", { name: "Campaigns", exact: true })).toHaveCount(0);
    const section = await openCampaigns(page);
    await expect(page.locator('cds-aichat-history-panel-item[name="Relay"]')).toHaveCount(0);
    const row = (name: string | RegExp) => section.getByRole("button", { name });

    // It asks only what to do and where.
    await page.getByRole("button", { name: "Create Campaign", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create Campaign" });
    await shot(page, "1-create");
    await expect(dialog.getByRole("button", { name: "Create", exact: true })).toBeDisabled();
    await dialog.getByLabel("What do you want to do?").fill("Export orders as CSV");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dialog).toHaveCount(0);

    // The Work Owner names it, writes a spec and shows it.
    const question = page
      .locator(".orchestration-chat-page:visible")
      .getByRole("region", { name: "Question from the Work Owner" });
    await expect(question).toContainText("Every order is one row.");
    await expect(page.getByRole("heading", { name: "Work Owner", exact: true })).toBeVisible();
    // The title leads to Home. Main Chat selects the Work Owner.
    const header = row("Orders export, Open Campaign Home");
    const mainChat = row("Main Chat");
    const mainHandle = await mainChat.getAttribute("data-tooltip");
    if (!mainHandle) throw new Error("Missing Main Chat handle");
    await expect(header).toBeVisible();
    await expect(header).toHaveAttribute("aria-description", /Needs you/);
    await shot(page, "2-question");

    await question.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(question).toHaveCount(0);
    const task = row(/^Write the export, 1 of 2 steps done, next: Write the file/);
    await expect(task).toBeVisible();
    await expect(task.locator(".campaign-step")).toHaveCount(2);
    await expect(task).toContainText("1/2");
    await shot(page, "2a-tasks");
    await expect(mainChat).toHaveAttribute("aria-current", "true");
    await expect(header).not.toHaveAttribute("aria-current", "true");
    await expect(row(/^Campaign Manager/)).toHaveCount(0);
    await expect(row(/^Export writer/)).toHaveCount(0);
    await shot(page, "2a-chats");
    // Folding hides the chat row without selecting Home.
    await row("Collapse Orders export").click();
    await expect(task).toBeHidden();
    await expect(mainChat).toBeHidden();
    await row("Expand Orders export").click();
    await expect(mainChat).toHaveAttribute("aria-current", "true");
    await expect(task).toBeVisible();
    // The column draws its scrollbar over its right edge instead of beside it: the cards run to
    // that edge and what they hold stays clear of it, so nothing moves when the scrollbar shows.
    const column = page.locator("cds-aichat-history-content");
    await expect(column).toHaveCSS("scrollbar-width", "none");
    const edges = await column.evaluate((element) => {
      const right = (selector: string) =>
        element.querySelector(selector)?.getBoundingClientRect().right ?? Number.NaN;
      return {
        column: element.getBoundingClientRect().right,
        card: right(".campaign-card"),
        header: right(".campaign-card-header"),
        chevron: right(".campaign-card-header .campaign-toggle > svg"),
      };
    });
    expect(edges.card).toBe(edges.column);
    expect(edges.header).toBe(edges.column);
    // The 14px strip for the scrollbar, then Carbon's 16px inset.
    expect(edges.column - edges.chevron).toBe(14 + 16);

    // Opening the Work Owner's chat put Campaign Home beside it, in the Chat Sidecar; the chat
    // stays in place.
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    const sidecar = page.locator("#chat-sidecar");
    const home = sidecar.getByRole("region", { name: "Orders export home", exact: true });
    await expect(message).toBeVisible();
    await expect(home).toBeVisible();
    await expect(sidecar.getByRole("tab", { name: /Campaign Home/ })).toHaveCount(1);
    for (const name of ["Agents", "Tasks", "Pull Requests", "Stats"])
      await expect(home.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect(home.getByRole("button", { name: "Export writer", exact: true })).toBeVisible();
    const bar = home.getByRole("progressbar", { name: "Progress of Write the export" });
    await expect(bar).toHaveAttribute("aria-valuenow", "1");
    await expect(bar).toHaveAttribute("aria-valuemax", "2");
    await expect(home).toContainText("1 of 2 steps done");
    await expect(home).toContainText("No pull requests yet");
    await shot(page, "2b-home");

    // A task opens as a tab over the Work Owner's chat.
    await home.getByRole("button", { name: "Write the export", exact: true }).click();
    const strip = page.getByRole("tablist", { name: "Open tabs", exact: true });
    const taskTab = strip.getByRole("tab", { name: "Write the export", exact: true });
    const panel = page.getByRole("region", { name: "Document: Write the export", exact: true });
    await expect(taskTab).toHaveAttribute("aria-selected", "true");
    await expect(panel).toBeVisible();
    await expect(message).toBeHidden();
    await row("Collapse Orders export").click();
    await header.click();
    const fullHome = page.locator(".chat-conversations > .campaign-home");
    const homeTab = strip.getByRole("tab", { name: "Campaign Home", exact: true });
    await expect(fullHome).toBeVisible();
    await expect(message).toBeHidden();
    await expect(homeTab).toHaveAttribute("aria-selected", "true");
    await expect(panel).toHaveCount(0);
    await expect(taskTab).toHaveAttribute("aria-selected", "false");
    await expect(row("Expand Orders export")).toHaveAttribute("aria-expanded", "false");
    // Home links open the same task. Enter on the title returns to the same Home tab.
    await fullHome.getByRole("button", { name: "Write the export", exact: true }).click();
    await expect(panel).toBeVisible();
    await header.press("Enter");
    await expect(fullHome).toBeVisible();
    await expect(homeTab).toHaveCount(1);
    await expect(row("Collapse Orders export")).toHaveAttribute("aria-expanded", "true");
    await mainChat.press("Space");
    await expect(message).toBeVisible();
    await expect(home).toBeVisible();
    await expect(mainChat).toHaveAttribute("aria-current", "true");

    // An open from outside the Chats page: the sidebar stays beside the Inbox.
    // The Inbox is a page of its own, opened from View all in the Alerts.
    await page.getByRole("button", { name: /^Alerts/ }).click();
    await page.getByRole("button", { name: "View all", exact: true }).click();
    await expect(page.locator("#panel-inbox")).toBeVisible();
    await expect(section).toBeVisible();
    await header.click();
    await expect(page.locator("#panel-chat")).toBeVisible();
    await expect(fullHome).toBeVisible();
    await mainChat.click();
    await expect(message).toBeVisible();
    await expect(page.getByRole("heading", { name: "Work Owner", exact: true })).toBeVisible();

    // Back and Forward show the conversation they go to.
    await openChat(page);
    await expect(page.getByRole("heading", { name: "Work Owner", exact: true })).toHaveCount(0);
    await openCampaigns(page);
    await mainChat.click();
    await expect(page.getByRole("heading", { name: "Work Owner", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Work Owner", exact: true })).toHaveCount(0);
    await expect(message).toBeVisible();
    await page.getByRole("button", { name: "Forward", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Work Owner", exact: true })).toBeVisible();
    await expect(message).toBeVisible();

    // Its change stays on its own branch.
    await expect
      .poll(() =>
        execFileSync("git", ["branch", "--list", "code60/*"], { cwd: repo, encoding: "utf8" }),
      )
      .not.toBe("");
    expect(await readdir(repo)).not.toContain("export.txt");

    // The person edits a task without an agent.
    await task.click();
    await panel.locator(".campaign-task-step").nth(1).locator("label").first().click();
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
    await strip.getByRole("button", { name: "Close Write the export", exact: true }).click();
    await expect(panel).toHaveCount(0);
    await expect(fullHome).toBeVisible();
    await strip.getByRole("button", { name: "Close Campaign Home", exact: true }).click();
    await expect(message).toBeVisible();
    await row(/^Write the export/).click();
    await expect(panel.getByLabel("Notes")).toHaveValue("Ask about refunds");
    await panel.getByRole("button", { name: "Discard Changes", exact: true }).click();
    await expect(panel.getByLabel("Notes")).toHaveValue("");

    // A file another program wrote shows by itself.
    const tasks = execFileSync(
      "find",
      [fixture.directory, "-path", "*Campaigns*", "-type", "d", "-name", "tasks"],
      { encoding: "utf8" },
    ).trim();
    await mkdir(join(tasks, "by-hand"));
    await writeFile(
      join(tasks, "by-hand", "task.json"),
      JSON.stringify({
        ...{ format: 1, id: "by-hand", title: "Added by hand", status: "open" },
        files: [{ path: "campaign.md" }],
      }),
    );
    await expect(row(/^Added by hand/)).toBeVisible({ timeout: PROCESS_CONDITION_WAIT_MS });

    // The sidebar lists no workspace files; a task's file opens as a tab over the chat.
    await expect(section.getByRole("treeitem")).toHaveCount(0);
    await row(/^Added by hand/).click();
    const byHand = page.getByRole("region", { name: "Document: Added by hand", exact: true });
    await byHand.getByRole("button", { name: "campaign.md", exact: true }).click();
    const file = page.getByRole("region", { name: "Document: campaign.md", exact: true });
    const fileTab = strip.getByRole("tab", { name: "campaign.md", exact: true });
    await expect(fileTab).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(".chat-conversations")).toHaveAttribute("data-document-view", "true");
    await expect(message).toBeHidden();
    await expect(file).toContainText("Owners download their orders.");
    await file.getByRole("button", { name: "Edit", exact: true }).click();
    await file.getByLabel("campaign.md").fill("# Orders export\n\nNo specs.");
    await file.getByRole("button", { name: "Save", exact: true }).click();
    await expect(file).toContainText("No specs.");
    expect(await readFile(join(tasks, "..", "campaign.md"), "utf8")).toContain("No specs.");
    // The chat's tab brings the chat back and the file's tab stays; unsaved typing waits in it.
    await file.getByRole("button", { name: "Edit", exact: true }).click();
    await file.getByLabel("campaign.md").fill("Half a thought");
    await strip.locator('[data-owner="true"] [data-chat-tab]').click();
    await expect(message).toBeVisible();
    await expect(file).toHaveCount(0);
    await fileTab.click();
    await expect(file.getByLabel("campaign.md")).toHaveValue("Half a thought");
    await file.getByRole("button", { name: "Cancel", exact: true }).click();
    // Closing the tab shows the task's beside it, then the chat; the task opens the file again.
    await strip.getByRole("button", { name: "Close campaign.md", exact: true }).click();
    await expect(fileTab).toHaveCount(0);
    await expect(byHand).toBeVisible();
    await strip.getByRole("button", { name: "Close Added by hand", exact: true }).click();
    await strip.getByRole("button", { name: "Close Write the export", exact: true }).click();
    await expect(message).toBeVisible();
    await row(/^Added by hand/).click();
    await byHand.getByRole("button", { name: "campaign.md", exact: true }).click();
    await expect(file).toContainText("No specs.");
    await shot(page, "4-file");
    await page.setViewportSize({ width: 900, height: 900 });
    await shot(page, "5-narrow");
    await page.setViewportSize({ width: 1600, height: 1000 });

    // Hours pass: only the time of the last visit is moved, everything else is real.
    await page.context().close();
    const database = new DatabaseSync(join(fixture.directory, "projects.sqlite"));
    database
      .prepare("UPDATE code60_campaigns SET visited_at = ?")
      .run(new Date(Date.now() - 5 * 60 * 60_000).toISOString());
    database.close();

    // Another conversation, then back: the row opens the same Work Owner.
    // A file that arrives around the restart is taken in with no page and no project open.
    await writeFile(join(tasks, "..", "inbox", "while-away.md"), "Ship on Friday.");
    await fixture.restart();
    await expect
      .poll(() => readdir(join(tasks, "..", "inbox", "handled")), {
        timeout: 2 * PROCESS_CONDITION_WAIT_MS,
      })
      .toEqual(["while-away.md"]);
    const again = (await fixture.open()).page;
    const tree = await openCampaigns(again);
    // Restore the conversation from Main Chat.
    const ownerChat = tree.getByRole("button", {
      name: "Main Chat",
      exact: true,
    });
    await expect(ownerChat).toHaveAttribute("data-tooltip", mainHandle);
    await ownerChat.click();
    await expect(again.getByText("Work has started on the export.")).toBeVisible();
    await expect(tree.getByRole("button", { name: /^Write the export, 2 of 3/ })).toBeVisible();

    // Its Work Owner says where things stand, and Catch Me Up asks for another one.
    const brief = again.getByRole("region", { name: "Brief", exact: true });
    await expect(brief).toContainText("tell Dana the export is ready");
    await expect(brief.getByRole("button", { name: /^Brief from / })).toBeVisible();
    await shot(again, "6-restart");
    const turns = again.getByText("Needs you:", { exact: true });
    const before = await turns.count();
    await again.getByRole("button", { name: "Catch Me Up", exact: true }).click();
    await expect(turns).toHaveCount(before + 1);

    // A file put in the inbox wakes the Work Owner by itself.
    await writeFile(join(tasks, "..", "inbox", "from-dana.md"), "Put the date first.");
    await expect(again.getByText("Taken in: inbox/handled/from-dana.md")).toBeVisible({
      timeout: PROCESS_CONDITION_WAIT_MS,
    });
    expect(await readdir(join(tasks, "..", "inbox"))).toEqual(["handled"]);
    await shot(again, "6b-inbox");

    // During a long turn the page says that the brief waits, and Stop takes it back.
    await again
      .getByRole("textbox", { name: "Message", exact: true })
      .fill("Work until I stop you");
    await again.getByRole("button", { name: "Send", exact: true }).click();
    const stop = again.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toBeVisible();
    await again.getByRole("button", { name: "Catch Me Up", exact: true }).click();
    await expect(brief.getByRole("status")).toContainText("when the Work Owner finishes");
    await shot(again, "7-brief-waits");
    await stop.click();
    await expect(brief.getByRole("status")).toHaveCount(0);

    // Mark every task finished.
    for (const name of await readdir(tasks)) {
      const file = join(tasks, name, "task.json");
      const saved = JSON.parse(await readFile(file, "utf8"));
      await writeFile(file, JSON.stringify({ ...saved, status: "done" }));
    }
    // Done, they drop off the list.
    await expect(tree.getByText("No open tasks", { exact: true })).toBeVisible({
      timeout: PROCESS_CONDITION_WAIT_MS,
    });
    await expect(tree.getByRole("button", { name: /^Write the export/ })).toHaveCount(0);
    // Subagents stay out of the left sidebar; Home beside the Work Owner's chat opens it in a modal.
    const writer = tree.getByRole("button", { name: /^Export writer/ });
    await expect(writer).toHaveCount(0);
    await ownerChat.click();
    await again
      .locator("#chat-sidecar")
      .getByRole("region", { name: "Orders export home", exact: true })
      .getByRole("button", { name: "Export writer", exact: true })
      .click();
    const writerModal = again.getByRole("dialog", { name: "Export writer", exact: true });
    await expect(writerModal).toBeVisible();
    await shot(again, "7b-archived-agent");
    await again.keyboard.press("Escape");
    await expect(writerModal).toHaveCount(0);
    // With every task finished and nothing waiting, the campaign stays in place (no Quiet group)
    // until manually archived.
    await expect(tree.getByRole("button", { name: /^Quiet/ })).toHaveCount(0);
    await newProjectSession(again, "shop");
    await openCampaigns(again);
    await expect(tree.getByRole("button", { name: /^Quiet/ })).toHaveCount(0);
    await expect(ownerChat).toBeVisible();
    await ownerChat.click();
    await expect(again.getByText("Work has started on the export.")).toBeVisible();

    // Archiving closes it and takes it out of Chat History; Settings, Archive restores it.
    await tree.getByRole("button", { name: "Orders export, Open Campaign Home" }).click();
    await again.getByRole("button", { name: "Campaign Settings", exact: true }).click();
    await again.getByRole("button", { name: "Archive campaign", exact: true }).click();
    const confirm = again.getByRole("dialog", { name: "Archive Orders export?" });
    await confirm.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(ownerChat).toHaveCount(0);
    await expect(tree.getByRole("button", { name: /^Archived/ })).toHaveCount(0);
    await restoreFromArchive(again, "Orders export");
    await expect(again.getByText("Work has started on the export.")).toBeVisible();
  } finally {
    await fixture.close();
  }
});

test("browser: Campaign Home cuts long names off, scrolls fixed-height cards and works from the keyboard", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser, ["--session-info", "--campaign", "--restore"]);
  try {
    const repo = join(fixture.directory, "shop");
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    commitFixture(repo);
    const { page } = await fixture.open();
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "shop");
    await openCampaigns(page);
    await page.getByRole("button", { name: "Create Campaign", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create Campaign" });
    await dialog.getByLabel("What do you want to do?").fill("Export orders as CSV");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    const question = page
      .locator(".orchestration-chat-page:visible")
      .getByRole("region", { name: "Question from the Work Owner" });
    await question.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(
      page
        .locator("#chat-sidecar")
        .getByRole("region", { name: "Orders export home", exact: true })
        .getByRole("button", { name: "Export writer", exact: true }),
    ).toBeVisible();

    // A subagent with a long name, and more tasks than Home lists at first.
    const tasks = execFileSync(
      "find",
      [fixture.directory, "-path", "*Campaigns*", "-type", "d", "-name", "tasks"],
      { encoding: "utf8" },
    ).trim();
    const agentName =
      `Export writer ${"for every order of every shop in every region ".repeat(4)}`.trim();
    // As long as a task's title may be.
    const taskName = `Write ${"each order as one row with its date, total and customer ".repeat(3)}`
      .trim()
      .slice(0, 200);
    for (const name of await readdir(tasks)) {
      const file = join(tasks, name, "task.json");
      const saved = JSON.parse(await readFile(file, "utf8"));
      if (!saved.agents?.length) continue;
      const agents = saved.agents.map((agent: object) => ({ ...agent, label: agentName }));
      await writeFile(file, JSON.stringify({ ...saved, agents }));
    }
    for (const at of [1, 2, 3, 4, 5, 6]) {
      await mkdir(join(tasks, `more-${at}`));
      const title = at === 1 ? taskName : `Task ${at}`;
      const steps = [{ text: "One", done: at % 2 === 0 }, { text: "Two" }];
      await writeFile(
        join(tasks, `more-${at}`, "task.json"),
        JSON.stringify({ format: 1, id: `more-${at}`, title, status: "open", steps }),
      );
    }
    // Home is the Sidecar tab beside the Work Owner's chat, opened with that chat.
    const sidecar = page.locator("#chat-sidecar");
    const home = sidecar.getByRole("region", { name: "Orders export home", exact: true });
    await expect(home.getByRole("progressbar")).toHaveCount(7, {
      timeout: PROCESS_CONDITION_WAIT_MS,
    });
    await expect(home.getByRole("button", { name: /^Show (All|Fewer)/ })).toHaveCount(0);
    await expect(home.locator(".campaign-home-banner")).toHaveCount(0);

    // Every card has the same fixed height, and overflowing lists scroll inside the card body.
    const tasksBody = home
      .getByRole("region", { name: "Tasks", exact: true })
      .locator(".campaign-home-card-body");
    const statsBody = home
      .getByRole("region", { name: "Stats", exact: true })
      .locator(".campaign-home-card-body");
    expect(await tasksBody.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
    expect(await statsBody.evaluate((node) => node.scrollHeight <= node.clientHeight)).toBe(true);

    // A long name stays on one line, is cut off, and is whole in its title; nothing is pushed.
    for (const name of [agentName, taskName]) {
      const label = home.getByRole("button", { name, exact: true });
      await expect(label).toHaveAttribute("title", name);
      // An agent's name is cut off in its own box inside the button (so the spotlight crosses
      // only what shows); a task's name is cut off by the button itself. Measure the box that
      // holds the text, and that it and the button stay inside the row.
      const shape = await label.evaluate((node) => {
        const text = node.querySelector<HTMLElement>(".campaign-home-name") ?? node;
        const right = (each: Element) => each.getBoundingClientRect().right;
        const row = node.parentElement as HTMLElement;
        return {
          cut: text.scrollWidth > text.clientWidth,
          lines: Math.round(
            text.clientHeight / Number.parseFloat(getComputedStyle(text).lineHeight),
          ),
          ellipsis: getComputedStyle(text).textOverflow,
          inside: right(text) <= right(node) + 1 && right(node) <= right(row) + 1,
        };
      });
      expect(shape, name).toMatchObject({ cut: true, ellipsis: "ellipsis", inside: true });
      expect(shape.lines, name).toBeLessThanOrEqual(2);
    }
    expect(await home.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    const long = info.outputPath("13-home-long.png");
    await page.screenshot({ path: long });
    await info.attach("13-home-long", { path: long, contentType: "image/png" });

    // The columns share rows: the left column runs longer, yet each pair of titles lines up.
    const titleTop = (name: string) =>
      home
        .getByRole("heading", { name, exact: true })
        .evaluate((node) => Math.round(node.getBoundingClientRect().top));
    // In reading order: the left column, then the right, where Rules leads (A-011).
    const tops = () =>
      Promise.all(
        ["Agents", "Tasks", "Rules", "Pull Requests", "Stats"].map((name) => titleTop(name)),
      );
    // The Sidecar at its widest leaves the chat its smallest share, room for both columns.
    await page.getByRole("separator", { name: "Resize chat and sidecar", exact: true }).focus();
    await page.keyboard.press("Home");
    await expect
      .poll(async () => Math.round((await sidecar.boundingBox())?.width ?? 0))
      .toBeGreaterThan(700);
    const [agentsTop, tasksTop, rulesTop, pullsTop, statsTop] = await tops();
    expect(rulesTop).toBe(agentsTop);
    expect(pullsTop).toBe(tasksTop);
    expect(statsTop).toBeGreaterThan(pullsTop ?? 0);
    // Narrow, the columns stack in reading order.
    const viewport = page.viewportSize();
    await page.setViewportSize({ width: 480, height: viewport?.height ?? 800 });
    await expect
      .poll(async () => {
        const narrow = await tops();
        return narrow.every((top, at) => at === 0 || top > (narrow[at - 1] ?? top));
      })
      .toBe(true);
    if (viewport) await page.setViewportSize(viewport);

    // Tab walks the rows in order across the fixed-height cards without Show All.
    await sidecar.getByRole("tab", { name: /Campaign Home/ }).focus();
    const focused = () =>
      page.evaluate(() => {
        const node = document.activeElement as HTMLElement | null;
        return node?.tagName === "BUTTON" && node.closest(".campaign-home")
          ? (node.textContent ?? "")
          : "";
      });
    const walked: string[] = [];
    for (let presses = 0; presses < 30 && walked.at(-1) !== "Task 6"; presses++) {
      await page.keyboard.press("Tab");
      const text = await focused();
      if (text) walked.push(text);
    }
    // The task under way comes before the open ones, and tabbing to the bottom scrolls Tasks.
    expect(walked.slice(0, 4)).toEqual(["Work Owner", agentName, "Write the export", taskName]);
    expect(walked.at(-1)).toBe("Task 6");
    expect(walked).toHaveLength(9);
    expect(await tasksBody.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    const focus = info.outputPath("13b-home-focus.png");
    await page.screenshot({ path: focus });
    await info.attach("13b-home-focus", { path: focus, contentType: "image/png" });

    // Enter on a task's row opens it as a tab over the Work Owner's chat.
    const row = await focused();
    await page.keyboard.press("Enter");
    const panel = page.getByRole("region", { name: `Document: ${row}`, exact: true });
    await expect(panel.getByLabel("Title")).toHaveValue(row);
    await expect(home).toBeHidden();
  } finally {
    await fixture.close();
  }
});

test("browser: an assistant in a campaign checks by itself and its finding becomes a task", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser, ["--session-info", "--campaign", "--restore"]);
  try {
    const repo = join(fixture.directory, "shop");
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    commitFixture(repo);
    const { page } = await fixture.open();
    const shot = async (name: string) => {
      const path = info.outputPath(`${name}.png`);
      await page.screenshot({ path });
      await info.attach(name, { path, contentType: "image/png" });
    };
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "shop");
    const section = await openCampaigns(page);
    const row = (name: string | RegExp) => section.getByRole("button", { name });
    await page.getByRole("button", { name: "Create Campaign", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create Campaign" });
    await dialog.getByLabel("What do you want to do?").fill("Export orders as CSV");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(row(/^Orders export/)).toBeVisible();

    // A name, instructions and a goal make one, and its chat opens.
    const listed = section.getByRole("group", { name: "Assistants", exact: true });
    // A new campaign has its Orchestrator, first among the assistants (after the section's own
    // fold button and its +).
    await expect(listed.getByRole("button").nth(2)).toHaveAccessibleName(/^Orchestrator/);
    await shot("0-orchestrator");
    await row("New Assistant").click();
    const editor = page.getByRole("dialog", { name: "Add Assistant" });
    const add = editor.getByRole("button", { name: "Add", exact: true });
    await editor.getByLabel("Name", { exact: true }).fill("Bug Tracker");
    await editor.getByLabel("Special instructions").fill("Watch the bug reports.");
    await expect(add).toBeDisabled();
    await editor.getByLabel("Goal", { exact: true }).fill("No bug report waits a day");
    await expect(
      editor.getByLabel("Check in as soon as the assistant is added", { exact: true }),
    ).toBeChecked();
    await shot("1-add-assistant");
    await add.click();
    await expect(editor).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Bug Tracker", exact: true, level: 2 }),
    ).toBeVisible();
    // The name shows once, with the check-in's timer beside it.
    await expect(page.getByRole("heading", { name: "Bug Tracker", level: 1 })).toHaveClass(
      "sr-only",
    );
    await expect(page.locator(".campaign-heading .chat-timer-button")).toBeVisible();
    // Listed after the Orchestrator; Edit and Archive are in its chat's header.
    await expect(listed.getByRole("button").nth(3)).toHaveAccessibleName(/^Bug Tracker/);
    await shot("a-assistants");
    await expect(row(/^Bug Tracker/)).toHaveAttribute("aria-current", "true");
    // It shows in its campaign only.
    await expect(page.getByRole("button", { name: /^Bug Tracker/ })).toHaveCount(1);

    // It checks in at once, and again when the person asks, though nothing changed.
    const checked = page.getByText("I checked the bug reports.", { exact: true });
    await expect(checked).toHaveCount(1, { timeout: PROCESS_CONDITION_WAIT_MS });
    await page.locator(".campaign-heading .chat-timer-button").click();
    const timers = page.getByRole("dialog", { name: "Timers" });
    await timers.getByRole("button", { name: "Actions for Check-in" }).click();
    // The dialog of one timer does not cut its menu off.
    await expect(page.getByRole("menuitem", { name: "End", exact: true })).toBeInViewport({
      ratio: 1,
    });
    await shot("2-run-now");
    await page.getByRole("menuitem", { name: "Run Now", exact: true }).click();
    await page.getByRole("button", { name: "Close Timers" }).click();
    await expect(checked).toHaveCount(2, { timeout: PROCESS_CONDITION_WAIT_MS });

    // A run of its own schedule reports to the Work Owner, which makes a task.
    await page.getByRole("textbox", { name: "Message", exact: true }).fill("Look in ten seconds");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("I told the Work Owner about one bug.")).toBeVisible({
      timeout: 2 * PROCESS_CONDITION_WAIT_MS,
    });
    await expect(row(/^Quote names with a comma/)).toBeVisible({
      timeout: PROCESS_CONDITION_WAIT_MS,
    });
    await expect(page.getByText("The Work Owner has it.")).toBeVisible({
      timeout: PROCESS_CONDITION_WAIT_MS,
    });
    await shot("3-reported");

    // Archived in the campaign, it leaves the card; Settings, Archive restores it.
    await page.getByRole("button", { name: "Actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "Archive custom assistant?" });
    await confirm.getByRole("button", { name: "Archive assistant", exact: true }).click();
    await expect(row(/^Archived/)).toHaveCount(0);
    await expect(row(/^Bug Tracker/)).toHaveCount(0);
    await restoreFromArchive(page, "Bug Tracker");
    await row(/^Bug Tracker/).click();
    await expect(page.getByText("The Work Owner has it.")).toBeVisible();
  } finally {
    await fixture.close();
  }
});

test("browser: a side chat is made with +, worked in, renamed, listed on Home, archived and deleted", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser, ["--session-info", "--campaign", "--restore"]);
  try {
    const repo = join(fixture.directory, "shop");
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    commitFixture(repo);
    // Exercise the accordion with independent light and dark palettes.
    const { page } = await fixture.open({
      prepare: async (context) => {
        await context.addInitScript(() => {
          localStorage.setItem("code60.palette.v1.light", "sunday-times");
          localStorage.setItem("code60.palette.v1.dark", "midnight");
        });
      },
    });
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "shop");
    const section = await openCampaigns(page);
    const row = (name: string | RegExp) => section.getByRole("button", { name });
    await page.getByRole("button", { name: "Create Campaign", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create Campaign" });
    await dialog.getByLabel("What do you want to do?").fill("Export orders as CSV");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(row(/^Orders export/)).toBeVisible();
    const card = section.locator("article.campaign-card");
    const sides = section.getByRole("group", { name: "Side Chats", exact: true });
    const sideRows = sides.locator(".campaign-agent .campaign-row");
    const label = card.locator(".campaign-section-label", { hasText: "Side Chats" });
    // Sets every spotlight to one moment of its sweep, so a still picture shows the band.
    const sweepTo = (time: number | null) =>
      page.evaluate((at) => {
        for (const animation of document.getAnimations()) {
          if ((animation as CSSAnimation).animationName !== "label-spotlight") continue;
          if (at === null) animation.play();
          else {
            animation.pause();
            animation.currentTime = at;
          }
        }
      }, time);
    /** The campaign's card in Light and Dark. */
    const shots = async (name: string) => {
      await page.mouse.move(0, 0);
      await sweepTo(650);
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
        await expect(card).toHaveCSS(
          "background-color",
          colorScheme === "light" ? "rgb(238, 236, 226)" : "rgb(9, 19, 41)",
        );
        await expect(label).toHaveCSS(
          "color",
          colorScheme === "light" ? "rgb(35, 37, 34)" : "rgb(202, 214, 239)",
        );
        const path = info.outputPath(`side-chats-${name}-${colorScheme}.png`);
        await card.screenshot({ path });
        await info.attach(`${name}-${colorScheme}`, { path, contentType: "image/png" });
      }
      await page.emulateMedia({ colorScheme: "light" });
      await sweepTo(null);
    };

    // With no side chat, the section shows its heading and its + only, right below Main Chat.
    await expect(card.locator(".campaign-section-label")).toHaveText([
      "Chat",
      "Side Chats",
      "Assistants",
      "Pull Requests",
      "Tasks",
    ]);
    await expect(sides.getByRole("button", { name: "New Side Chat", exact: true })).toBeVisible();
    await expect(sideRows).toHaveCount(0);
    await shots("empty");

    // The + makes one at once, with no form, and shows its chat, named by its handle.
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    await sides.getByRole("button", { name: "New Side Chat", exact: true }).click();
    await expect(sideRows).toHaveCount(1);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(sideRows.first()).toHaveAttribute("aria-current", "true");
    const first = (await sideRows.first().locator(".campaign-row-name").textContent()) ?? "";
    expect(first).toMatch(/^[a-z]+(-[a-z]+)+$/);
    await expect(page.getByRole("heading", { name: first, exact: true, level: 2 })).toBeVisible();
    await expect(message).toBeVisible();
    // It is not an assistant.
    await expect(
      section.getByRole("group", { name: "Assistants", exact: true }).getByText(first),
    ).toHaveCount(0);

    // A second one works; its name carries the spotlight, the idle one's does not.
    await sides.getByRole("button", { name: "New Side Chat", exact: true }).click();
    await expect(sideRows).toHaveCount(2);
    // The new one's chat is shown once the page has opened it.
    const current = sides.locator('.campaign-row[aria-current="true"] .campaign-row-name');
    await expect(current).toHaveCount(1);
    await expect(current).not.toHaveText(first);
    const second = (await current.textContent()) ?? "";
    await expect(page.getByRole("heading", { name: second, exact: true, level: 2 })).toBeVisible();

    // Rename gives it the person's title, which its row and heading then show. The title rules
    // never replace it, so it keeps the name after its first exchange.
    await page.getByRole("button", { name: "Actions", exact: true }).click();
    await expect(page.getByRole("menuitem")).toHaveText(["Rename", "Archive", "Delete"]);
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
    const rename = page.getByRole("dialog", { name: "Rename Side Chat" });
    await expect(rename.getByLabel("Title", { exact: true })).toHaveValue(second);
    await rename.getByLabel("Title", { exact: true }).fill("Login fix");
    await rename.getByRole("button", { name: "Rename", exact: true }).click();
    await expect(rename).toHaveCount(0);
    await expect(sides.locator(".campaign-row", { hasText: "Login fix" })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Login fix", exact: true, level: 2 }),
    ).toBeVisible();
    await message.fill("Work until I stop you");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toBeVisible();
    const working = sides.locator(".campaign-row", { hasText: "Login fix" });
    const idle = sides.locator(".campaign-row", { hasText: first });
    await expect(working.locator(".campaign-row-name")).toHaveAttribute("data-spotlight", "own");
    // The band really moves on it, and nothing moves on the idle one.
    const animation = (target: Locator) =>
      target.locator(".campaign-row-name").evaluate((node) => getComputedStyle(node).animationName);
    await expect.poll(() => animation(working)).toBe("label-spotlight");
    expect(await animation(idle)).toBe("none");
    await expect(idle.locator(".campaign-row-name")).not.toHaveAttribute("data-spotlight", /./);
    await expect(working.locator(".agent-working-slot")).toHaveCount(0);
    await expect(label).not.toHaveAttribute("data-spotlight", /./);
    await shots("working-and-idle");
    // Folded, the section's label shows the work it hides; open again, the row shows it.
    await idle.click();
    await sides.getByRole("button", { name: "Side Chats", exact: true }).click();
    await expect(working).toHaveCount(0);
    await expect(label).toHaveAttribute("data-spotlight", "inherited");
    await sides.getByRole("button", { name: "Side Chats", exact: true }).click();
    await expect(label).not.toHaveAttribute("data-spotlight", /./);
    await working.click();
    await stop.click();
    await expect(stop).toHaveCount(0);
    await expect(working.locator(".campaign-row-name")).not.toHaveAttribute("data-spotlight", /./);

    // Campaign Home lists both under Agents, and a row there opens its chat.
    await row("Main Chat").click();
    const agents = page.locator(".campaign-home-section", {
      has: page.getByRole("heading", { name: "Agents", exact: true }),
    });
    await expect(agents.getByRole("button", { name: "Login fix", exact: true })).toBeVisible();
    await expect(agents.getByRole("button", { name: first, exact: true })).toBeVisible();
    await agents.getByRole("button", { name: "Login fix", exact: true }).click();
    const loginModal = page.getByRole("dialog", { name: "Login fix", exact: true });
    await expect(loginModal).toBeVisible();
    await loginModal.getByRole("button", { name: "Open in full Chat", exact: true }).click();
    await expect(loginModal).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Login fix", exact: true, level: 2 }),
    ).toBeVisible();

    // Archived after the person confirms, it leaves the section; Settings, Archive lists it.
    await page.getByRole("button", { name: "Actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
    const archive = page.getByRole("dialog", { name: "Archive side chat?" });
    await archive.getByRole("button", { name: "Archive side chat", exact: true }).click();
    await expect(sides.locator(".campaign-row", { hasText: "Login fix" })).toHaveCount(0);
    await expect(sideRows).toHaveCount(1);

    // Deleted after the person confirms, the other one is gone too, and the section stays.
    await idle.click();
    await page.getByRole("button", { name: "Actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    const remove = page.getByRole("dialog", { name: "Delete side chat?" });
    await remove.getByRole("button", { name: "Delete side chat", exact: true }).click();
    await expect(sideRows).toHaveCount(0);
    await expect(sides.getByRole("button", { name: "New Side Chat", exact: true })).toBeVisible();

    await openSettingsPage(page, "Archive");
    const listed = page.locator("section.archive-page");
    await expect(listed.getByText("Login fix", { exact: true })).toBeVisible();
    await expect(listed.getByText("Side chat", { exact: true })).toBeVisible();
    await expect(listed.getByText(first, { exact: true })).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});

test("browser: a campaign's Work Owner and assistant browse the project and the campaign's workspace", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser, [
    "--session-info",
    "--campaign",
    "--restore",
    "--relay",
  ]);
  try {
    const repo = join(fixture.directory, "shop");
    await mkdir(join(repo, "src"), { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    await writeFile(join(repo, "repo-only.txt"), "PROJECT");
    execFileSync("git", ["add", "repo-only.txt"], { cwd: repo });
    commitFixture(repo);
    await writeFile(join(repo, "README.md"), "# Shop\n");
    await writeFile(join(repo, "src", "orders.ts"), "export const orders = [];\n");
    const { page } = await fixture.open();
    const shot = async (name: string) => {
      const path = info.outputPath(`${name}.png`);
      await page.screenshot({ path });
      await info.attach(name, { path, contentType: "image/png" });
    };
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "shop");
    const section = await openCampaigns(page);
    const row = (name: string | RegExp) => section.getByRole("button", { name });
    await page.getByRole("button", { name: "Create Campaign", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create Campaign" });
    await dialog.getByLabel("What do you want to do?").fill("Export orders as CSV");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(row(/^Orders export/)).toBeVisible();
    // A file the person keeps out of sight, beside the campaign's own.
    const workspace = execFileSync(
      "find",
      [fixture.directory, "-path", "*Campaigns*", "-type", "f", "-name", "campaign.md"],
      { encoding: "utf8" },
    )
      .trim()
      .replace(/\/campaign\.md$/, "");
    await writeFile(join(workspace, "workspace-only.txt"), "CAMPAIGN");
    await writeFile(join(workspace, ".draft.md"), "Not yet\n");
    await writeFile(join(workspace, "report.html"), "<h1>Orders this week</h1>");

    const sidecar = page.locator("#chat-sidecar");
    const explorer = page.getByRole("region", { name: "File Explorer", exact: true });
    const workspaceTree = sidecar.locator('section.files-page[aria-label="Workspace"]:visible');
    const tabs = filesRow(page).getByRole("tab");
    const tab = (name: string) => filesRow(page).getByRole("tab", { name, exact: true });
    const close = (name: string) =>
      filesRow(page)
        .getByRole("button", { name: `Close ${name}`, exact: true })
        .click();
    const repoTab = tab("Files: Repo");
    const workspaceTab = tab("Files: Workspace");
    const request = async (name: string) => {
      await sidecar.getByRole("button", { name: "Open sidecar tab", exact: true }).click();
      for (const label of ["File Explorer", "Workspace"]) {
        await expect(page.getByRole("menuitem", { name: label, exact: true })).toBeVisible();
      }
      await page.getByRole("menuitem", { name, exact: true }).click();
    };
    const pair = async (first: string[], selected: "repo" | "workspace") => {
      await expect(tabs).toHaveText([...first, "Files: Repo", "Files: Workspace"]);
      await expect(repoTab).toHaveAttribute("aria-selected", String(selected === "repo"));
      await expect(workspaceTab).toHaveAttribute("aria-selected", String(selected === "workspace"));
      await expect(filesRow(page).getByRole("tab", { selected: true })).toHaveCount(1);
    };
    const readTree = async (root: "repo" | "workspace") => {
      const project = root === "repo";
      const name = project ? "repo-only.txt" : "workspace-only.txt";
      const tree = sidecar.getByRole("tree", {
        name: project ? "Project files" : "Workspace files",
      });
      const entry = tree.getByRole("treeitem", { name, exact: true });
      await expect(entry).toBeVisible();
      await expect(sidecar.getByRole("tree")).toHaveCount(1);
      await expect(
        tree.getByRole("treeitem", {
          name: project ? "workspace-only.txt" : "repo-only.txt",
          exact: true,
        }),
      ).toHaveCount(0);
      await expect(
        tree.getByRole("treeitem", {
          name: /^(runs|_blobs|run\.json|events\.jsonl|assistant-private\.txt)$/,
        }),
      ).toHaveCount(0);
      await entry.press("Enter");
      await expect(tab(name)).toHaveAttribute("aria-selected", "true");
      await expect(tab(name)).toHaveText(name);
      await expect(sidecar.locator(".file-preview-editor:visible .view-lines")).toHaveText(
        project ? "PROJECT" : "CAMPAIGN",
      );
      await close(name);
      await (project ? repoTab : workspaceTab).click();
    };
    const projectFiles = async (first: string[], screenshot: string) => {
      await expect(tabs).toHaveText(first);
      await showExplorer(page);
      await pair(first, "repo");
      for (const [label, title] of [
        ["Files: Repo", "File Explorer"],
        ["Files: Workspace", "Workspace"],
      ] as const) {
        await expect(tab(label)).toHaveText(label);
        await expect(
          filesRow(page).getByRole("button", { name: `Close ${label}`, exact: true }),
        ).toBeVisible();
        await tab(label).hover();
        await expect(tab(label)).toHaveAttribute(
          "title",
          `${title} (Delete to close; Alt+Left/Right to reorder)`,
        );
      }
      const tree = explorer.getByRole("tree", { name: "Project files" });
      await expect(tree.getByRole("treeitem", { name: "README.md", exact: true })).toBeVisible();
      await expect(tree.getByRole("treeitem", { name: "src", exact: true })).toBeVisible();
      // The project, never a private orchestration folder.
      await expect(explorer.getByText("Project: shop", { exact: true })).toBeVisible();
      await expect(tree.getByRole("treeitem", { name: "_blobs" })).toHaveCount(0);
      await expect(tree.getByRole("treeitem", { name: "runs" })).toHaveCount(0);
      // Its rows offer Open, as the Work Owner's do.
      const menu = page.locator(".tree-open-menu");
      await tree
        .getByRole("treeitem", { name: "README.md", exact: true })
        .locator(".cds--tree-node__label")
        .first()
        .click({ button: "right" });
      await expect(menu.getByRole("menuitem", { name: "Open", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      // As the Work Owner's: no note of a Relay target chosen by hand.
      await expect(sidecar.getByRole("note", { name: "File target" })).toHaveCount(0);
      await readTree("repo");
      await shot(screenshot);
      await workspaceTab.click();
      await pair(first, "workspace");
      await readTree("workspace");
    };
    const workspaceFirst = async (first: string[]) => {
      await close("Files: Workspace");
      await close("Files: Repo");
      await expect(tabs).toHaveText(first);
      await request("Workspace");
      await pair(first, "workspace");
      await readTree("workspace");
      await repoTab.click();
      await pair(first, "repo");
      await readTree("repo");
      await workspaceTab.click();
      await pair(first, "workspace");
    };
    const lifecycle = async (other: string) => {
      const ids = () =>
        tabs.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-sidecar-tab")));
      const initial = await ids();
      expect(new Set(initial).size).toBe(3);
      expect(initial).not.toContain(null);
      for (const [choice, root] of [
        ["File Explorer", "repo"],
        ["Workspace", "workspace"],
      ] as const) {
        for (let attempt = 0; attempt < 2; attempt++) {
          await request(choice);
          await pair([other], root);
          expect(await ids()).toEqual(initial);
        }
      }
      for (const [missing, survivor, choice, restore, root] of [
        ["Files: Workspace", "Files: Repo", "File Explorer", "Workspace", "workspace"],
        ["Files: Repo", "Files: Workspace", "Workspace", "File Explorer", "repo"],
      ] as const) {
        const kept = await tab(survivor).getAttribute("data-sidecar-tab");
        await close(missing);
        await tab(other).click();
        await request(choice);
        await expect(tabs).toHaveText([other, survivor]);
        await expect(tab(survivor)).toHaveAttribute("aria-selected", "true");
        await request(restore);
        await pair([other], root);
        expect(await tab(survivor).getAttribute("data-sidecar-tab")).toBe(kept);
        expect(await tab(other).getAttribute("data-sidecar-tab")).toBe(initial[0]);
        await readTree(root);
      }
    };
    const showWorkspace = async () => {
      await workspaceTab.click();
      await expect(workspaceTab).toHaveAttribute("aria-selected", "true");
      const tree = workspaceTree.getByRole("tree", { name: "Workspace files" });
      await expect(tree.getByRole("treeitem", { name: "campaign.md", exact: true })).toBeVisible();
      await expect(tree.getByRole("treeitem", { name: "inbox", exact: true })).toBeVisible();
      // Tasks have their own tab; hidden files wait for Show hidden files.
      await expect(tree.getByRole("treeitem", { name: "tasks", exact: true })).toHaveCount(0);
      await expect(tree.getByRole("treeitem", { name: ".draft.md", exact: true })).toHaveCount(0);
      return tree;
    };

    // The Work Owner browses the project, and its campaign's workspace beside it, after the
    // Campaign Home tab its chat opened with.
    await projectFiles(["Campaign Home"], "owner-file-explorer");
    await workspaceFirst(["Campaign Home"]);
    await lifecycle("Campaign Home");
    let tree = await showWorkspace();
    await expect(workspaceTree.getByText(/^Workspace: /)).toBeVisible();
    await shot("owner-workspace");
    await workspaceTree.getByRole("button", { name: "Workspace settings", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "Workspace settings" });
    await settings.getByText("Show hidden files", { exact: true }).click();
    await settings.getByRole("button", { name: "Done", exact: true }).click();
    await expect(tree.getByRole("treeitem", { name: ".draft.md", exact: true })).toBeVisible();
    // Its row offers Open; Enter opens the file as a tab with its preview, as in the Explorer.
    const item = tree.getByRole("treeitem", { name: "campaign.md", exact: true });
    const menu = page.locator(".tree-open-menu");
    await item.locator(".cds--tree-node__label").first().click({ button: "right" });
    await expect(menu.getByRole("menuitem", { name: "Open", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await item.locator(".cds--tree-node__label").first().click();
    await page.keyboard.press("Enter");
    await expect(
      filesRow(page).getByRole("tab", { name: "campaign.md", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    const preview = sidecar.getByRole("complementary", { name: "File preview" });
    await expect(preview.getByText("campaign.md", { exact: true })).toBeVisible();
    await expect(preview.locator(".monaco-editor")).toBeVisible();
    // An HTML file of the workspace shows as a page.
    await workspaceTab.click();
    await tree.getByRole("treeitem", { name: "report.html", exact: true }).press("Enter");
    await expect(
      preview.frameLocator("iframe").getByRole("heading", { name: "Orders this week" }),
    ).toBeVisible();
    await shot("owner-workspace-html");

    // An assistant added to the campaign does the same.
    await row("New Assistant").click();
    const editor = page.getByRole("dialog", { name: "Add Assistant" });
    await editor.getByLabel("Name", { exact: true }).fill("Bug Tracker");
    await editor.getByLabel("Special instructions").fill("Watch the bug reports.");
    await editor.getByLabel("Goal", { exact: true }).fill("No bug report waits a day");
    await editor.getByRole("button", { name: "Add", exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Bug Tracker", exact: true, level: 2 }),
    ).toBeVisible();
    const privateRoot = await page.evaluate(
      async () =>
        (await window.code60.snapshot()).chats.find(
          (chat) => chat.kind === "relay" && chat.title === "Bug Tracker",
        )?.directory,
    );
    if (!privateRoot || !resolve(privateRoot).startsWith(fixture.directory + sep))
      throw new Error("Missing fixture assistant folder");
    await writeFile(join(privateRoot, "assistant-private.txt"), "PRIVATE");
    for (const name of ["File Explorer", "Workspace"]) {
      await expect(
        sidecar.locator(".chat-sidecar-new-tab:visible").getByRole("button", { name, exact: true }),
      ).toBeVisible();
    }
    await sidecar.getByRole("button", { name: "Subagents", exact: true }).click();
    await projectFiles(["Subagents"], "assistant-file-explorer");
    await workspaceFirst(["Subagents"]);
    await lifecycle("Subagents");
    tree = await showWorkspace();
    await shot("assistant-workspace");
    await tree.getByRole("treeitem", { name: "inbox", exact: true }).click();
    await expect(tree.getByRole("treeitem", { name: "inbox", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    const repoAlone = async () => {
      const choices = sidecar.locator(".chat-sidecar-new-tab:visible");
      await expect(
        choices.getByRole("button", { name: "File Explorer", exact: true }),
      ).toBeVisible();
      await expect(choices.getByRole("button", { name: "Workspace", exact: true })).toHaveCount(0);
      await showExplorer(page);
      await expect(tabs).toHaveText(["Files: Repo"]);
      await expect(
        filesRow(page).getByRole("button", { name: "Close Files: Repo", exact: true }),
      ).toBeVisible();
      await repoTab.hover();
      await expect(repoTab).toHaveAttribute(
        "title",
        "File Explorer (Delete to close; Alt+Left/Right to reorder)",
      );
      await sidecar.getByRole("button", { name: "Open sidecar tab", exact: true }).click();
      await expect(
        page.getByRole("menuitem", { name: "File Explorer", exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Workspace", exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await readTree("repo");
      await expect(tabs).toHaveText(["Files: Repo"]);
    };
    await newProjectSession(page, "shop");
    await repoAlone();
    const composer = page
      .locator(".orchestration-chat-page:visible")
      .getByRole("textbox", { name: "Message" });
    await composer.fill(
      "Relay target: " +
        JSON.stringify({
          label: "Shop worker",
          prompt: JSON.stringify([{ message: "Shop worker ready." }]),
        }),
    );
    await composer.press("Enter");
    await expect(
      page.locator(".orchestration-chat-page:visible").getByText(/^Dispatched /),
    ).toBeVisible();
    await openSubagentFromSidecar(page, "Shop worker");
    await expect(page.locator(".worker-chat-page:visible")).toBeVisible();
    await repoAlone();

    await openCampaigns(page);
    await row(/^Bug Tracker/).click();
    await expect(row(/^Bug Tracker/)).toHaveAttribute("aria-current", "true");
    await workspaceFirst(["Subagents"]);
  } finally {
    await fixture.close();
  }
});

test("browser: a mounted workspace loses its source and reopens after recovery", async ({
  browser,
}, info) => {
  const { build } = await import("vite");
  const directory = info.outputPath("panel");
  await build({
    configFile: false,
    define: { "process.env.NODE_ENV": JSON.stringify("development") },
    logLevel: "error",
    build: {
      outDir: directory,
      assetsInlineLimit: 0,
      lib: {
        entry: resolve("test/fixtures/sidecar-workspace.tsx"),
        formats: ["es"],
        fileName: () => "fixture.js",
        cssFileName: "fixture",
      },
    },
  });
  await writeFile(
    join(directory, "index.html"),
    '<!doctype html><html class="carbon-app"><link rel="stylesheet" href="./fixture.css"><div id="root" class="chat-sidecar" style="height:100vh"></div><script type="module" src="./fixture.js"></script>',
  );
  const app = await fixturePage(browser, directory);
  try {
    const { page } = app;
    const panel = page.locator("#chat-file-panel");
    const workspace = page.getByRole("tab", { name: "Files: Workspace", exact: true });
    const repo = page.getByRole("tab", { name: "Files: Repo", exact: true });
    const file = (name: string) => panel.getByRole("treeitem", { name, exact: true });
    const preview = panel.locator(".file-preview-editor:visible .view-lines");
    await expect(workspace).toHaveAttribute("aria-selected", "true");
    await expect(file("workspace-only.txt")).toBeVisible();
    const mountedTab = await workspace.evaluateHandle((node) => node);
    const mountedPanel = await panel.evaluateHandle((node) => node);
    await page.getByRole("button", { name: "Remove source" }).click();
    const unavailable = "This campaign's workspace is not available now.";
    await expect(panel.getByRole("status")).toHaveText(unavailable);
    await expect(panel).toHaveText(unavailable);
    await expect(panel.getByRole("tree", { includeHidden: true })).toHaveCount(0);
    await expect(workspace).toHaveText("Files: Workspace");
    await expect(workspace).toHaveAttribute("aria-selected", "true");
    expect(await workspace.evaluate((node, before) => node === before, mountedTab)).toBe(true);
    expect(await panel.evaluate((node, before) => node === before, mountedPanel)).toBe(true);

    await repo.click();
    await expect(repo).toHaveAttribute("aria-selected", "true");
    await expect(file("workspace-only.txt")).toHaveCount(0);
    await file("repo-only.txt").press("Enter");
    await expect(preview).toHaveText("PROJECT");
    await page.getByRole("button", { name: "Close repo-only.txt", exact: true }).click();
    await repo.click();
    await expect(file("repo-only.txt")).toBeVisible();
    await page.getByRole("button", { name: "Restore source" }).click();
    await page.getByRole("button", { name: "Close Files: Workspace", exact: true }).click();
    await expect(workspace).toHaveCount(0);
    await page.getByRole("button", { name: "Open sidecar tab", exact: true }).click();
    const reopen = page.getByRole("menuitem", { name: "Workspace", exact: true });
    await expect(reopen).toBeVisible();
    await reopen.click();
    await expect(workspace).toHaveAttribute("aria-selected", "true");
    await expect(panel.getByRole("tree", { name: "Workspace files" })).toBeVisible();
    await expect(file("workspace-only.txt")).toBeVisible();
    await expect(file("repo-only.txt")).toHaveCount(0);
    await file("workspace-only.txt").press("Enter");
    await expect(preview).toHaveText("CAMPAIGN");
  } finally {
    await app.close();
  }
});

test("browser: Campaign Home opens as a Sidecar tab, by the person and by the campaign's agent", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser, ["--session-info", "--campaign", "--restore"]);
  try {
    const repo = join(fixture.directory, "shop");
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    commitFixture(repo);
    const { page } = await fixture.open();
    const shot = async (name: string) => {
      const path = info.outputPath(`${name}.png`);
      await page.screenshot({ path });
      await info.attach(name, { path, contentType: "image/png" });
    };
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "shop");
    const sidecar = page.locator("#chat-sidecar");
    const toggle = page.locator("#header-sidecar-toggle");
    const choices = sidecar.locator(".chat-sidecar-choice:visible");
    const tabs = () => filesRow(page).getByRole("tab");
    const open = async () => {
      if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
      await expect(sidecar).toBeVisible();
    };

    // 2.3: ordinary Relay, which belongs to no campaign is offered no Campaign Home.
    await openChat(page);
    await open();
    // The outgoing project can offer the same choices while Relay is taking over.
    const relayPanel = sidecar.locator("#relay-panel");
    await expect(relayPanel).toBeVisible();
    await expect(choices).toHaveText([
      "File Explorer",
      "Terminal",
      "Changes",
      "Memory Recall",
      "Subagents",
    ]);
    // The person gives it an Explorer tab, then hides the Sidecar.
    await relayPanel.getByRole("button", { name: "File Explorer", exact: true }).click();
    await expect(tabs()).toHaveText(["Explorer"]);
    await toggle.click();
    await expect(sidecar).toBeHidden();
    // Keep Relay's tab so the campaign's Work Owner opens beside it in a preview tab.
    await page
      .getByRole("tablist", { name: "Open tabs", exact: true })
      .filter({ visible: true })
      .getByRole("tab")
      .first()
      .dblclick();

    const section = await openCampaigns(page);
    await page.getByRole("button", { name: "Create Campaign", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create Campaign" });
    await dialog.getByLabel("What do you want to do?").fill("Export orders as CSV");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(
      page
        .locator(".orchestration-chat-page:visible")
        .getByRole("region", { name: "Question from the Work Owner" }),
    ).toBeVisible();
    const chat = () => page.locator(".orchestration-chat-page:visible");
    const composer = () => chat().getByRole("textbox", { name: "Message", exact: true });

    // Opening the Work Owner's chat (here, as the campaign is created) opened the Sidecar with
    // Campaign Home in it, selected, the first time.
    await expect(sidecar).toBeVisible();
    await expect(tabs()).toHaveText(["Campaign Home"]);
    await expect(tabs()).toHaveAttribute("aria-selected", "true");
    const home = sidecar.getByRole("region", { name: "Orders export home", exact: true });
    await expect(home).toBeVisible();
    for (const name of ["Agents", "Tasks", "Pull Requests", "Stats", "Rules"])
      await expect(home.getByRole("region", { name, exact: true })).toBeVisible();
    // The chat stays on show beside it.
    await expect(composer()).toBeVisible();
    // 5.6: narrower than two columns need, the sections show in one column.
    const columns = home.locator(".campaign-home-column");
    await expect(columns).toHaveCount(2);
    const boxes = await columns.evaluateAll((all) =>
      all.map((each) => each.getBoundingClientRect()).map(({ left, top }) => ({ left, top })),
    );
    expect(boxes[0]?.left).toBe(boxes[1]?.left);
    expect(boxes[1]?.top).toBeGreaterThan(boxes[0]?.top ?? 0);
    await shot("1-sidecar-home");

    // 5.5: Relay's Sidecar is as the person left it, hidden with its Explorer tab;
    // only the Work Owner's chat got its own.
    const chatTabs = page
      .getByRole("tablist", { name: "Open tabs", exact: true })
      .filter({ visible: true })
      .getByRole("tab");
    const ownerAt = await chatTabs.evaluateAll((all) =>
      all.findIndex((tab) => tab.getAttribute("aria-selected") === "true"),
    );
    const otherAt = ownerAt === 0 ? 1 : 0;
    await chatTabs.nth(otherAt).click();
    await expect(chatTabs.nth(otherAt)).toHaveAttribute("aria-selected", "true");
    await expect(sidecar).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await chatTabs.nth(ownerAt).click();
    await expect(sidecar).toBeVisible();
    await expect(tabs()).toHaveText(["Campaign Home"]);
    // A tab opened there keeps the Sidecar to that chat: Relay's stays hidden.
    await sidecar.getByRole("button", { name: "Open sidecar tab", exact: true }).click();
    await page.getByRole("menuitem", { name: "File Explorer", exact: true }).click();
    await expect(tabs()).toHaveText(["Campaign Home", "Files: Repo", "Files: Workspace"]);
    await chatTabs.nth(otherAt).click();
    await expect(chatTabs.nth(otherAt)).toHaveAttribute("aria-selected", "true");
    await expect(sidecar).toBeHidden();
    await chatTabs.nth(ownerAt).click();
    await expect(sidecar).toBeVisible();
    // Shown in Relay by the person, it is a plain toggle: the Explorer tab is there.
    await chatTabs.nth(otherAt).click();
    await toggle.click();
    await expect(sidecar).toBeVisible();
    await expect(tabs()).toHaveText(["Explorer"]);
    await expect(tabs().first()).toHaveAttribute("aria-selected", "true");
    // A shown Sidecar stays shown, with its tabs, through a visit to the Work Owner's chat.
    await chatTabs.nth(ownerAt).click();
    await expect(tabs()).toHaveText(["Campaign Home", "Files: Repo", "Files: Workspace"]);
    await chatTabs.nth(otherAt).click();
    await expect(sidecar).toBeVisible();
    await expect(tabs()).toHaveText(["Explorer"]);
    await chatTabs.nth(ownerAt).click();
    await expect(sidecar).toBeVisible();

    // 2.2, 1.3, 1.4: the + menu offers it first, and choosing it selects the tab that is there.
    await showExplorer(page);
    await sidecar.getByRole("button", { name: "Open sidecar tab", exact: true }).click();
    await expect(page.getByRole("menuitem").first()).toHaveText("Campaign Home");
    await page.getByRole("menuitem", { name: "Campaign Home", exact: true }).click();
    await expect(tabs()).toHaveText(["Campaign Home", "Files: Repo", "Files: Workspace"]);
    await expect(tabs().first()).toHaveAttribute("aria-selected", "true");

    // 5.1: a row opens its chat in the agent modal, and Open in full Chat brings it to the Main Tab Area.
    const ownerButton = home.getByRole("button", { name: "Work Owner", exact: true });
    const ownerUrl = await home
      .locator(".campaign-home-row")
      .filter({ has: page.getByRole("button", { name: "Work Owner", exact: true }) })
      .locator("img.campaign-row-icon")
      .getAttribute("src");
    if (!ownerUrl) throw new Error("Missing Work Owner handle");
    await ownerButton.click();
    const ownerModal = page.getByRole("dialog", { name: "Work Owner", exact: true });
    await expect(ownerModal).toBeVisible();
    await expect(
      ownerModal.locator(".campaign-agent-chat-modal-title img.campaign-row-icon"),
    ).toHaveAttribute("src", ownerUrl);
    await ownerModal.getByRole("button", { name: "Open in full Chat", exact: true }).click();
    await expect(ownerModal).toHaveCount(0);
    await expect(composer()).toBeVisible();
    await expect(home).toBeVisible();
    // Opening Main Chat again shows the tab that is there, never a second one.
    const header = section.getByRole("button", {
      name: "Main Chat",
      exact: true,
    });
    await tabs().nth(1).click();
    await expect(tabs().nth(1)).toHaveAttribute("aria-selected", "true");
    await header.click();
    await expect(tabs()).toHaveText(["Campaign Home", "Files: Repo", "Files: Workspace"]);
    await expect(tabs().first()).toHaveAttribute("aria-selected", "true");
    // A switch back through a Main Tab Area tab leaves the Sidecar as the person left it.
    await tabs().nth(1).click();
    await chatTabs.nth(otherAt).click();
    await expect(chatTabs.nth(otherAt)).toHaveAttribute("aria-selected", "true");
    await chatTabs.nth(ownerAt).click();
    await expect(chatTabs.nth(ownerAt)).toHaveAttribute("aria-selected", "true");
    await expect(composer()).toBeVisible();
    await expect(tabs()).toHaveText(["Campaign Home", "Files: Repo", "Files: Workspace"]);
    await expect(tabs().nth(1)).toHaveAttribute("aria-selected", "true");

    // 5.4: closing it removes it as any Sidecar tab, and opening the chat again does not bring
    // it back; closing the rest closes the Sidecar.
    await sidecar.getByRole("button", { name: "Close Campaign Home", exact: true }).click();
    await expect(tabs()).toHaveText(["Files: Repo", "Files: Workspace"]);
    await header.click();
    await expect(composer()).toBeVisible();
    await expect(tabs()).toHaveText(["Files: Repo", "Files: Workspace"]);
    await sidecar.getByRole("button", { name: "Close Files: Repo", exact: true }).click();
    await sidecar.getByRole("button", { name: "Close Files: Workspace", exact: true }).click();
    await expect(sidecar).toBeHidden();
    await header.click();
    await expect(composer()).toBeVisible();
    await expect(sidecar).toBeHidden();
    // Hidden by the person, it is not opened again: not on a switch back, nor on an open.
    await chatTabs.nth(otherAt).click();
    await chatTabs.nth(ownerAt).click();
    await expect(composer()).toBeVisible();
    await expect(sidecar).toBeHidden();
    await chatTabs.nth(otherAt).click();
    // The project chat's Primary Sidebar view is Chat History; Main Chat is under Campaigns.
    await openCampaigns(page);
    await header.click();
    await expect(chatTabs.nth(ownerAt)).toHaveAttribute("aria-selected", "true");
    await expect(sidecar).toBeHidden();

    // 2.1, 7.3: its New Tab page offers it first; the other choices keep label and order.
    await open();
    await expect(choices).toHaveText([
      "Campaign Home",
      "File Explorer",
      "Workspace",
      "Terminal",
      "Changes",
      "Memory Recall",
      "Subagents",
    ]);
    await toggle.click();
    await expect(sidecar).toBeHidden();

    // 3.3, 3.7, 3.9, 4.1 to 4.3: the Work Owner opens it. The closed Sidecar opens beside its
    // chat with the tab selected, and no confirmation is asked.
    await composer().fill("Show me Campaign Home");
    await composer().press("Enter");
    await expect(chat().getByText("Opened the Campaign Home tab beside this chat.")).toBeVisible();
    await expect(sidecar).toBeVisible();
    await expect(tabs()).toHaveText(["Campaign Home"]);
    await expect(home).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // 4.7: keyboard focus is not taken into the Sidecar.
    expect(await sidecar.evaluate((element) => element.contains(document.activeElement))).toBe(
      false,
    );
    await shot("2-agent-opened");

    // 3.8: asked again, it says the tab was already open, and there is still one.
    await composer().fill("Show me Campaign Home again");
    await composer().press("Enter");
    await expect(
      chat().getByText("The Campaign Home tab was already open beside this chat."),
    ).toBeVisible();
    await expect(tabs()).toHaveText(["Campaign Home"]);

    // 5.5: the agent opened the Sidecar for its own chat alone. Relay's stays hidden,
    // and still holds its Explorer tab when the person shows it.
    await chatTabs.nth(otherAt).click();
    await expect(chatTabs.nth(otherAt)).toHaveAttribute("aria-selected", "true");
    await expect(sidecar).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await chatTabs.nth(ownerAt).click();
    await expect(sidecar).toBeVisible();
    await expect(tabs()).toHaveText(["Campaign Home"]);
    await chatTabs.nth(otherAt).click();
    await toggle.click();
    await expect(tabs()).toHaveText(["Explorer"]);
  } finally {
    await fixture.close();
  }
});

test("browser: a merge past the person's limit waits for them, and happens once", async ({
  browser,
}, info) => {
  const token = syntheticSecret("github", "app", "campaign", "fixture");
  const head = "0123456789abcdef0123456789abcdef01234567";
  const pull = { state: "OPEN" };
  const branch = "code60/claude-export";
  const listed = () =>
    pullFixture(412, {
      ...{ title: "Export orders", state: pull.state === "OPEN" ? "open" : "closed" },
      ...{ head: { ref: branch, sha: head }, merged_at: pull.state === "OPEN" ? null : "2026" },
    });
  const github = fakeGithub(token, {
    "/user": () => json({ login: "octo", name: null }),
    "/repos/acme/shop": () => json({ default_branch: "main", allow_squash_merge: true }),
    "/repos/acme/shop/pulls": () => json([listed()]),
    "/repos/acme/shop/issues": () => json([]),
    "/repos/acme/shop/pulls/412/merge": () => {
      pull.state = "MERGED";
      return json({ merged: true });
    },
    "/graphql": () =>
      json({
        data: {
          repository: {
            pullRequest: {
              ...{ id: "PR_412", state: pull.state, headRefOid: head, headRefName: branch },
              ...{ baseRefName: "main", isInMergeQueue: false, isMergeQueueEnabled: false },
              ...{ mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", mergeCommit: null },
              mergedAt: pull.state === "MERGED" ? new Date().toISOString() : null,
              statusCheckRollup: null,
            },
          },
        },
      }),
  });
  const merges = () => github.requests.filter(({ url }) => url.pathname.endsWith("/412/merge"));
  const fixture = await browserApp(
    browser,
    ["--session-info", "--campaign", "--restore"],
    undefined,
    undefined,
    undefined,
    {},
    { githubFetch: github.network, credentials: signedInKeychain(token).port },
  );
  try {
    const repo = join(fixture.directory, "shop");
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    commitFixture(repo);
    execFileSync("git", ["remote", "add", "origin", "git@github.com:acme/shop.git"], { cwd: repo });
    const { page } = await fixture.open();
    const shot = async (name: string) => {
      const path = info.outputPath(`${name}.png`);
      await page.screenshot({ path });
      await info.attach(name, { path, contentType: "image/png" });
    };
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "shop");
    const section = await openCampaigns(page);
    await page.getByRole("button", { name: "Create Campaign", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create Campaign" });
    await expect(dialog.getByLabel("Agents may go without asking")).toHaveValue("merge");
    await dialog.getByLabel("Agents may go without asking").selectOption("pull_request");
    await expect(dialog.getByLabel("Agent hours per day")).toHaveValue("");
    await dialog.getByLabel("What do you want to do?").fill("Merge pull request 412");
    await shot("7-create-limits");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();

    // Nothing is sent before the person confirms.
    const card = page
      .locator(".orchestration-chat-page:visible")
      .getByRole("region", { name: "Merge pull request 412", exact: true });
    await expect(card).toContainText("Export orders");
    await expect(card).toContainText("Commit 0123456");
    await expect(section.locator(".campaign-attention").first()).toHaveText("Needs you");
    expect(merges()).toHaveLength(0);
    await shot("8-confirm");
    await card.getByRole("button", { name: "Merge pull request 412", exact: true }).click();
    await expect(card).toHaveCount(0);
    await expect(page.getByText("The export is merged.")).toBeVisible();
    expect(merges()).toHaveLength(1);

    // Merged, it drops off the sidebar's list; Home has it on record, with the missing review.
    await expect(section.getByRole("button", { name: /^#412 Export orders/ })).toHaveCount(0);
    await expect(section.getByText("No open pull requests", { exact: true })).toBeVisible();
    await section.getByRole("button", { name: "Main Chat", exact: true }).click();
    await page
      .getByRole("region", { name: / home$/ })
      .getByRole("button", { name: /^Closed/ })
      .click();
    await page.getByRole("button", { name: "PR 412 - Export orders", exact: true }).click();
    const record = page.getByRole("region", { name: "Document: PR 412", exact: true });
    const closeRecord = page.getByRole("button", { name: "Close PR 412", exact: true });
    await expect(record).toContainText("Merged without an independent review of this commit.");
    await expect(record.getByRole("heading", { name: "Export orders" })).toBeVisible();
    await expect(record.getByText("acme/shop", { exact: true })).toBeVisible();
    await expect(record.getByText(branch, { exact: true })).toBeVisible();
    await expect(record.getByText(head.slice(0, 7), { exact: true })).toBeVisible();
    await expect(record.getByRole("button", { name: "Open on GitHub" })).toBeEnabled();
    await shot("9-pull-request");
    await closeRecord.click();
    await expect(record).toHaveCount(0);
    // Home is the Sidecar tab beside the chat, which keeps its state as any tab does: fold the
    // group back as it starts.
    const closedGroup = page
      .locator("#chat-sidecar")
      .getByRole("region", { name: / home$/ })
      .getByRole("button", { name: /^Closed/ });
    await closedGroup.click();
    await expect(closedGroup).toHaveAttribute("aria-expanded", "false");

    // The person changes both limits from the banner, independently of the chat.
    await section.locator(".campaign-card-title").click();
    const gear = page.getByRole("button", { name: "Campaign Settings", exact: true });
    await gear.click();
    const limits = page.getByRole("dialog", { name: "Campaign Settings", exact: true });
    await limits.getByLabel("Name", { exact: true }).fill("Orders review");
    await limits.getByLabel("Agents may go without asking").selectOption("merge");
    await limits.getByLabel("Agent hours per day").fill("2.5");
    await shot("10-limits");
    await limits.getByRole("button", { name: "Save", exact: true }).click();
    await expect(limits).toHaveCount(0);
    await expect(page.locator(".campaign-home-banner h2")).toContainText("Orders review");
    await gear.click();
    await expect(limits.getByLabel("Name", { exact: true })).toHaveValue("Orders review");
    await expect(limits.getByLabel("Agents may go without asking")).toHaveValue("merge");
    await expect(limits.getByLabel("Agent hours per day")).toHaveValue("2.5");
    await page.keyboard.press("Escape");
    await expect(limits).toHaveCount(0);

    // Home groups the pull requests and counts today's merges without a repository subtitle.
    const tasks = execFileSync(
      "find",
      [fixture.directory, "-path", "*Campaigns*", "-type", "d", "-name", "tasks"],
      { encoding: "utf8" },
    ).trim();
    const steps = (done: number, total: number) =>
      Array.from({ length: total }, (_, at) => ({ text: `Step ${at + 1}`, done: at < done }));
    // Two are owned: one by the Work Owner, one by an assistant. A subagent's claim would not
    // do here: its run is not live, so Code60's first look at the database clears it (#1134).
    const owners = {
      columns: { kind: "work_owner" },
      dates: { kind: "assistant", id: "date-writer", label: "Date writer" },
    } as Record<string, unknown>;
    for (const [id, title, done, total] of [
      ["columns", "Agree on the columns", 3, 4],
      ["dates", "Write dates as ISO 8601 in every exported row of the file", 1, 5],
      ["notes", "Collect open questions", 0, 0],
    ] as const) {
      await mkdir(join(tasks, id));
      await writeFile(
        join(tasks, id, "task.json"),
        JSON.stringify({
          ...{ format: 1, id, title, status: "open", steps: steps(done, total) },
          ...(owners[id] ? { owner: owners[id] } : {}),
        }),
      );
    }
    // Main Chat opens the Work Owner’s chat with Home beside it.
    await section.getByRole("button", { name: "Main Chat", exact: true }).click();
    const home = page.locator("#chat-sidecar").getByRole("region", { name: / home$/ });
    await expect(home).toBeVisible();
    await expect(page.getByText("github.com/acme/shop", { exact: true })).toHaveCount(0);
    await expect(
      home.getByRole("progressbar", { name: "Progress of Agree on the columns" }),
    ).toBeVisible({ timeout: PROCESS_CONDITION_WAIT_MS });
    await expect(home.getByRole("button", { name: "Open (0)", exact: true })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    const closed = home.getByRole("button", { name: "Closed (1)", exact: true });
    await expect(closed).toHaveAttribute("aria-expanded", "false");
    // From the keyboard: Tab goes from Open to Closed, Enter and Space fold and unfold a group,
    // and Tab then reaches the row inside.
    const opened = home.getByRole("button", { name: "Open (0)", exact: true });
    await opened.focus();
    await page.keyboard.press("Space");
    await expect(opened).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Enter");
    await expect(opened).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Tab");
    await expect(closed).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(closed).toHaveAttribute("aria-expanded", "true");
    const pullRow = home.getByRole("button", { name: "PR 412 - Export orders", exact: true });
    await expect(pullRow).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(pullRow).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(record).toBeVisible();
    await closeRecord.click();
    await expect(record).toHaveCount(0);
    await section.getByRole("button", { name: "Main Chat", exact: true }).click();
    await expect(home).toBeVisible();
    await expect(home).toContainText("3 of 4 steps done, owned by Work Owner");
    await expect(home).toContainText("1 of 5 steps done, owned by Date writer");
    // The sidebar's task rows name each owner in their accessible name, and keep one line.
    const owned = section.getByRole("button", {
      name: /^Agree on the columns, owned by Work Owner/,
    });
    const free = section.getByRole("button", { name: /^Collect open questions/ });
    await expect(owned).toBeVisible();
    await expect(
      section.getByRole("button", { name: /^Write dates .*, owned by Date writer/ }),
    ).toBeVisible();
    const heading = async (box: Locator) =>
      (await box.locator(".campaign-box-heading").boundingBox())?.height;
    expect(await heading(owned)).toBe(await heading(free));
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
      await shot(`11b-task-owners-${colorScheme}`);
    }
    await page.emulateMedia({ colorScheme: "dark" });
    const stats = home.getByRole("region", { name: "Stats", exact: true });
    await expect(stats).toContainText("PRs/day1.0");
    await expect(stats).toContainText("PRs/hour0.04");
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
      await shot(`11-home-${colorScheme}`);
    }
    // A short window scrolls Home itself, the one scroll area of the page.
    await page.setViewportSize({ width: 1600, height: 300 });
    expect(await home.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
    await home.getByRole("heading", { name: "Stats", exact: true }).scrollIntoViewIfNeeded();
    expect(await home.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    await page.setViewportSize({ width: 1600, height: 1000 });
    // The Sidecar tab kept the group the keyboard opened above.
    await expect(closed).toHaveAttribute("aria-expanded", "true");
    await home.getByRole("button", { name: "PR 412 - Export orders", exact: true }).click();
    await expect(record).toBeVisible();
    await closeRecord.click();
    await expect(record).toHaveCount(0);

    // A campaign with nothing in it yet says so in each part.
    await page.getByRole("button", { name: "Create Campaign", exact: true }).click();
    await dialog.getByLabel("What do you want to do?").fill("Plan the next release");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await section.getByText("Plan the next release", { exact: true }).first().click();
    const empty = page.getByRole("region", { name: "Plan the next release home", exact: true });
    await expect(empty.getByRole("button", { name: "Work Owner", exact: true })).toBeVisible();
    await expect(empty).toContainText("No tasks yet");
    await expect(empty).toContainText("No pull requests yet");
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
      await shot(`12-home-empty-${colorScheme}`);
    }
  } finally {
    await fixture.close();
  }
});
function holdRequest() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Provision both chats before seeding any task, with B on screen. */
async function linkedTasks(
  fixture: Awaited<ReturnType<typeof browserApp>>,
  role: "Work Owner" | "Side Chat",
) {
  const { directory } = fixture;
  const repo = join(directory, "shop");
  await mkdir(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  commitFixture(repo);
  const { page } = await fixture.open();
  await onboard(page);
  await createDatabase(page, directory);
  await openProject(page, directory, "shop");
  const section = await openCampaigns(page);
  const create = async (title: string) => {
    await page.getByRole("button", { name: "Create Campaign", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create Campaign" });
    await dialog.getByLabel("What do you want to do?").fill(title);
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    const card = section.getByRole("article", { name: title, exact: true });
    const mainChat = card.getByRole("button", { name: "Main Chat", exact: true });
    await expect(mainChat).toHaveAttribute("aria-current", "true");
    const roots = (await readdir(directory, { recursive: true })).filter(
      (path) => path.includes("Campaigns") && path.includes(title) && path.endsWith(`${sep}tasks`),
    );
    expect(roots).toHaveLength(1);
    return { card, mainChat, root: join(directory, roots[0] as string) };
  };
  const a = await create("First campaign");
  await a.card.getByRole("button", { name: "New Side Chat", exact: true }).click();
  const side = a.card
    .getByRole("group", { name: "Side Chats", exact: true })
    .locator(".campaign-agent .campaign-row");
  await expect(side).toHaveAttribute("aria-current", "true");
  const agent = await page.evaluate(async () =>
    (await window.code60.snapshot()).customAgents?.find((agent) => agent.kind === "side"),
  );
  if (!agent) throw new Error("Missing side chat");
  await expect(side).toContainText(agent.name);
  const b = await create("Second campaign");
  const target = role === "Work Owner" ? a.mainChat : side;
  const owner =
    role === "Work Owner"
      ? { kind: "work_owner" }
      : { kind: "assistant", id: agent.id, label: agent.name };
  const names = ["Alpha", "Beta", "Gamma", "Delta"];
  const task = (card: Locator, title: string) =>
    card.getByRole("button", { name: new RegExp(`^${title},`) });
  for (const campaign of [a, b]) {
    await writeFile(join(campaign.root, "..", "notes.md"), "Linked file");
    for (const title of campaign === a ? names : ["Alpha", "Other"]) {
      const id = title.toLowerCase();
      await mkdir(join(campaign.root, id));
      await writeFile(
        join(campaign.root, id, "task.json"),
        JSON.stringify({
          format: 1,
          id,
          title,
          status: "open",
          owner: campaign === a ? owner : { kind: "work_owner" },
          notes: campaign === a ? "First" : "Second",
          agents: [{ id: "writer", label: "Writer" }],
          files: [{ path: "notes.md" }, { path: "campaign.md" }],
        }),
      );
    }
  }
  const wait = { timeout: PROCESS_CONDITION_WAIT_MS };
  for (const title of names)
    await expect(task(a.card, title)).toHaveAccessibleName(
      new RegExp(`owned by ${role === "Work Owner" ? role : agent.name}`),
      wait,
    );
  await expect(task(b.card, "Other")).toBeVisible(wait);
  const strip = page.getByRole("tablist", { name: "Open tabs", exact: true });
  const tab = (name: string) => strip.getByRole("tab", { name, exact: true });
  const panel = page.locator(".campaign-document");
  const chat = async (row: Locator) => {
    await row.click();
    await expect(row).toHaveAttribute("aria-current", "true");
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await expect(strip.locator('[data-chat-tab][aria-selected="true"]')).toHaveCount(1);
  };
  const docs = async (labels: string[], selected?: string) => {
    await expect(strip.getByRole("tab").and(page.locator("[data-document-tab]"))).toHaveText(
      labels,
    );
    await expect(strip.locator('[data-document-tab][aria-selected="true"]')).toHaveText(
      selected ? [selected] : [],
    );
    if (selected) await expect(panel).toHaveAccessibleName(`Document: ${selected}`);
  };
  const choose = async (title: string, campaign = a) => {
    await task(campaign.card, title).click();
    await expect(tab(title)).toHaveAttribute("aria-selected", "true");
    await expect(panel.getByLabel("Title", { exact: true })).toHaveValue(title);
  };
  const read = async (campaign: typeof a) => {
    const tasks = [];
    for (const id of (await readdir(campaign.root)).sort()) {
      tasks.push(JSON.parse(await readFile(join(campaign.root, id, "task.json"), "utf8")));
    }
    return {
      tasks,
      notes: await readFile(join(campaign.root, "..", "notes.md"), "utf8"),
      brief: await readFile(join(campaign.root, "..", "campaign.md"), "utf8"),
    };
  };
  const home = async () => {
    const toggle = page.locator("#header-sidecar-toggle");
    if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
    const sidecar = page.locator("#chat-sidecar");
    const choice = sidecar
      .locator(".chat-sidecar-new-tab:visible")
      .getByRole("button", { name: "Campaign Home", exact: true });
    const existing = filesRow(page).getByRole("tab", { name: "Campaign Home", exact: true });
    if (await existing.count()) await existing.click();
    else if (await choice.isVisible()) await choice.click();
    else {
      await sidecar.getByRole("button", { name: "Open sidecar tab", exact: true }).click();
      await page.getByRole("menuitem", { name: "Campaign Home", exact: true }).click();
    }
    const region = sidecar.getByRole("region", { name: "First campaign home", exact: true });
    await expect(region).toBeVisible();
    return region;
  };
  await chat(target);
  await docs([]);
  return {
    page,
    a,
    b,
    side,
    target,
    chat,
    choose,
    docs,
    tab,
    panel,
    strip,
    home,
    read,
    wait,
    task,
    owner,
  };
}

for (const role of ["Work Owner", "Side Chat"] as const) {
  const journey = (
    name: string,
    run: (window: Awaited<ReturnType<typeof linkedTasks>>) => Promise<void>,
  ) =>
    test(`browser: linked tasks for ${role} • ${name}`, async ({ browser }) => {
      const fixture = await browserApp(browser, ["--session-info", "--campaign", "--restore"]);
      try {
        await run(await linkedTasks(fixture, role));
      } finally {
        await fixture.close();
      }
    });

  journey("A1 refresh and refocus", async ({ a, read, owner, wait, task, chat, target, docs }) => {
    const before = await read(a);
    expect(before.tasks.map((item) => item.owner)).toEqual(Array(4).fill(owner));
    const path = join(a.root, "delta", "task.json");
    await writeFile(
      path,
      JSON.stringify({ ...JSON.parse(await readFile(path, "utf8")), title: "Delta refreshed" }),
    );
    await expect(task(a.card, "Delta refreshed")).toBeVisible(wait);
    await chat(target);
    await docs([]);
  });

  journey(
    "A2 sidebar, Home and explicit close",
    async ({ page, a, choose, chat, target, docs, home, strip, panel, owner }) => {
      await choose("Alpha");
      await chat(target);
      await (await home()).getByRole("button", { name: "Alpha", exact: true }).click();
      await docs(["Alpha"], "Alpha");
      await expect(panel.locator("dd")).toHaveText(
        "label" in owner ? (owner.label as string) : "Work Owner",
      );
      await choose("Beta");
      const close = (title: string) =>
        strip.getByRole("button", { name: `Close ${title}`, exact: true }).click();
      await close("Alpha");
      await docs(["Beta"], "Beta");
      await close("Beta");
      await docs([]);
      await strip.locator('[data-chat-tab][aria-selected="true"]').press("Delete");
      await expect(strip.locator('[data-chat-tab][aria-selected="true"]')).toHaveCount(0);
      await chat(target);
      await docs([]);
      await choose("Alpha", a);
      await docs(["Alpha"], "Alpha");
      await chat(target);
      const chatTab = strip.locator("[data-chat-tab]");
      await expect(chatTab).toHaveCount(1);
      const key = await chatTab.getAttribute("data-chat-tab");
      await chatTab.press("Delete");
      const empty = page.getByRole("region", { name: "No tab open", exact: true });
      await expect(empty).toBeVisible();
      await choose("Beta");
      await expect(empty).toBeHidden();
      await expect(page.locator("#panel-chat")).toBeVisible();
      await expect(panel).toBeVisible();
      await expect(chatTab).toHaveAttribute("data-chat-tab", key ?? "");
      await docs(["Alpha", "Beta"], "Beta");
    },
  );

  journey("A3 ordered tabs across chats", async ({ a, side, choose, chat, tab, docs }) => {
    await choose("Alpha");
    await choose("Beta");
    await tab("Beta").press("Alt+ArrowLeft");
    await docs(["Beta", "Alpha"], "Beta");
    for (const row of [a.mainChat, side, a.mainChat]) {
      await chat(row);
      await docs(["Beta", "Alpha"]);
    }
    await tab("Beta").click();
    await docs(["Beta", "Alpha"], "Beta");
  });

  journey(
    "A4 clears both sides and keeps files",
    async ({ a, b, read, choose, chat, target, docs, panel, tab }) => {
      const before = [await read(a), await read(b)];
      const file = async (name: string) => panel.getByRole("button", { name, exact: true }).click();
      await choose("Alpha");
      await file("notes.md");
      await choose("Beta");
      await file("campaign.md");
      await tab("Beta").click();
      await docs(["Alpha", "notes.md", "Beta", "campaign.md"], "Beta");
      await chat(b.mainChat);
      await choose("Other", b);
      await file("notes.md");
      await tab("Other").click();
      await chat(target);
      await docs(["notes.md", "campaign.md"]);
      await choose("Alpha");
      await tab("notes.md").click();
      await chat(b.mainChat);
      await docs(["notes.md"]);
      await chat(target);
      await docs(["notes.md", "campaign.md"]);
      expect([await read(a), await read(b)]).toEqual(before);
    },
  );

  for (const choice of ["underlying chat", "close New"]) {
    journey(
      `A7 leaving New via ${choice} supersedes delayed history`,
      async ({ page, b, target, task, choose, docs, strip, chat }) => {
        const current = strip.locator('[data-chat-tab][aria-selected="true"]');
        await current.dblclick();
        const source = strip.locator(
          `[data-chat-tab="${await current.getAttribute("data-chat-tab")}"]`,
        );
        await choose("Alpha");
        await page
          .locator(".chat-conversations .chat-tab-strip")
          .getByRole("button", { name: "New tab", exact: true })
          .click();
        const blank = page.getByRole("region", { name: "New tab", exact: true });
        await expect(blank).toBeVisible();
        await docs(["Alpha"]);
        const history = holdRequest();
        const back = page.getByRole("button", { name: "Back", exact: true });
        const close = strip.getByRole("button", { name: "Close New tab", exact: true });
        const closing = choice === "close New";
        let loads = 0;
        await page.route("**/api/operation", async (route) => {
          const { operation, value } = route.request().postDataJSON();
          if (operation === "orchestration-chat" && value.type === "open") {
            loads++;
            await history.promise;
          }
          await route.continue();
        });
        try {
          await task(b.card, "Other").click();
          await expect.poll(() => loads).toBe(1);
          await expect(back).toBeDisabled();
          if (closing) await close.click();
          else await source.click();
          await expect(blank).toBeHidden();
          await expect(source).toHaveAttribute("aria-selected", "true");
          await expect(close).toHaveCount(closing ? 0 : 1);
        } finally {
          history.resolve();
        }
        await expect(back).toBeEnabled();
        await docs(["Alpha"]);
        await expect(source).toHaveAttribute("aria-selected", "true");
        await expect(target).toHaveAttribute("aria-current", "true");
        await expect(close).toHaveCount(closing ? 0 : 1);
        expect(loads).toBe(1);
        await chat(b.mainChat);
        await docs([]);
        await chat(target);
        await docs([]);
      },
    );
  }

  journey(
    "A9 mounted published editor receives New notes",
    async ({ page, a, panel, tab, docs, read, choose }) => {
      const create = holdRequest();
      const refresh = holdRequest();
      const writes: { taskId?: string; expected?: string }[] = [];
      let reads = 0;
      await page.route("**/api/operation", async (route) => {
        const { operation, value } = route.request().postDataJSON();
        if (operation === "plugin-call" && value.plugin === "campaigns") {
          if (value.method === "saveTask") {
            writes.push(value.input);
            if (writes.length === 1) await create.promise;
          }
          if (value.method === "listAll" && writes.length === 1) {
            reads++;
            await refresh.promise;
          }
        }
        await route.continue();
      });
      const title = panel.getByLabel("Title", { exact: true });
      const notes = panel.getByLabel("Notes");
      const save = panel.getByRole("button", { name: "Save", exact: true });
      try {
        await a.card.getByRole("button", { name: "New Task", exact: true }).click();
        await title.fill("Created");
        await notes.fill("Submitted");
        await panel.getByRole("button", { name: "Add", exact: true }).click();
        await expect.poll(() => writes.length).toBe(1);
        await notes.fill("Later");
        create.resolve();
        await expect.poll(() => reads).toBeGreaterThan(0);
        await a.card.getByRole("button", { name: "Created", exact: true }).click();
        await docs(["Add task", "Created"], "Created");
        await notes.focus();
      } finally {
        create.resolve();
        refresh.resolve();
      }
      await docs(["Created"], "Created");
      await expect(notes).toHaveValue("Later");
      await expect(notes).toBeFocused();
      const created = (await read(a)).tasks.find((entry) => entry.title === "Created");
      expect(created.notes).toBe("Submitted");
      const expected = createHash("sha256")
        .update(await readFile(join(a.root, created.id, "task.json")))
        .digest("hex");
      await title.fill("Renamed");
      await save.click();
      await expect(panel.getByRole("button", { name: "Discard Changes" })).toHaveCount(0);
      await choose("Beta");
      await tab("Renamed").click();
      await expect(notes).toHaveValue("Later");
      await expect(save).toBeDisabled();
      expect(writes).toHaveLength(2);
      expect(writes[0]).not.toHaveProperty("taskId");
      expect(writes[1]).toMatchObject({
        taskId: created.id,
        expected,
        changes: { title: "Renamed", notes: "Later" },
      });
      const { tasks } = await read(a);
      expect(tasks).toHaveLength(5);
      expect(tasks.filter((entry) => entry.id === created.id)).toEqual([
        { ...created, title: "Renamed", notes: "Later" },
      ]);
    },
  );

  journey(
    "A9 untouched replacement cannot resubmit the created task",
    async ({ page, a, panel, strip, docs, tab, choose, read }) => {
      const create = holdRequest();
      let writes = 0;
      await page.route("**/api/operation", async (route) => {
        const { operation, value } = route.request().postDataJSON();
        if (
          operation === "plugin-call" &&
          value.plugin === "campaigns" &&
          value.method === "saveTask"
        ) {
          writes++;
          await create.promise;
        }
        await route.continue();
      });
      const open = a.card.getByRole("button", { name: "New Task", exact: true });
      const title = panel.getByLabel("Title", { exact: true });
      const add = panel.getByRole("button", { name: "Add", exact: true });
      try {
        await open.click();
        await title.fill("Created");
        await panel.getByLabel("Notes").fill("Submitted");
        await add.click();
        await expect.poll(() => writes).toBe(1);
        await strip.getByRole("button", { name: "Close Add task", exact: true }).click();
        await docs([]);
        await open.click();
        await docs(["Add task"], "Add task");
        await expect(add).toBeDisabled();
      } finally {
        create.resolve();
      }
      await expect(a.card.getByRole("button", { name: "Created", exact: true })).toBeVisible();
      await expect(title).toHaveValue("");
      await expect(add).toBeDisabled();
      await choose("Beta");
      await tab("Add task").click();
      await expect(title).toHaveValue("");
      await expect(panel.getByLabel("Notes")).toHaveValue("");
      await expect(add).toBeDisabled();
      expect(writes).toBe(1);
      expect((await read(a)).tasks).toHaveLength(5);
    },
  );

  for (const action of ["reorder", "close inactive file"]) {
    journey(
      `A7 pending destination survives ${action}`,
      async ({ page, b, task, choose, docs, panel, tab, strip, chat, target }) => {
        await choose("Alpha");
        await panel.getByRole("button", { name: "notes.md", exact: true }).click();
        await tab("Alpha").click();
        await docs(["Alpha", "notes.md"], "Alpha");
        const history = holdRequest();
        let loads = 0;
        await page.route("**/api/operation", async (route) => {
          const { operation, value } = route.request().postDataJSON();
          if (operation === "orchestration-chat" && value.type === "open") {
            loads++;
            await history.promise;
          }
          await route.continue();
        });
        const moved = action === "reorder";
        try {
          await task(b.card, "Other").click();
          await expect.poll(() => loads).toBe(1);
          if (moved) await tab("Alpha").press("Alt+ArrowRight");
          else await strip.getByRole("button", { name: "Close notes.md" }).click();
          await docs(moved ? ["notes.md", "Alpha"] : ["Alpha"], "Alpha");
        } finally {
          history.resolve();
        }
        await docs(["Other"], "Other");
        await expect(panel.getByLabel("Notes")).toHaveValue("Second");
        expect(loads).toBe(1);
        await chat(target);
        await docs(moved ? ["notes.md"] : []);
        await chat(b.mainChat);
        await docs([]);
      },
    );
  }

  for (const phase of ["unsaved", "pending", "settled"]) {
    journey(
      `A9 published task keeps ${phase} edit across create refresh`,
      async ({ page, a, choose, panel, read, tab, docs }) => {
        const create = holdRequest();
        const refresh = holdRequest();
        const update = holdRequest();
        const writes: { taskId?: string; expected?: string }[] = [];
        let reads = 0;
        await page.route("**/api/operation", async (route) => {
          const { operation, value } = route.request().postDataJSON();
          if (operation === "plugin-call" && value.plugin === "campaigns") {
            if (value.method === "saveTask") {
              writes.push(value.input);
              if (writes.length === 1) await create.promise;
              else if (phase === "pending") await update.promise;
            }
            if (value.method === "listAll" && writes.length === 1) {
              reads++;
              await refresh.promise;
            }
          }
          await route.continue();
        });
        const notes = panel.getByLabel("Notes");
        const save = panel.getByRole("button", { name: "Save", exact: true });
        const discard = panel.getByRole("button", { name: "Discard Changes", exact: true });
        try {
          await a.card.getByRole("button", { name: "New Task", exact: true }).click();
          await panel.getByLabel("Title", { exact: true }).fill("Created");
          await notes.fill("Submitted");
          await panel.getByRole("button", { name: "Add", exact: true }).click();
          await expect.poll(() => writes.length).toBe(1);
          await notes.fill("Older New notes");
          create.resolve();
          await expect.poll(() => reads).toBeGreaterThan(0);
          await a.card.getByRole("button", { name: "Created", exact: true }).click();
          await expect(tab("Created")).toHaveAttribute("aria-selected", "true");
          const created = (await read(a)).tasks.find((entry) => entry.title === "Created");
          expect(created.notes).toBe("Submitted");
          const expected = createHash("sha256")
            .update(await readFile(join(a.root, created.id, "task.json")))
            .digest("hex");
          await notes.fill("Newest edit");
          if (phase !== "unsaved") {
            await save.click();
            await expect.poll(() => writes.length).toBe(2);
            if (phase === "settled") await expect(discard).toHaveCount(0);
            else await expect(discard).toBeDisabled();
          }
          await choose("Beta");
          refresh.resolve();
          await docs(["Created", "Beta"], "Beta");
          await tab("Created").click();
          await expect(notes).toHaveValue("Newest edit");
          if (phase === "unsaved") await save.click();
          if (phase === "pending") await expect(discard).toBeDisabled();
          update.resolve();
          await expect(discard).toHaveCount(0);
          await choose("Beta");
          await a.card.getByRole("button", { name: "Created", exact: true }).click();
          await expect(tab("Created")).toHaveAttribute("aria-selected", "true");
          await expect(notes).toHaveValue("Newest edit");
          await expect(save).toBeDisabled();
          expect(writes).toHaveLength(2);
          expect(writes[0]).not.toHaveProperty("taskId");
          expect(writes[0]).toMatchObject({ changes: { title: "Created", notes: "Submitted" } });
          expect(writes[1]).toMatchObject({
            taskId: created.id,
            expected,
            changes: { notes: "Newest edit" },
          });
          const { tasks } = await read(a);
          expect(tasks).toHaveLength(5);
          expect(tasks.filter((entry) => entry.title === "Created")).toEqual([
            { ...created, notes: "Newest edit" },
          ]);
        } finally {
          create.resolve();
          refresh.resolve();
          update.resolve();
        }
      },
    );
  }

  journey(
    "A7 latest choice while owner history is loading",
    async ({ page, b, task, choose, chat, target, docs, panel }) => {
      await choose("Alpha");
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let loads = 0;
      await page.route("**/api/operation", async (route) => {
        const { operation, value } = route.request().postDataJSON();
        if (operation === "orchestration-chat" && value.type === "open") {
          loads++;
          await held;
        }
        await route.continue();
      });
      try {
        await task(b.card, "Other").click();
        await expect.poll(() => loads).toBe(1);
        await task(b.card, "Other").click();
        await task(b.card, "Alpha").click();
        await expect(panel.getByLabel("Notes")).toHaveValue("First");
      } finally {
        release();
      }
      await expect(panel.getByLabel("Notes")).toHaveValue("Second");
      await docs(["Alpha"], "Alpha");
      expect(loads).toBe(1);
      await chat(target);
      await docs([]);
      await chat(b.mainChat);
      await docs([]);
    },
  );

  journey(
    "A7 returns to B after choosing Beta during history",
    async ({ page, b, task, choose, docs, panel, target, chat }) => {
      await choose("Alpha");
      const history = holdRequest();
      const started = holdRequest();
      await page.route("**/api/operation", async (route) => {
        const { operation, value } = route.request().postDataJSON();
        if (operation === "orchestration-chat" && value.type === "open") {
          started.resolve();
          await history.promise;
        }
        await route.continue();
      });
      try {
        await task(b.card, "Alpha").click();
        await started.promise;
        await choose("Beta");
        await task(b.card, "Other").click();
      } finally {
        history.resolve();
      }
      await docs(["Other"], "Other");
      await expect(panel.getByLabel("Notes")).toHaveValue("Second");
      await chat(target);
      await docs([]);
    },
  );

  for (const creating of [false, true]) {
    journey(
      `A9 acknowledged ${creating ? "create" : "edit"} survives list failure`,
      async ({ page, a, choose, docs, panel, read, tab }) => {
        const writes: { taskId?: string; expected?: string }[] = [];
        const held = holdRequest();
        let failReads = true;
        await page.route("**/api/operation", async (route) => {
          const { operation, value } = route.request().postDataJSON();
          if (operation === "plugin-call" && value.plugin === "campaigns") {
            if (value.method === "saveTask") {
              writes.push(value.input);
              await held.promise;
            }
            if (value.method === "listAll" && writes.length && failReads)
              return route.fulfill({ status: 400, json: { error: "Could not read campaigns." } });
          }
          await route.continue();
        });
        const title = creating ? "Created" : "Alpha";
        if (creating) {
          await a.card.getByRole("button", { name: "New Task", exact: true }).click();
          await panel.getByLabel("Title", { exact: true }).fill(title);
        } else await choose(title);
        const notes = panel.getByLabel("Notes");
        const save = panel.getByRole("button", { name: "Save", exact: true });
        const discard = panel.getByRole("button", { name: "Discard Changes", exact: true });
        await notes.fill("Submitted");
        try {
          await panel.getByRole("button", { name: creating ? "Add" : "Save", exact: true }).click();
          await expect.poll(() => writes.length).toBe(1);
          await expect(discard).toBeDisabled();
          await notes.fill("Later");
          if (creating) await notes.fill("Submitted");
        } finally {
          held.resolve();
        }
        await expect(page.locator(".campaign-list")).toContainText("Could not read campaigns.");
        await docs([title], title);
        if (creating) {
          await expect(save).toBeDisabled();
          await expect(discard).toHaveCount(0);
          await notes.fill("Later");
        }
        await expect(save).toBeEnabled();
        await choose("Beta");
        await tab(title).click();
        await expect(notes).toHaveValue("Later");
        await expect(save).toBeEnabled();
        const written = (await read(a)).tasks.find((entry) => entry.title === title);
        expect(written.notes).toBe("Submitted");
        failReads = false;
        await save.click();
        await expect(discard).toHaveCount(0);
        await expect(notes).toHaveValue("Later");
        expect(writes).toHaveLength(2);
        expect(writes.filter((input) => !input.taskId)).toHaveLength(creating ? 1 : 0);
        expect(writes[1]).toMatchObject({ taskId: written.id, expected: expect.any(String) });
        const { tasks } = await read(a);
        expect(tasks).toHaveLength(creating ? 5 : 4);
        expect(tasks.find((entry) => entry.id === written.id)).toEqual({
          ...written,
          notes: "Later",
        });
      },
    );
  }

  journey(
    "A9 one New submission across a remount",
    async ({ page, a, b, chat, target, docs, panel, tab, read }) => {
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let writes = 0;
      await page.route("**/api/operation", async (route) => {
        const { operation, value } = route.request().postDataJSON();
        if (
          operation === "plugin-call" &&
          value.plugin === "campaigns" &&
          value.method === "saveTask"
        ) {
          writes++;
          await held;
        }
        await route.continue();
      });
      const add = panel.getByRole("button", { name: "Add", exact: true });
      try {
        await a.card.getByRole("button", { name: "New Task", exact: true }).click();
        await panel.getByLabel("Title", { exact: true }).fill("Created");
        await add.click();
        await expect.poll(() => writes).toBe(1);
        await chat(b.mainChat);
        await chat(target);
        await docs(["Add task"]);
        await tab("Add task").click();
        await expect(panel.getByLabel("Title", { exact: true })).toHaveValue("Created");
        await expect(add).toBeDisabled();
        await expect(panel.getByRole("button", { name: "Discard Changes" })).toBeDisabled();
        await panel.getByLabel("Notes").fill("Typed after returning");
      } finally {
        release();
      }
      await docs([]);
      await a.card.getByRole("button", { name: "Created", exact: true }).click();
      await docs(["Created"], "Created");
      await expect(panel.getByLabel("Notes")).toHaveValue("Typed after returning");
      await expect(panel.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
      expect(writes).toBe(1);
      const { tasks } = await read(a);
      expect(tasks).toHaveLength(5);
      expect(tasks.filter((entry) => entry.title === "Created")).toHaveLength(1);
    },
  );

  journey(
    "A7 direct return with matching titles",
    async ({ page, a, b, choose, chat, target, docs, read, panel }) => {
      const before = [await read(a), await read(b)];
      await chat(b.mainChat);
      await choose("Other", b);
      await chat(target);
      await choose("Alpha");
      await choose("Alpha", b);
      await expect(panel.getByLabel("Notes")).toHaveValue("Second");
      await docs(["Alpha"], "Alpha");
      await choose("Alpha", b);
      await docs(["Alpha"], "Alpha");
      await choose("Beta");
      await expect(panel.getByLabel("Notes")).toHaveValue("First");
      await docs(["Beta"], "Beta");
      await chat(b.mainChat);
      await docs([]);
      await chat(target);
      await choose("Alpha");
      await page
        .locator(".chat-conversations .chat-tab-strip")
        .getByRole("button", { name: "New tab", exact: true })
        .click();
      const blank = page.getByRole("region", { name: "New tab", exact: true });
      await expect(blank).toBeVisible();
      await docs(["Alpha"]);
      await choose("Other", b);
      await docs(["Other"], "Other");
      await expect(panel.getByLabel("Notes")).toHaveValue("Second");
      await chat(target);
      await expect(blank).toBeHidden();
      await docs([]);
      expect([await read(a), await read(b)]).toEqual(before);
    },
  );

  journey(
    "A5 exits through Relay and history",
    async ({ page, a, side, chat, target, choose, docs, strip, panel }) => {
      await strip.locator('[data-chat-tab][aria-selected="true"]').dblclick();
      await choose("Alpha");
      await panel.getByRole("button", { name: "notes.md", exact: true }).click();
      await openChat(page);
      await expect(strip.getByRole("tab", { name: "Relay", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await openCampaigns(page);
      await chat(target === side ? a.mainChat : side);
      await docs(["notes.md"]);
      await choose("Alpha");
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await expect(strip.getByRole("tab", { name: "Relay", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await page.getByRole("button", { name: "Forward", exact: true }).click();
      await docs(["notes.md"]);
    },
  );

  journey(
    "A6 temporary views keep Alpha",
    async ({ page, choose, chat, target, docs, strip, home }) => {
      await choose("Alpha");
      await chat(target);
      const active = strip.locator('[data-chat-tab][aria-selected="true"]');
      await active.dblclick();
      const key = await active.getAttribute("data-chat-tab");
      const kept = strip.locator(`[data-chat-tab="${key}"]`);
      await openSettingsPage(page, "Appearance");
      await expect(strip.getByRole("tab", { name: "Appearance", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await kept.click();
      await docs(["Alpha"]);
      await page.getByRole("button", { name: /^Alerts/ }).click();
      await page.getByRole("button", { name: "View all", exact: true }).click();
      await expect(page.locator("#panel-inbox")).toBeVisible();
      await kept.click();
      await docs(["Alpha"]);
      await page
        .locator(".chat-conversations .chat-tab-strip")
        .getByRole("button", { name: "New tab", exact: true })
        .click();
      await expect(page.getByRole("region", { name: "New tab", exact: true })).toBeVisible();
      await strip.getByRole("button", { name: "Close New tab", exact: true }).click();
      await docs(["Alpha"]);
      await (await home()).getByRole("button", { name: "Work Owner", exact: true }).click();
      const modal = page.getByRole("dialog", { name: "Work Owner", exact: true });
      await expect(modal).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(modal).toHaveCount(0);
      await docs(["Alpha"]);

      // Keep the page and redisplay it from the strip with Campaigns beside it.
      await openSettingsPage(page, "Appearance");
      const appearance = strip.getByRole("tab", { name: "Appearance", exact: true });
      await appearance.dblclick();
      await openCampaigns(page);
      await appearance.click();
      await expect(page.locator("#panel-settings")).toBeVisible();
      await expect(page.locator("#panel-chat")).toBeHidden();
      await choose("Beta");
      await expect(page.locator("#panel-chat")).toBeVisible();
      await expect(page.locator(".campaign-document")).toBeVisible();
      await expect(appearance).toHaveAttribute("aria-selected", "false");
      await expect(kept).toBeVisible();
      await docs(["Alpha", "Beta"], "Beta");
    },
  );

  journey(
    "A6 another campaign's foreground Home leaves the underlying chat intact",
    async ({ page, b, choose, chat, target, docs, strip, panel, tab }) => {
      const underlying = strip.locator('[data-chat-tab][aria-selected="true"]');
      const key = await underlying.getAttribute("data-chat-tab");
      if (!key) throw new Error("Missing source conversation");
      await choose("Alpha");
      const title = b.card.getByRole("button", {
        name: "Second campaign, Open Campaign Home",
        exact: true,
      });
      await title.click();
      const front = page.locator(".chat-conversations > .campaign-home");
      await expect(front).toHaveAccessibleName("Second campaign home");
      await expect(tab("Campaign Home")).toHaveAttribute("aria-selected", "true");
      await front.getByRole("button", { name: "Other", exact: true }).click();
      await docs(["Campaign Home", "Other"], "Other");
      await expect(panel.getByLabel("Notes")).toHaveValue("Second");
      await expect(strip.locator("[data-chat-tab]")).toHaveAttribute("data-chat-tab", key);
      await chat(target);
      await docs(["Alpha"]);
      await title.click();
      await choose("Alpha");
      await expect(panel.getByLabel("Notes")).toHaveValue("First");
      await docs(["Alpha"], "Alpha");
      await title.click();
      await chat(b.mainChat);
      await docs(["Campaign Home", "Other"]);
      await chat(target);
      await docs([]);
      await chat(b.mainChat);
      await docs(["Campaign Home"]);
    },
  );

  journey(
    "A8 restoring a hidden task requires explicit selection",
    async ({ a, b, wait, task, chat, target, choose, docs }) => {
      await choose("Alpha");
      const path = join(a.root, "alpha", "task.json");
      const saved = await readFile(path, "utf8");
      await writeFile(path, "{");
      await expect(a.card.getByText("Unreadable", { exact: true })).toBeVisible(wait);
      await docs([]);
      await chat(b.mainChat);
      await writeFile(path, saved);
      await expect(task(a.card, "Alpha")).toBeVisible(wait);
      await chat(target);
      await docs([]);
      await choose("Alpha");
      await docs(["Alpha"], "Alpha");
    },
  );

  journey(
    "A9 recovers edits with the original version and preserves a new form",
    async ({ page, a, b, choose, chat, target, docs, read, panel, tab, wait }) => {
      const before = await read(a);
      const other = await read(b);
      const writes: string[] = [];
      let refuse = true;
      await page.route("**/api/operation", async (route) => {
        const { operation, value } = route.request().postDataJSON();
        if (
          operation === "plugin-call" &&
          value.plugin === "campaigns" &&
          ["saveTask", "writeFile"].includes(value.method)
        ) {
          writes.push(value.method);
          if (refuse)
            return route.fulfill({ status: 400, json: { error: "Could not save the task." } });
        }
        await route.continue();
      });
      const notes = panel.getByLabel("Notes");
      const save = panel.getByRole("button", { name: "Save", exact: true });
      const roundTrip = async () => {
        const count = writes.length;
        await chat(b.mainChat);
        await chat(target);
        expect(writes).toHaveLength(count);
      };
      await choose("Alpha");
      await notes.fill("Retained edit");
      await save.click();
      await expect(panel).toContainText("Could not save the task.");
      await roundTrip();
      await docs([]);
      expect(await read(a)).toEqual(before);
      await choose("Alpha");
      await expect(notes).toHaveValue("Retained edit");
      refuse = false;
      await save.click();
      // Save is disabled while writing too. Wait for the form to become clean.
      await expect(save).toBeDisabled();
      await expect(panel.getByRole("button", { name: "Discard Changes" })).toHaveCount(0);
      await expect(panel.getByRole("button", { name: "Show Current Version" })).toHaveCount(0);
      await expect(notes).toHaveValue("Retained edit");
      const retry = await read(a);
      expect(retry).toEqual({
        ...before,
        tasks: before.tasks.map((task) =>
          task.id === "alpha" ? { ...task, notes: "Retained edit" } : task,
        ),
      });
      refuse = true;
      await notes.fill("Discard this edit");
      await save.click();
      await expect(panel).toContainText("Could not save the task.");
      await roundTrip();
      await docs([]);
      await choose("Alpha");
      await expect(notes).toHaveValue("Discard this edit");
      await panel.getByRole("button", { name: "Discard Changes", exact: true }).click();
      await expect(notes).toHaveValue("Retained edit");
      await expect(save).toBeDisabled();
      await roundTrip();
      await docs([]);
      await choose("Alpha");
      await expect(notes).toHaveValue("Retained edit");
      await expect(panel.getByRole("button", { name: "Discard Changes" })).toHaveCount(0);
      expect(await read(a)).toEqual(retry);
      expect(writes).toEqual(["saveTask", "saveTask", "saveTask"]);
      await notes.fill("Local change");
      await save.click();
      await expect(panel).toContainText("Could not save the task.");
      await chat(b.mainChat);
      const alpha = join(a.root, "alpha", "task.json");
      const remote = { ...retry.tasks[0], notes: "Saved elsewhere" };
      await writeFile(alpha, JSON.stringify(remote));
      await chat(target);
      await docs([]);
      await choose("Alpha");
      await expect(panel).toContainText("This task changed while you were editing it.", wait);
      await expect(notes).toHaveValue("Local change");
      await expect(save).toBeDisabled();
      await panel.getByRole("button", { name: "Show Current Version", exact: true }).click();
      await expect(notes).toHaveValue("Saved elsewhere");
      expect(await read(a)).toEqual({ ...retry, tasks: [remote, ...retry.tasks.slice(1)] });
      expect(writes).toEqual(["saveTask", "saveTask", "saveTask", "saveTask"]);
      await a.card.getByRole("button", { name: "New Task", exact: true }).click();
      await panel.getByLabel("Title", { exact: true }).fill("Unfinished");
      await notes.fill("Form text");
      await roundTrip();
      await docs(["Add task"]);
      await tab("Add task").click();
      await expect(notes).toHaveValue("Form text");
      await expect(panel.getByLabel("Title", { exact: true })).toHaveValue("Unfinished");
      refuse = false;
      await panel.getByRole("button", { name: "Add", exact: true }).click();
      await docs(["Unfinished"], "Unfinished");
      await roundTrip();
      await docs([]);
      expect((await read(a)).tasks).toHaveLength(5);
      expect(await read(b)).toEqual(other);
      expect(writes).toEqual(Array(5).fill("saveTask"));
    },
  );
}
