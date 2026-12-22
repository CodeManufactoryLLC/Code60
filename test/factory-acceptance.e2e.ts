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
/** Where the seeded specs sit: a stopped build on Active and a draft. */
const STOPPED_STAGE = "4 Active";
const DRAFT_STAGE = "1 Draft";
const stage = (page: Page, name: string) =>
  factoryPage(page).getByRole("region", { name, exact: true });
/** A spec on the line, named by its title alone; its project shows when the title is hovered. */
const specRow = (region: Locator, title: string) =>
  region
    .getByRole("listitem")
    .filter({ has: region.page().getByRole("button", { name: title, exact: true }) });
/** The counts and logo start at the left edge. Actions sits above the donut. */
async function expectCardFooter(card: Locator, hasTokens: boolean) {
  const selectors = [
    ...(hasTokens ? [".factory-line-tokens"] : []),
    ".factory-line-agents",
    ".factory-line-provider-logo img",
  ];
  const boxOf = async (selector: string) => {
    const element = card.locator(selector);
    await expect(element).toBeVisible();
    const box = await element.boundingBox();
    if (!box) throw new Error(`Missing ${selector}`);
    return box;
  };
  const footer = await boxOf(".factory-line-spec-foot");
  const gap = await card
    .locator(".factory-line-spec-foot")
    .evaluate((element) => Number.parseFloat(getComputedStyle(element).columnGap));
  let left = footer.x;
  const menu = await boxOf(".factory-line-spec-controls svg path");
  const pie = await boxOf(".factory-line-spec-foot .factory-line-play");
  const centerY = pie.y + pie.height / 2;
  for (const selector of selectors) {
    const box = await boxOf(selector);
    expect(Math.abs(box.x - left)).toBeLessThan(1);
    left = box.x + box.width + gap;
    expect(Math.abs(box.y + box.height / 2 - centerY)).toBeLessThan(1);
  }
  expect(pie.x).toBeGreaterThanOrEqual(left - 1);
  const icon = await boxOf(".factory-line-agents svg");
  expect(Math.abs(icon.y + icon.height / 2 - centerY)).toBeLessThan(1);
  expect(menu.y + menu.height).toBeLessThan(pie.y);
  expect(Math.abs(menu.x + menu.width / 2 - pie.x - pie.width / 2)).toBeLessThan(1);
}

/** The project a spec's title names when hovered. */
const specProject = (region: Locator, title: string) =>
  expect(region.getByRole("button", { name: title, exact: true })).toHaveAttribute(
    "title",
    `${title}\nProject: ${PROJECT}`,
  );

