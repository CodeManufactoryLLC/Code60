// The factory-first rebuild's acceptance test: each of four questions a person asks of the
// Factory is answered a fixed number of clicks from any page. Each test starts on several pages
// and counts the clicks to the answer. The product navigation is an overlay opened by the header
// menu button, so a sidebar row costs two clicks: the menu button, then the row.
import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  createDatabase,
  onboard,
  openChat,
  openFactory,
  openProject,
  openSettingsPage,
  openSystemPage,
} from "./fixtures/browser-actions.js";
import { browserApp } from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";
import {
  FACTORY_ACCEPTANCE_ACTION_BUDGET_MS,
  FACTORY_ACCEPTANCE_JOURNEY_BUDGET_MS,
} from "./support/budgets.js";

const PROJECT = "acceptance-project";
const STOPPED = "Fix the export";
const DRAFT = "Write the onboarding guide";
const LANDED = "Ship saved searches";
const LANDED_LONG_AGO = "Archive old orders";
const NOTE = "The build failed its checks twice: npm test exits 1 in export.test.ts.";
const DAY = 24 * 60 * 60 * 1000;

/** The pages each journey starts from: a chat, a System page, a Settings page and the Factory. */
const STARTS: readonly { name: string; open(page: Page): Promise<void> }[] = [
  { name: "Chats", open: openChat },
  { name: "System → Usage", open: (page) => openSystemPage(page, "Usage") },
  { name: "Settings → Appearance", open: (page) => openSettingsPage(page, "Appearance") },
  { name: "Factory", open: openFactory },
];

/** Counts a person's clicks, so each journey states how many its answer takes. */
class Clicks {
  count = 0;
  async click(target: Locator) {
    this.count += 1;
    await target.click();
  }
}

const menuButton = (page: Page) => page.locator("#navigation-menu-button");
const factoryPage = (page: Page) => page.getByRole("main", { name: "Factory", exact: true });
/** Where the seeded specs sit: a stopped build on Building, a draft on its next step to write. */
const STOPPED_STAGE = "7 Building";
const DRAFT_STAGE = "2 Requirements";
const stage = (page: Page, name: string) =>
  factoryPage(page).getByRole("region", { name, exact: true });
/** A spec on the line, named by its title alone; its project shows when the title is hovered. */
const specRow = (region: Locator, title: string) =>
  region
    .getByRole("listitem")
    .filter({ has: region.page().getByRole("button", { name: title, exact: true }) });
/** The project a spec's title names when hovered. */
const specProject = (region: Locator, title: string) =>
  expect(region.getByRole("button", { name: title, exact: true })).toHaveAttribute(
    "title",
    `${title}\nProject: ${PROJECT}`,
  );

/** Opens a start page and checks the navigation is closed, as a person finds it. */
async function startOn(page: Page, start: (typeof STARTS)[number]) {
  await start.open(page);
  await expect(menuButton(page)).toHaveAttribute("aria-expanded", "false");
}

/** A sidebar row, the way a person reaches it: the menu button, then the row. */
async function sidebarRow(page: Page, clicks: Clicks, name: string) {
  await clicks.click(menuButton(page));
  const nav = page.getByRole("navigation", { name: "Product navigation" });
  await clicks.click(
    nav
      .getByRole("tablist", { name: "Primary", exact: true })
      .getByRole("tab", { name, exact: true }),
  );
}

/**
 * A project whose line holds a spec the Factory stopped on, a draft, a spec done two days ago and
 * one done forty days ago. The specs are made on the line; their stages, and the Factory's note and
 * build on the stopped one, are written to the database, which the backend reads again on restart,
 * as Alerts reads its state in alerts.e2e.ts.
 */
