import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { openSettingsPage } from "./fixtures/browser-actions.js";
import {
  browserApp,
  createDatabase,
  newProjectSession,
  onboard,
  openProject,
} from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";
import { PROCESS_CONDITION_WAIT_MS } from "./support/budgets.js";

/** Where a row's box and its label's box sit, to see that the dot moves nothing (REQ-011). */
async function rowLayout(row: Locator) {
  return row.evaluate((element) => {
    const box = (target: Element | null | undefined) => {
      const rect = target?.getBoundingClientRect();
      return rect && [rect.x, rect.y, rect.width, rect.height].map((value) => Math.round(value));
    };
    const root = element.shadowRoot;
    return {
      row: box(element),
      name: box(root?.querySelector("[part=name]")),
      actions: box(root?.querySelector("cds-overflow-menu") ?? element.querySelector("[slot]")),
    };
  });
}

/** The dot's painted color, and the color the page resolves `Highlight` to. */
async function dotColors(row: Locator) {
  return row.evaluate((element) => {
    const probe = document.createElement("span");
    probe.style.cssText = "forced-color-adjust:none;background-color:Highlight";
    document.body.append(probe);
    const highlight = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { dot: getComputedStyle(element, "::after").backgroundColor, highlight };
  });
}

/** Sends a scripted turn to the shown chat: the fake agent runs the steps in order. */
async function send(page: Page, steps: unknown[]) {
  const message = page
    .locator(".chat-conversations .chat-surface:visible")
    .getByRole("textbox", { name: "Message", exact: true });
  await message.fill(JSON.stringify(steps));
  await message.press("Enter");
}

/** The accessible names and descriptions Chromium computes for the page's buttons. */
async function accessibleButtons(page: Page) {
  const session = await page.context().newCDPSession(page);
  const { nodes } = (await session.send("Accessibility.getFullAXTree")) as {
    nodes: {
      role?: { value?: string };
      name?: { value?: string };
      description?: { value?: string };
    }[];
  };
  await session.detach();
  return nodes
    .filter((node) => node.role?.value === "button")
    .map((node) => ({ name: node.name?.value ?? "", description: node.description?.value ?? "" }));
}

// It starts the app, restarts it once and waits on several agent turns.
test.describe.configure({ timeout: 4 * PROCESS_CONDITION_WAIT_MS });