/** Cross both boundaries. Chromium can send focus to browser controls outside a native dialog. */
async function expectSpecFocusWrap(dialog: Locator) {
  const page = dialog.page();
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  expect(
    await dialog.evaluate((root) => {
      const stops = Array.from(root.querySelectorAll<HTMLElement>("*")).filter(
        (element) =>
          element.tabIndex >= 0 &&
          !element.matches(":disabled") &&
          !element.closest("[inert]") &&
          element.checkVisibility({ visibilityProperty: true }),
      );
      return document.hasFocus() && document.activeElement === stops.at(-1);
    }),
  ).toBe(true);
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.hasFocus())).toBe(true);
  await expect(close).toBeFocused();
}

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
async function seededLine(browser: Parameters<typeof browserApp>[0], extraDone: string[] = []) {
  const fixture = await browserApp(browser);
  const repo = join(fixture.directory, PROJECT);
  await mkdir(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  commitFixture(repo);
  let { page } = await fixture.open();
  page.setDefaultTimeout(FACTORY_ACCEPTANCE_ACTION_BUDGET_MS);
  await onboard(page);
  await createDatabase(page, fixture.directory);
  // Wait for activation without leaving the session that created the database.
  await expect
    .poll(async () => (await page.evaluate(() => window.code60.snapshot())).database)
    .toBe(join(fixture.directory, "projects.sqlite"));
  await expect(factoryPage(page).getByRole("button", { name: "Open Project" })).toBeVisible();
  await openProject(page, fixture.directory, PROJECT);
  for (const title of [STOPPED, DRAFT, LANDED, LANDED_LONG_AGO, ...extraDone]) {
    await openFactory(page);
    await page
      .locator("#panel-factory")
      .getByRole("region", { name: "1 Draft", exact: true })
      .getByRole("button", { name: "Add spec", exact: true })
      .click();
    const editor = page.getByRole("dialog", { name: "New spec", exact: true });
    await editor.getByLabel("Name", { exact: true }).fill(title);
    await editor.getByRole("button", { name: "Create", exact: true }).click();
    await expect(
      page
        .getByRole("dialog", { name: title, exact: true })
        .getByRole("main", { name: "Specs", exact: true }),
    ).toBeVisible();
    await expect(page.locator("#panel-factory")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog.factory-spec-modal")).toHaveCount(0);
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
    for (const title of extraDone) expect(move.run("done", at(DAY), repo, title).changes).toBe(1);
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
        JSON.stringify({
          attempts: 1,
          startedAt: at(2 * 60 * 60 * 1000),
          note: NOTE,
          // Relay's window expired while offline. Startup must move the stop to the person.
          escalation: {
            itemId: `spec:${stopped.specId}:attention:${now - 60 * 60 * 1000}`,
            holder: "relay",
            since: at(50 * 60 * 1000),
            movesAt: at(30 * 60 * 1000),
            delivered: true,
            history: [
              { holder: `spec:${stopped.specId}`, at: at(60 * 60 * 1000), why: "start" },
              { holder: "relay", at: at(50 * 60 * 1000), why: "timeout" },
            ],
          },
        }),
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

  test("card and header text resist selection and only the stage name opens the list", async ({
    browser,
  }) => {
    const { fixture, page } = await seededLine(browser);
    try {
      await openFactory(page);
      const draft = stage(page, DRAFT_STAGE);
      const number = draft.locator(".factory-line-number");
      await expect(number).toHaveCSS("user-select", "none");
      await expect(draft.locator(".factory-line-count")).toHaveCSS("user-select", "none");
      await expect(specRow(draft, DRAFT).locator(".factory-line-open")).toHaveCSS(
        "user-select",
        "none",
      );
      await number.click();
      await expect(page.locator(".factory-stage-modal")).toHaveCount(0);
      await draft.getByRole("button", { name: "Draft", exact: true }).click();
      await expect(page.locator(".factory-stage-modal")).toBeVisible();
    } finally {
      await fixture.close();
    }
  });

  test("Factory dialogs stay inside the panel and dim the whole window as the sidebar changes", async ({
    browser,
  }) => {
    const { fixture, page } = await seededLine(browser);
    try {
      await page.setViewportSize({ width: 1600, height: 860 });
      await openFactory(page);
      const draft = stage(page, DRAFT_STAGE);
      const panel = page.locator("#panel-factory");
      const check = async (dialog: Locator, fills = false) => {
        await expect(dialog).toBeVisible();
        await expect
          .poll(async () => {
            const area = await panel.boundingBox();
            const box = await dialog.boundingBox();
            if (!area || !box) return false;
            const left = box.x - area.x;
            const top = box.y - area.y;
            const right = area.width - box.width - left;
            const bottom = area.height - box.height - top;
            return (
              Math.min(left, right, top, bottom) >= 47 &&
              Math.abs(left - right) < 1 &&
              Math.abs(top - bottom) < 1 &&
              (!fills || Math.max(left, right, top, bottom) <= 49)
            );
          })
          .toBe(true);
        await expect
          .poll(() =>
            dialog.evaluate((el) => {
              const { inset, backgroundColor, opacity } = getComputedStyle(el, "::backdrop");
              return { inset, backgroundColor, opacity };
            }),
          )
          .toEqual({ inset: "0px", backgroundColor: "rgba(0, 0, 0, 0.6)", opacity: "1" });
      };
      await draft.getByRole("button", { name: "Add spec" }).click();
      await check(page.getByRole("dialog", { name: "New spec", exact: true }));
      await page.keyboard.press("Escape");
      await draft.locator(".factory-line-list").click();
      await check(page.locator("dialog.factory-stage-modal"));
      await page.keyboard.press("Escape");
      await specRow(draft, DRAFT).locator(".factory-line-open").click();
      const spec = page.locator("dialog.factory-spec-modal:has(.specs-workspace)");
      await check(spec, true);
      await page.setViewportSize({ width: 730, height: 680 });
      await check(spec, true);
      await page.setViewportSize({ width: 1860, height: 1100 });
      await check(spec, true);
    } finally {
      await fixture.close();
    }
  });

  test("a card without tokens left-aligns the agent count and provider logo", async ({
    browser,
  }) => {
    const { fixture, page } = await seededLine(browser);
    try {
      await openFactory(page);
      const card = specRow(stage(page, DRAFT_STAGE), DRAFT);
      const agents = card.locator(".factory-line-agents");
      await expect(agents).toHaveText("0");
      await expect(agents.locator("svg")).toBeVisible();
      await agents.hover();
      await expect(agents).toHaveAttribute("title", "0 agents currently working");
      await expect(card.locator(".factory-line-tokens")).toHaveCount(0);
      await expect(card.locator(".factory-line-provider-logo")).toHaveAttribute("title", "Claude");
      await expectCardFooter(card, false);
    } finally {
      await fixture.close();
    }
  });

  test("card footer items share a centerline and Actions sits directly above the donut", async ({
    browser,
  }) => {
    const { fixture, page } = await seededLine(browser);
    try {
      await openFactory(page);
      const card = specRow(stage(page, DRAFT_STAGE), DRAFT);
      const specId = await card.getAttribute("data-spec-id");
      await page.route("**/api/operation", async (route) => {
        const { operation, value } = route.request().postDataJSON();
        if (operation === "plugin-call" && value.plugin === "factory" && value.method === "tokens")
          return route.fulfill({ json: { specs: [{ specId, totalTokens: 320000 }] } });
        await route.continue();
      });
      // The initial token read happens as soon as the Factory page mounts.
      await page.reload();
      await openFactory(page);
      await expectCardFooter(card, true);
      const fontOf = (element: Element) => {
        const { fontFamily, fontSize, fontWeight, letterSpacing, fontVariantNumeric } =
          getComputedStyle(element);
        return { fontFamily, fontSize, fontWeight, letterSpacing, fontVariantNumeric };
      };
      const tokens = await card.locator(".factory-line-tokens").evaluate(fontOf);
      const agents = card.locator(".factory-line-agents");
      expect(await agents.evaluate(fontOf)).toEqual(tokens);
      for (const icon of [
        card.locator(".factory-line-tokens svg"),
        agents.locator("svg"),
        card.locator(".factory-line-provider-logo img"),
      ]) {
        await expect(icon).toHaveCSS("width", tokens.fontSize);
        await expect(icon).toHaveCSS("height", tokens.fontSize);
      }
    } finally {
      await fixture.close();
    }
  });

  test("stage backgrounds and rounded spec cards share the glass effect", async ({ browser }) => {
    const { fixture, page } = await seededLine(browser);
    try {
      await openFactory(page);
      await expect(factoryPage(page).locator(".factory-line-card")).toHaveCount(7);
      const draft = stage(page, DRAFT_STAGE);
      const card = specRow(draft, DRAFT);
      await expect(card).toBeVisible();
      for (const column of [draft, stage(page, "2 Ready")]) {
        await expect(column.locator(".factory-line-card")).toHaveCSS("backdrop-filter", /blur/);
        await expect(column.locator(".cds--cc--card-node__title")).toHaveCSS(
          "backdrop-filter",
          "none",
        );
      }
      await expect(card).toHaveCSS("backdrop-filter", /blur/);
      await expect(card).toHaveCSS("border-radius", "12px");
      const approval = draft.locator(".factory-line-draft-count");
      await expect(approval).toBeVisible();
      expect(await approval.evaluate((label) => label.scrollWidth <= label.clientWidth)).toBe(true);
    } finally {
      await fixture.close();
    }
  });

  test("a long stack scrolls below its header without moving either row", async ({ browser }) => {
    const { fixture, page } = await seededLine(browser, ["Third", "Fourth", "Fifth"]);
    try {
      await page.setViewportSize({ width: 1600, height: 720 });
      await openFactory(page);
      const factory = factoryPage(page);
      const draft = stage(page, DRAFT_STAGE);
      const done = stage(page, "7 Done");
      const list = done.locator(".factory-line-specs");
      const header = done.locator("h2");
      const expectMatchingEdges = async (column: Locator) => {
        const bar = await column.locator(".cds--cc--card-node__title").boundingBox();
        const card = await column.locator(".factory-line-spec").first().boundingBox();
        if (!bar || !card) throw new Error("Missing card or stage header");
        expect(Math.abs(card.x - bar.x)).toBeLessThan(1);
        expect(Math.abs(card.width - bar.width)).toBeLessThan(1);
      };
      await expect(list).toBeVisible();
      await expectMatchingEdges(draft);
      const topGap = await draft.locator(".cds--cc--card-node__title").evaluate((title) => {
        const board = title.closest(".factory-page");
        if (!board) throw new Error("Missing Factory board");
        return title.getBoundingClientRect().top - board.getBoundingClientRect().top;
      });
      expect(topGap).toBe(48);
      const first = await draft.boundingBox();
      const second = await done.boundingBox();
      const heading = await header.boundingBox();
      if (!first || !second || !heading) throw new Error("Missing stage layout");
      expect(Math.abs(first.height - second.height)).toBeLessThan(1);
      expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
      const secondCard = list.locator(".factory-line-spec").nth(1);
      await expect(secondCard).toHaveCSS("border-bottom-left-radius", "12px");
      await done.locator(".factory-line-toggle").click();
      await expect(secondCard).toHaveCSS("border-radius", "12px");
      await expect.poll(() => list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      // Stage scrollbars use the same visible Carbon thumb before and after hover.
      const thumb = () =>
        list.evaluate(
          (element) => getComputedStyle(element, "::-webkit-scrollbar-thumb").backgroundColor,
        );
      await draft.hover();
      const color = await thumb();
      expect(color).not.toBe("rgba(0, 0, 0, 0)");
      const width = await list.evaluate((el) => el.clientWidth);
      await header.hover();
      expect(await thumb()).toBe(color);
      await list.hover();
      await expectMatchingEdges(done);
      expect(await list.evaluate((el) => el.clientWidth)).toBe(width);
      await page.mouse.wheel(0, 500);
      await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      expect(await factory.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
      expect(await draft.boundingBox()).toEqual(first);
      expect(await done.boundingBox()).toEqual(second);
      expect(await header.boundingBox()).toEqual(heading);
    } finally {
      await fixture.close();
    }
  });

  test("stage chevrons follow the gate and toggle only stacks", async ({ browser }) => {
    const { fixture, page } = await seededLine(browser);
    try {
      await openFactory(page);
      const line = factoryPage(page);
      await expect(line.locator(".factory-line-gate + .factory-line-toggle")).toHaveCount(7);
      const empty = line.locator('.factory-line-place[data-stage="ready"] .factory-line-toggle');
      await expect(empty).toBeVisible();
      await expect(empty).toBeDisabled();
      const single = stage(page, DRAFT_STAGE).locator(".factory-line-toggle");
      await expect(single).toBeVisible();
      await expect(single).toBeDisabled();
      const done = stage(page, "7 Done").locator(".factory-line-toggle");
      await expect(done).toHaveAttribute("aria-expanded", "false");
      await done.click();
      await expect(done).toHaveAttribute("aria-expanded", "true");
      await done.click();
      await expect(done).toHaveAttribute("aria-expanded", "false");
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
          // The browser truncates the full title only when it overflows the card.
          const title = specRow(stage(page, DRAFT_STAGE), DRAFT).locator(".factory-line-open");
          await expect(title).toHaveText(DRAFT);
          await expect(title).toHaveCSS("text-overflow", "ellipsis");
          await expect(title).toHaveCSS("flex-grow", "1");
          await specProject(stage(page, DRAFT_STAGE), DRAFT);
          expect(clicks.count).toBe(1);
        });
      }
    } finally {
      await fixture.close();
    }
  });

  test("opening another project's card preserves the current chat and opens Play in the spec dialog", async ({
    browser,
  }) => {
    const { fixture, page } = await seededLine(browser);
    try {
      const other = "current-project";
      const repo = join(fixture.directory, other);
      await mkdir(repo);
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
      commitFixture(repo);
      await openProject(page, fixture.directory, other);
      const chat = page
        .locator(
          `cds-aichat-history-panel-menu[data-history-group="${other}"] cds-aichat-history-panel-item`,
        )
        .first();
      await chat.click();
      await expect(chat).toHaveAttribute("selected", "");
      const id = await chat.getAttribute("id");
      if (!id) throw new Error("Missing current chat");
      await openFactory(page);
      // The Chats navigation command opens Relay. Observe the mounted chat panel in place.
      const current = page.locator("#panel-chat");
      const selected = await chat.getAttribute("selected");
      await expect(current).toHaveAttribute("aria-labelledby", id);
      const building = stage(page, STOPPED_STAGE);
      await specProject(building, STOPPED);
      const title = building.getByRole("button", { name: STOPPED, exact: true });
      await title.click();
      const dialog = page.getByRole("dialog", { name: STOPPED, exact: true });
      await expect(dialog.getByText(NOTE, { exact: true })).toBeVisible();
      await expect(current).toHaveAttribute("aria-labelledby", id);
      await expectSpecFocusWrap(dialog);
      // Ask and Go to chat are global shortcuts.
      for (const key of ["ControlOrMeta+k", "g", "c"]) {
        await page.keyboard.press(key);
        await expect(dialog.locator(":focus")).toHaveCount(1);
        await expect(page.locator("#ask-drawer")).toBeHidden();
        await expect(page.locator("#panel-factory")).toBeVisible();
        await expect(page.locator("#panel-specs")).toBeHidden();
      }
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(title).toBeFocused();
      await expect(current).toHaveAttribute("aria-labelledby", id);
      expect(await chat.getAttribute("selected")).toBe(selected);

      await specRow(stage(page, DRAFT_STAGE), DRAFT).locator("button.factory-line-play").click();
      await expect(
        page.getByRole("dialog", { name: DRAFT, exact: true }).getByRole("main", {
          name: "Specs",
          exact: true,
        }),
      ).toBeVisible();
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
        const owner = page.getByRole("complementary", { name: "Work Owner", exact: true });
        await expect(owner).toBeVisible();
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
        await expect(owner).toHaveCount(0);
        const close = error.getByRole("button", { name: "Close", exact: true });
        await expect(close).toBeFocused();
        await close.click();
        await expect(error).toHaveCount(0);
        await expect(factoryPage(page)).toBeFocused();
        await expect(page.locator("#panel-factory")).toBeVisible();
        await expect(page.locator("#panel-specs")).toBeHidden();
      } finally {
        await fixture.close();
      }
    });
  }

  test("focus stays in the spec dialog when a refresh fails or its project disappears", async ({
    browser,
  }) => {
    const { fixture, page } = await seededLine(browser);
    try {
      // Keep the line mounted when the selected project disappears.
      const other = "remaining-project";
      const repo = join(fixture.directory, other);
      await mkdir(repo);
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
      commitFixture(repo);
      await openProject(page, fixture.directory, other);
      await openFactory(page);
      const title = stage(page, STOPPED_STAGE).getByRole("button", { name: STOPPED, exact: true });
      const details = page.getByRole("dialog", { name: STOPPED, exact: true });
      const focusTab = async () => {
        await title.click();
        const tab = details.locator('[data-stage="factory-building"]');
        await tab.focus();
        await expect(tab).toBeFocused();
      };
      const dismissError = async (target: Locator) => {
        const error = page.getByRole("dialog", { name: "Spec", exact: true });
        await expect(error.getByRole("alert")).toContainText("Could not read the spec.");
        await expect(error.getByRole("tab")).toHaveCount(0);
        await expect(error).not.toContainText(NOTE);
        await expectSpecFocusWrap(error);
        await page.keyboard.press("Escape");
        await expect(error).toHaveCount(0);
        await expect(target).toBeFocused();
      };

      await focusTab();
      const failRead = async (route: Route) => {
        const { operation, value } = route.request().postDataJSON();
        if (operation === "plugin-call" && value.plugin === "specs" && value.method === "get")
          await route.fulfill({ status: 409, json: { error: "Unavailable" } });
        else await route.continue();
      };
      await page.route("**/api/operation", failRead);
      // Updating the draft triggers a specs refresh without moving the stopped spec's launcher.
      const epoch = await page.evaluate(async (name) => {
        const { databaseEpoch } = await window.code60.snapshot();
        if (databaseEpoch === undefined) throw new Error("No database");
        const { specs } = await window.code60.pluginCall("specs", "listAll", { databaseEpoch });
        const spec = specs.find((entry) => entry.title === name);
        if (!spec) throw new Error("Missing spec");
        const { id, projectId, revision } = spec;
        await window.code60.pluginCall("specs", "addContext", {
          databaseEpoch,
          projectId,
          id,
          revision,
          item: { kind: "note", title: "Export", text: "Include column names." },
        });
        return databaseEpoch;
      }, DRAFT);
      await dismissError(title);
      await page.unroute("**/api/operation", failRead);

      await focusTab();
      await page.evaluate(({ path, epoch }) => window.code60.removeProject(path, epoch), {
        path: join(fixture.directory, PROJECT),
        epoch,
      });
      await dismissError(factoryPage(page));
    } finally {
      await fixture.close();
    }
  });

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
      const building = stage(page, STOPPED_STAGE);
      const list = page.locator("dialog.factory-stage-modal");
      const dialog = page.getByRole("dialog", { name: "Spec", exact: true });
      const close = dialog.getByRole("button", { name: "Close", exact: true });
      const chats = page.getByRole("tab", { name: "Chats", exact: true });
      const bounds = await chats.boundingBox();
      if (!bounds) throw new Error("Missing Chats navigation");
      for (const fromList of [false, true]) {
        if (fromList) {
          await building.locator(".factory-line-list").click();
          await list.getByPlaceholder("Search by title").fill("export");
        }
        const title = (fromList ? list : building).getByRole("button", {
          name: STOPPED,
          exact: true,
        });
        for (const failure of [false, true]) {
          await title.click();
          await expect(dialog.getByRole("status")).toHaveText("Reading the spec…");
          await expectSpecFocusWrap(dialog);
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
            await close.focus();
            await expectSpecFocusWrap(dialog);
          }
          if (fromList === failure) await page.keyboard.press("Escape");
          else await close.click();
          await expect(dialog).toBeHidden();
          if (!failure) await read.continue();
          await expect(title).toBeFocused();
          await expect(page.locator("#panel-specs")).toBeHidden();
        }
        if (fromList) {
          await expect(list.getByPlaceholder("Search by title")).toHaveValue("export");
          await page.keyboard.press("Escape");
          await expect(list).toHaveCount(0);
        }
      }
    } finally {
      await fixture.close();
    }
  });

  test("returns to the scrolled line and filtered list even when a live move removes the title", async ({
    browser,
  }) => {
    const extra = Array.from({ length: 7 }, (_, i) => `Saved report ${i}`);
    const { fixture, page } = await seededLine(browser, extra);
    try {
      await openFactory(page);
      await page.setViewportSize({ width: 860, height: 500 });
      const factory = factoryPage(page);
      const offset = (view: Locator) => view.evaluate((element) => element.scrollTop);
      const move = (name: string) =>
        page.evaluate(async (title) => {
          const { databaseEpoch } = await window.code60.snapshot();
          if (databaseEpoch === undefined) throw new Error("No database");
          const { boards } = await window.code60.pluginCall("tasks", "listAll", { databaseEpoch });
          const board = boards[0];
          const task = board?.tasks.find((row) => row.name === title);
          if (!board || !task) throw new Error("Missing task");
          await window.code60.pluginCall("tasks", "move", {
            databaseEpoch,
            projectId: board.projectId,
            id: task.id,
            revision: task.revision,
            to: "ready",
          });
        }, name);
      const lineTitle = stage(page, STOPPED_STAGE).getByRole("button", {
        name: STOPPED,
        exact: true,
      });
      await lineTitle.scrollIntoViewIfNeeded();
      const lineOffset = await offset(factory);
      expect(lineOffset).toBeGreaterThan(0);
      const details = page.getByRole("dialog", { name: STOPPED, exact: true });
      await lineTitle.click();
      await expectSpecFocusWrap(details);
      await details.getByRole("button", { name: "Close", exact: true }).click();
      await expect(lineTitle).toBeFocused();
      expect(await offset(factory)).toBe(lineOffset);
      await lineTitle.click();
      await expect(details).toBeVisible();
      await move(STOPPED);
      await expect(
        page.locator('.factory-line-place[data-stage="factory-building"] .factory-line-open'),
      ).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(factory).toBeFocused();

      await stage(page, "7 Done").locator(".factory-line-list").click();
      const list = page.locator("dialog.factory-stage-modal");
      const search = list.getByPlaceholder("Search by title");
      await search.fill("saved");
      const results = list.locator(".factory-stage-specs");
      const title = results.getByRole("button", { name: LANDED, exact: true });
      await title.scrollIntoViewIfNeeded();
      const listOffset = await offset(results);
      const pageOffset = await offset(factory);
      expect(listOffset).toBeGreaterThan(0);
      const spec = page.getByRole("dialog", { name: LANDED, exact: true });
      await title.click();
      await expect(spec).toBeVisible();
      await expectSpecFocusWrap(spec);
      for (const key of ["Tab", "Shift+Tab", "ControlOrMeta+k"]) {
        await page.keyboard.press(key);
        await expect(spec.locator(":focus")).toHaveCount(1);
      }
      await page.keyboard.press("Escape");
      await expect(title).toBeFocused();
      await expect(search).toHaveValue("saved");
      await expect(results.locator("button")).toHaveText([...extra, LANDED]);
      expect(await offset(results)).toBe(listOffset);
      expect(await offset(factory)).toBe(pageOffset);
      // Reopen the same result with a failed read. The previous details must be gone.
      const failRead = async (route: Route) => {
        const { operation, value } = route.request().postDataJSON();
        if (operation === "plugin-call" && value.plugin === "specs" && value.method === "get")
          await route.fulfill({ status: 409, json: { error: "Unavailable" } });
        else await route.continue();
      };
      await page.route("**/api/operation", failRead);
      await title.click();
      const error = page.getByRole("dialog", { name: "Spec", exact: true });
      await expect(error.getByRole("alert")).toContainText("Could not read the spec.");
      await expect(error.getByRole("tab")).toHaveCount(0);
      await expect(error).not.toContainText(LANDED);
      await error.getByRole("button", { name: "Close", exact: true }).click();
      await page.unroute("**/api/operation", failRead);
      await expect(title).toBeFocused();
      await expect(search).toHaveValue("saved");
      expect(await offset(results)).toBe(listOffset);
      expect(await offset(factory)).toBe(pageOffset);
      await title.click();
      await expect(spec).toBeVisible();
      await move(LANDED);
      await expect(results.locator("button")).toHaveText(extra);
      await spec.getByRole("button", { name: "Close", exact: true }).click();
      await expect(results).toBeFocused();
      await expect(search).toHaveValue("saved");
      await page.keyboard.press("Escape");
      await expect(list).toHaveCount(0);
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
        await expect(spec.locator('[data-stage="factory-building"]')).toHaveAttribute(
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
        await spec.getByRole("tab", { name: "Activity", exact: true }).click();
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

      await stage(page, "7 Done").locator(".factory-line-list").click();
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
          const spec = page.getByRole("dialog", { name: STOPPED, exact: true });
          await expect(spec.getByRole("main", { name: "Specs", exact: true })).toBeVisible();
          await activity(spec);
          expect(bell.count).toBe(2);
          await page.keyboard.press("Escape");
          await expect(spec).toBeHidden();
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
          const done = stage(page, "7 Done");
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
