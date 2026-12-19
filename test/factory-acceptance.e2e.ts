// The factory-first rebuild's acceptance test: each of four questions a person asks of the
// Factory is answered a fixed number of clicks from any page. Each test starts on several pages
// and counts the clicks to the answer. In a desktop-sized window, as here, the product navigation
// is docked beside the page, so a sidebar row costs one click.
import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, type Route, test } from "@playwright/test";
import {
  createDatabase,
  onboard,
  openChat,
  openFactory,
  openProject,
  openSettingsPage,
  openSystemPage,
  pickerLabel,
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

/** Opens a start page and checks the docked navigation shows, as a person finds it. */
async function startOn(page: Page, start: (typeof STARTS)[number]) {
  await start.open(page);
  await expect(page.locator("#navigation-dock-button")).toHaveAttribute("aria-expanded", "true");
}

/** A sidebar row, the way a person reaches it: the row in the docked navigation. */
async function sidebarRow(page: Page, clicks: Clicks, name: string) {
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
    await editor.getByRole("button", { name: "Create", exact: true }).click();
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
  test("what needs me: the Alerts bell or the Inbox row, in one click", async ({ browser }) => {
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
          expect(inbox.count).toBe(1);
        });
      }
    } finally {
      await fixture.close();
    }
  });

  test("where is spec X: the Factory row's line lists it under its stage in one click", async ({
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
          expect(clicks.count).toBe(1);
        });
      }
    } finally {
      await fixture.close();
    }
  });

  for (const change of ["database switch", "last project removal"]) {
    test(`the spec error stays dismissible after a ${change}`, async ({ browser }) => {
      const { fixture, page } = await seededLine(browser);
      try {
        await openFactory(page);
        await stage(page, STOPPED_STAGE)
          .getByRole("button", { name: STOPPED, exact: true })
          .click();
        const details = page.getByRole("dialog", { name: STOPPED, exact: true });
        await expect(details.getByText(NOTE, { exact: true })).toBeVisible();
        const before = await page.evaluate(() => window.code60.snapshot());
        if (change === "database switch") {
          // Use the browser session so the gateway can ask it to confirm replacement.
          const replace = async () => {
            const chooser = page.getByRole("dialog", { name: "Create database", exact: true });
            await pickerLabel(chooser, fixture.directory).click();
            await chooser
              .getByLabel("Database filename", { exact: true })
              .fill("replacement.sqlite");
            await chooser.getByRole("button", { name: "Create database", exact: true }).click();
            await page.getByRole("button", { name: "Replace database", exact: true }).click();
          };
          await Promise.all([
            page.evaluate(
              (epoch) => window.code60.connectDatabase("create", epoch),
              before.databaseEpoch,
            ),
            replace(),
          ]);
          await expect
            .poll(async () => (await page.evaluate(() => window.code60.snapshot())).databaseEpoch)
            .not.toBe(before.databaseEpoch);
        } else {
          await page.evaluate(({ path, epoch }) => window.code60.removeProject(path, epoch), {
            path: join(fixture.directory, PROJECT),
            epoch: before.databaseEpoch,
          });
          expect((await page.evaluate(() => window.code60.snapshot())).databaseEpoch).toBe(
            before.databaseEpoch,
          );
        }
        await expect(page.locator("#panel-factory .welcome")).toContainText("Open a project");
        const error = page.getByRole("dialog", { name: "Spec", exact: true });
        await expect(error.getByRole("alert")).toContainText("Could not read the spec.");
        await expect(error.getByRole("tab")).toHaveCount(0);
        await expect(error).not.toContainText(NOTE);
        await expect(details).toHaveCount(0);
        const close = error.getByRole("button", { name: "Close", exact: true });
        await expect(close).toBeFocused();
        await close.click();
        await expect(error).toHaveCount(0);
        await expect(page.locator("#panel-factory")).toBeVisible();
        await expect(page.locator("#panel-specs")).toBeHidden();
      } finally {
        await fixture.close();
      }
    });
  }

  test("a pending or failed spec read keeps Factory behind a dismissible dialog", async ({
    browser,
  }) => {
    const { fixture, page } = await seededLine(browser);
    try {
      await openFactory(page);
      const reads: Route[] = [];
      await page.route("**/api/operation", async (route) => {
        const { operation, value } = route.request().postDataJSON();
        if (operation === "plugin-call" && value.plugin === "specs" && value.method === "get")
          reads.push(route);
        else await route.continue();
      });
      const title = stage(page, STOPPED_STAGE).getByRole("button", { name: STOPPED, exact: true });
      const dialog = page.getByRole("dialog", { name: "Spec", exact: true });
      const close = dialog.getByRole("button", { name: "Close", exact: true });
      const chats = page.getByRole("tab", { name: "Chats", exact: true });
      const bounds = await chats.boundingBox();
      if (!bounds) throw new Error("Missing Chats navigation");
      for (const failure of [false, true]) {
        await title.click();
        await expect(dialog.getByRole("status")).toHaveText("Reading the spec…");
        await expect(close).toBeFocused();
        await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        await expect(page.locator("#panel-factory")).toBeVisible();
        await expect(dialog).toBeVisible();
        await expect(page.locator("#panel-specs")).toBeHidden();
        await expect.poll(() => reads.length).toBe(1);
        const read = reads.shift();
        if (!read) throw new Error("Missing spec read");
        if (failure) {
          await read.fulfill({ status: 409, json: { error: "Unavailable" } });
          await expect(dialog.getByRole("alert")).toContainText("Could not read the spec.");
          await expect(dialog.getByRole("tab")).toHaveCount(0);
          await close.click();
        } else {
          await page.keyboard.press("Escape");
          await expect(dialog).toBeHidden();
          await read.continue();
        }
        await expect(dialog).toBeHidden();
        await expect(title).toBeFocused();
        await expect(page.locator("#panel-specs")).toBeHidden();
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
      const activity = async (spec: Locator) => {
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

      const fromFactory = async () => {
        const dialog = page.getByRole("dialog", { name: STOPPED, exact: true });
        await expect(dialog).toBeVisible();
        await expect(page.locator("#panel-factory")).toBeVisible();
        await expect(page.locator("#panel-specs")).toBeHidden();
        await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(dialog.locator(":focus")).toHaveCount(1);
        await page.keyboard.press("Shift+Tab");
        await expect(dialog.locator(":focus")).toHaveCount(1);
        await activity(dialog);
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        await expect(
          stage(page, STOPPED_STAGE).getByRole("button", { name: STOPPED, exact: true }),
        ).toBeFocused();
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
      await fromFactory();
      expect(fromLine.count).toBe(1);

      await stage(page, "10 Done").locator(".factory-line-list").click();
      const list = page.getByRole("dialog", { name: "Done (2)" });
      const search = list.getByPlaceholder("Search by title");
      await search.fill("saved");
      const title = list.getByRole("button", { name: LANDED, exact: true });
      await title.click();
      const details = page.getByRole("dialog", { name: LANDED, exact: true });
      await expect(details).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(details).toBeHidden();
      await expect(search).toHaveValue("saved");
      await expect(title).toBeFocused();
      await list.getByRole("button", { name: "Close", exact: true }).click();

      for (const start of STARTS) {
        await test.step(`from ${start.name}`, async () => {
          // Through the sidebar: the Factory row, then the title.
          await startOn(page, start);
          const sidebar = new Clicks();
          await sidebarRow(page, sidebar, "Factory");
          await sidebar.click(
            stage(page, STOPPED_STAGE).getByRole("button", {
              name: STOPPED,
              exact: true,
            }),
          );
          await fromFactory();
          expect(sidebar.count).toBe(2);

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
          const spec = page.getByRole("main", { name: "Specs", exact: true });
          await expect(spec.getByRole("region", { name: STOPPED, exact: true })).toBeVisible();
          await activity(spec);
          expect(bell.count).toBe(2);
        });
      }
    } finally {
      await fixture.close();
    }
  });

  test("what landed this week: the line's Done stage, newest first, in one click", async ({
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
          expect(clicks.count).toBe(1);
        });
      }
    } finally {
      await fixture.close();
    }
  });
});