async function seededLine(browser: Parameters<typeof browserApp>[0]) {
  const fixture = await browserApp(browser);
  const repo = join(fixture.directory, PROJECT);
  await mkdir(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  commitFixture(repo);
  let { page } = await fixture.open();
  page.setDefaultTimeout(FACTORY_ACCEPTANCE_ACTION_BUDGET_MS);
  await onboard(page);
  await createDatabase(page, fixture.directory);
  await openProject(page, fixture.directory, PROJECT);
  for (const title of [STOPPED, DRAFT, LANDED, LANDED_LONG_AGO]) {
    await openFactory(page);
    await page
      .locator("#panel-factory")
      .getByRole("region", { name: "1 Intent", exact: true })
      .getByRole("button", { name: "Add spec", exact: true })
      .click();
    const editor = page.getByRole("dialog", { name: "New spec", exact: true });
    await editor.getByLabel("Name", { exact: true }).fill(title);
    await editor.getByRole("button", { name: "Create spec", exact: true }).click();
    await expect(
      page
        .getByRole("main", { name: "Specs", exact: true })
        .getByRole("region", { name: title, exact: true }),
    ).toBeVisible();
  }

  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const database = new DatabaseSync(join(fixture.directory, "projects.sqlite"));
  try {
    const now = Date.now();
    const at = (ago: number) => new Date(now - ago).toISOString();
    const move = database.prepare(
      "UPDATE code60_project_tasks SET status = ?, updated_at = ?, revision = revision + 1 " +
        "WHERE project_path = ? AND name = ?",
    );
    for (const [title, status, ago] of [
      [STOPPED, "factory-attention", 60 * 60 * 1000],
      [LANDED, "done", 2 * DAY],
      [LANDED_LONG_AGO, "done", 40 * DAY],
    ] as const)
      expect(move.run(status, at(ago), repo, title).changes).toBe(1);
    const stopped = database
      .prepare(
        "SELECT id, spec_id AS specId FROM code60_project_tasks WHERE project_path = ? AND name = ?",
      )
      .get(repo, STOPPED) as { id: string; specId: string };
    // The Factory's record of the spec: one build it started, and why it stopped.
    database
      .prepare(
        "INSERT INTO code60_factory_items (project_path, task_id, spec_id, updated_at, build) " +
          "VALUES (?, ?, ?, ?, ?) ON CONFLICT (project_path, task_id) DO UPDATE SET " +
          "build = excluded.build, updated_at = excluded.updated_at",
      )
      .run(
        repo,
        stopped.id,
        stopped.specId,
        at(60 * 60 * 1000),
        JSON.stringify({ attempts: 1, startedAt: at(2 * 60 * 60 * 1000), note: NOTE }),
      );
  } finally {
    database.close();
  }

  await fixture.restart();
  ({ page } = await fixture.open());
  page.setDefaultTimeout(FACTORY_ACCEPTANCE_ACTION_BUDGET_MS);
  await expect(page.getByRole("banner", { name: "Code60", exact: true })).toBeVisible();
  await expect
    .poll(async () => (await page.evaluate(() => window.code60.snapshot())).database)
    .toBe(join(fixture.directory, "projects.sqlite"));
  return { fixture, page };
}

test.describe.configure({ timeout: FACTORY_ACCEPTANCE_JOURNEY_BUDGET_MS });

test.describe("Factory acceptance: four questions", () => {
  test("what needs me: the Alerts bell in one click, the Inbox row in two", async ({ browser }) => {
    const { fixture, page } = await seededLine(browser);
    try {
      const title = `Spec needs attention: ${STOPPED}`;
      for (const start of STARTS) {
        await test.step(`from ${start.name}`, async () => {
          await startOn(page, start);
          const bell = new Clicks();
          await bell.click(page.locator(".product-utilities .alert-bell-trigger"));
          const popover = page.getByRole("dialog", { name: "Alerts" });
          await expect(popover.locator(".alert-item-title")).toContainText([title]);
          expect(bell.count).toBe(1);
          await page.keyboard.press("Escape");
          await expect(popover).toHaveCount(0);

          await startOn(page, start);
          const inbox = new Clicks();
          await sidebarRow(page, inbox, "Inbox");
          await expect(
            page
              .getByRole("main", { name: "Inbox", exact: true })
              .getByRole("button", { name: title, exact: true }),
          ).toBeVisible();
          expect(inbox.count).toBe(2);
        });
      }
    } finally {
      await fixture.close();
    }
  });

  test("where is spec X: the Factory row's line lists it under its stage in two clicks", async ({
    browser,
  }) => {
    const { fixture, page } = await seededLine(browser);
    try {
      for (const start of STARTS) {
        await test.step(`from ${start.name}`, async () => {
          await startOn(page, start);
          const clicks = new Clicks();
          await sidebarRow(page, clicks, "Factory");
          // Factory has no tabs: it opens straight on its line.
          await expect(factoryPage(page).getByRole("tab")).toHaveCount(0);
          // A spec that needs attention stays on the stage where it stopped, marked.
          await specProject(stage(page, STOPPED_STAGE), STOPPED);
          await expect(specRow(stage(page, STOPPED_STAGE), STOPPED)).toContainText(
            "Needs attention",
          );
          // A title past 25 characters is cut short on its card, with an ellipsis. A draft sits
          // on its next step to write.
          await expect(specRow(stage(page, DRAFT_STAGE), DRAFT)).toContainText(
            "Write the onboarding guid…",
          );
          await specProject(stage(page, DRAFT_STAGE), DRAFT);
          expect(clicks.count).toBe(2);
        });
      }
    } finally {
      await fixture.close();
    }
  });

  test("why did it stop and who has it: the title on the line opens the stage it stopped in, in one click", async ({
    browser,
  }) => {
    const { fixture, page } = await seededLine(browser);
    try {
      const activity = async () => {
        const spec = page.getByRole("main", { name: "Specs", exact: true });
        await expect(spec.getByRole("region", { name: STOPPED, exact: true })).toBeVisible();
        // The spec opens on the tab of the stage where it stopped.
        await expect(spec.locator("#spec-tab-factory-building")).toHaveAttribute(
          "aria-selected",
          "true",
        );
        // Why it stopped and who has it: the Factory's note, escalated to the person.
        const answers = spec.locator("dl[aria-label='Needs attention']");
        const answer = (term: string) =>
          answers.locator("div").filter({ has: page.getByRole("term").filter({ hasText: term }) });
        await expect(answer("Detected").getByRole("definition")).toHaveText(NOTE);
        await expect(answer("Escalated to").getByRole("definition")).toHaveText("You");
        // The run: the build the Factory started, on Activity under the stages.
        await spec.locator("#spec-tab-activity").click();
        await expect(spec.locator(".spec-activity .spec-timeline li")).toContainText([
          "Started build 1.",
        ]);
      };

      // From the line itself, one click: the spec's title.
      await openFactory(page);
      const fromLine = new Clicks();
      await fromLine.click(
        stage(page, STOPPED_STAGE).getByRole("button", {
          name: STOPPED,
          exact: true,
        }),
      );
      await activity();
      expect(fromLine.count).toBe(1);

      for (const start of STARTS) {
        await test.step(`from ${start.name}`, async () => {
          // Through the sidebar: the menu button, the Factory row, then the title.
          await startOn(page, start);
          const sidebar = new Clicks();
          await sidebarRow(page, sidebar, "Factory");
          await sidebar.click(
            stage(page, STOPPED_STAGE).getByRole("button", {
              name: STOPPED,
              exact: true,
            }),
          );
          await activity();
          expect(sidebar.count).toBe(3);

          // Through the Alerts bell: the bell, then the spec's alert.
          await startOn(page, start);
          const bell = new Clicks();
          await bell.click(page.locator(".product-utilities .alert-bell-trigger"));
          await bell.click(
            page
              .getByRole("dialog", { name: "Alerts" })
              .locator(".alert-item-link")
              .filter({ hasText: `Spec needs attention: ${STOPPED}` }),
          );
          await activity();
          expect(bell.count).toBe(2);
        });
      }
    } finally {
      await fixture.close();
    }
  });

  test("what landed this week: the line's Done stage, newest first, in two clicks", async ({
    browser,
  }) => {
    const { fixture, page } = await seededLine(browser);
    try {
      for (const start of STARTS) {
        await test.step(`from ${start.name}`, async () => {
          await startOn(page, start);
          const clicks = new Clicks();
          await sidebarRow(page, clicks, "Factory");
          const done = stage(page, "10 Done");
          // Newest first. The stage lists every done spec; it has no "this week" cut.
          await expect(done.getByRole("listitem").locator(".factory-line-open")).toHaveText([
            LANDED,
            LANDED_LONG_AGO,
          ]);
          await specProject(done, LANDED);
          expect(clicks.count).toBe(2);
        });
      }
    } finally {
      await fixture.close();
    }
  });
});