test("browser: chat history rows show an unread dot until the chat is opened", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const repo = join(fixture.directory, "alpha");
    await mkdir(repo, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    await writeFile(join(repo, "one.txt"), "one\n");
    execFileSync("git", ["add", "."], { cwd: repo });
    commitFixture(repo);
    const { page } = await fixture.open();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1280, height: 800 });
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "alpha");
    await newProjectSession(page, "alpha");
    const chats = page.locator(
      'cds-aichat-history-panel-menu[data-history-group="alpha"] cds-aichat-history-panel-item',
    );
    await expect(chats).toHaveCount(2);
    const [first, second] = [chats.nth(0), chats.nth(1)];
    const history = page.locator(".chat-history-rail");
    const shots = (name: string) => test.info().outputPath(`unread-${name}.png`);

    // A reply that finishes while another chat is open lights the first chat's row.
    await first.click();
    await expect(first).toHaveAttribute("selected", "");
    const before = await rowLayout(first);
    await send(page, [{ sleep: 1500 }, { message: "Background reply" }]);
    await second.click();
    await expect(second).toHaveAttribute("selected", "");
    await expect(first).toHaveAttribute("data-unread", "", { timeout: PROCESS_CONDITION_WAIT_MS });
    await expect(second).not.toHaveAttribute("data-unread");
    // The dot holds its own space: the row and its actions keep their boxes, and the label
    // starts where it did, though its text may have changed to the chat's new title (REQ-011).
    const after = await rowLayout(first);
    expect(after.row).toEqual(before.row);
    expect(after.actions).toEqual(before.actions);
    expect(after.name?.slice(0, 2)).toEqual(before.name?.slice(0, 2));
    // With the same text, the dot coming and going changes nothing at all.
    const toggled = await first.evaluate((element) => {
      const measure = () =>
        JSON.stringify(
          [element, element.shadowRoot?.querySelector("[part=name]")].map((target) =>
            target?.getBoundingClientRect().toJSON(),
          ),
        );
      const lit = measure();
      element.removeAttribute("data-unread");
      const plain = measure();
      element.setAttribute("data-unread", "");
      return { lit, plain };
    });
    expect(toggled.lit).toBe(toggled.plain);
    // It is named for a screen reader and in the row's tooltip (REQ-009).
    await expect(first).toHaveAttribute("data-tooltip", /Unread messages/);
    const label = (await first.getAttribute("name")) ?? "";
    const described = async () =>
      (await accessibleButtons(page)).filter((button) => button.description === "Unread messages");
    await expect
      .poll(async () => (await described()).map((button) => button.name))
      .toEqual([label]);
    const lit = await dotColors(first);
    expect(lit.dot).not.toBe("rgba(0, 0, 0, 0)");
    await history.screenshot({ path: shots("light") });
    await page.emulateMedia({ colorScheme: "dark" });
    await history.screenshot({ path: shots("dark") });
    await page.evaluate(() => {
      document.documentElement.dataset.monochrome = "on";
    });
    const mono = await dotColors(first);
    expect(mono.dot).not.toBe(lit.dot);
    await history.screenshot({ path: shots("monochrome-dark") });
    await page.emulateMedia({ colorScheme: "light" });
    await history.screenshot({ path: shots("monochrome-light") });
    await page.evaluate(() => {
      delete document.documentElement.dataset.monochrome;
    });
    // Forced colors draw it in the system highlight (REQ-010).
    await page.emulateMedia({ forcedColors: "active" });
    const forced = await dotColors(first);
    expect(forced.dot).toBe(forced.highlight);
    await history.screenshot({ path: shots("forced-colors") });
    await page.emulateMedia({ forcedColors: "none" });

    // A search result never shows the dot or its description (REQ-001), and opening the chat
    // from search clears its row's dot (REQ-008).
    const search = page.locator("cds-aichat-history-toolbar cds-search").locator("input");
    await search.fill(label);
    const result = page.locator("cds-aichat-history-search-item").first();
    await expect(result).toBeVisible();
    await expect(result).not.toHaveAttribute("data-unread");
    expect((await dotColors(result)).dot).toBe("rgba(0, 0, 0, 0)");
    expect(await described()).toEqual([]);
    await history.screenshot({ path: shots("search-light") });
    await result.click();
    await history.getByRole("button", { name: "Clear search", exact: true }).click();
    await expect(first).toHaveAttribute("selected", "");
    await expect(first).not.toHaveAttribute("data-unread");
    await second.click();
    await expect(second).toHaveAttribute("selected", "");
    await expect(first).not.toHaveAttribute("data-unread");

    // Opening the chat from its row clears it too.
    await first.click();
    await expect(first).not.toHaveAttribute("data-unread");
    expect((await rowLayout(first)).row).toEqual(before.row);
    await expect.poll(async () => (await described()).length).toBe(0);
    await history.screenshot({ path: shots("none-light") });
    await page.emulateMedia({ colorScheme: "dark" });
    await history.screenshot({ path: shots("none-dark") });
    await page.emulateMedia({ colorScheme: "light" });

    // A permission request that waits for the person lights it too (REQ-003).
    await send(page, [
      { sleep: 1500 },
      { permission: { id: "tool-1", title: "Run the tests", kind: "execute" } },
      { message: "Ran them" },
    ]);
    await second.click();
    await expect(first).toHaveAttribute("data-unread", "", { timeout: PROCESS_CONDITION_WAIT_MS });

    // While the window is not focused, the open chat's new reply is not seen (REQ-007).
    await send(page, [{ sleep: 1000 }, { message: "Reply while away" }]);
    await page.evaluate(() => {
      Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
      window.dispatchEvent(new Event("blur"));
    });
    await expect(second).toHaveAttribute("data-unread", "", { timeout: PROCESS_CONDITION_WAIT_MS });
    await page.evaluate(() => {
      Object.defineProperty(document, "hasFocus", { configurable: true, value: () => true });
      window.dispatchEvent(new Event("focus"));
    });
    await expect(second).not.toHaveAttribute("data-unread");

    // A reply that lands while another page shows lights the sidebar row beside that page
    // (REQ-002), though Chats last showed that chat.
    await send(page, [{ sleep: 1500 }, { message: "Reply while on Settings" }]);
    await openSettingsPage(page, "Notifications");
    await expect(page.locator("#panel-chat")).toBeHidden();
    await expect(second).toHaveAttribute("data-unread", "", { timeout: PROCESS_CONDITION_WAIT_MS });
    await history.screenshot({ path: shots("other-page-light") });
    // Mission Control keeps its own history, where the row lights the same way, and opening the
    // chat in its drawer clears the dot (REQ-008).
    await openSettingsPage(page, "Mission Control");
    await expect(page.locator(".mission-control-page")).toBeVisible();
    const secondId = await second.getAttribute("data-conversation-id");
    const drawerRow = page.locator(`#mc-conversation-${secondId}`);
    await expect(drawerRow).toHaveAttribute("data-unread", "");
    await drawerRow.click();
    await expect(drawerRow).toHaveAttribute("selected", "");
    await expect(drawerRow).not.toHaveAttribute("data-unread");
    await expect(second).not.toHaveAttribute("data-unread");

    // The first chat's dot stays across a restart until it is opened (REQ-006). The records live
    // in this browser's local storage, which a restart keeps: the backend reuses its last port, so
    // the origin stays the same. The fixture opens a fresh browser, so it carries them over.
    await expect(first).toHaveAttribute("data-unread", "");
    const [litId, plainId] = await Promise.all(
      [first, second].map((row) => row.getAttribute("data-conversation-id")),
    );
    const saved = await page.evaluate(() => localStorage.getItem("code60.chatUnread"));
    expect(saved).toContain('"u":true');
    expect(saved).not.toContain("Background reply");
    await fixture.restart();
    const reopened = (
      await fixture.open({
        prepare: async (context) => {
          await context.addInitScript((records) => {
            if (records && localStorage.getItem("code60.chatUnread") === null)
              localStorage.setItem("code60.chatUnread", records);
          }, saved);
        },
      })
    ).page;
    reopened.on("pageerror", (error) => errors.push(error.message));
    await reopened.setViewportSize({ width: 1280, height: 800 });
    const again = reopened.locator(
      'cds-aichat-history-panel-menu[data-history-group="alpha"] cds-aichat-history-panel-item',
    );
    await expect(again).toHaveCount(2, { timeout: PROCESS_CONDITION_WAIT_MS });
    // Rows may be listed in another order after a restart, so each is found by its chat.
    const litAgain = again.and(reopened.locator(`[data-conversation-id="${litId}"]`));
    const plainAgain = again.and(reopened.locator(`[data-conversation-id="${plainId}"]`));
    await expect(litAgain).toHaveAttribute("data-unread", "");
    await expect(plainAgain).not.toHaveAttribute("data-unread");
    await litAgain.click();
    await expect(litAgain).not.toHaveAttribute("data-unread");
    expect(errors).toEqual([]);
  } finally {
    await fixture.close();
  }
});
