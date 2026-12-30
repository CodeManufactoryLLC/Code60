import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  filesRow,
  openChat,
  openRelayView,
  openSettingsPage,
  openSystemPage,
  showExplorer,
  showView,
} from "./fixtures/browser-actions.js";
import {
  browserApp,
  createDatabase,
  newProjectSession,
  onboard,
  openProject,
} from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";
import { checkTabInsertion } from "./fixtures/tab-insertion.js";

test("browser: ordinary Relay keeps Explorer and reads its own workspace", async ({ browser }) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await onboard(page);
    const relay = await openRelayView(page);
    await relay.getByRole("button", { name: "Open in Chats", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Relay", exact: true })).toBeVisible();
    const root = join(fixture.directory, "state", "code60", "relay", "workspace");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "relay-only.txt"), "RELAY");
    await showExplorer(page, "relay");
    const row = filesRow(page);
    await expect(row.getByRole("tab")).toHaveText(["Explorer"]);
    const explorer = row.getByRole("tab", { name: "Explorer", exact: true });
    await explorer.hover();
    await expect(explorer).toHaveAttribute(
      "title",
      "File Explorer (Delete to close; Alt+Left/Right to reorder)",
    );
    await expect(row.getByRole("button", { name: "Close Explorer", exact: true })).toBeVisible();
    const sidecar = page.locator("#chat-sidecar");
    await expect(sidecar.getByText("Relay workspace", { exact: true })).toBeVisible();
    await sidecar.getByRole("treeitem", { name: "relay-only.txt", exact: true }).press("Enter");
    await expect(row.getByRole("tab", { name: "relay-only.txt", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(sidecar.locator(".file-preview-editor:visible .view-lines")).toHaveText("RELAY");
  } finally {
    await fixture.close();
  }
});

test("browser: chats open as tabs and each chat switches its own views", async ({ browser }) => {
  const fixture = await browserApp(browser);
  try {
    const repo = join(fixture.directory, "alpha");
    await mkdir(repo, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    await writeFile(join(repo, "one.txt"), "one text\n");
    await writeFile(join(repo, "two.txt"), "two text\n");
    execFileSync("git", ["add", "."], { cwd: repo });
    commitFixture(repo);
    const { page } = await fixture.open();
    await page.setViewportSize({ width: 1440, height: 900 });
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "alpha");
    await newProjectSession(page, "alpha");
    await newProjectSession(page, "alpha");
    const chats = page.locator(
      'cds-aichat-history-panel-menu[data-history-group="alpha"] cds-aichat-history-panel-item',
    );
    // The project opens with a chat, and each new session adds one.
    await expect(chats).toHaveCount(3);
    const strip = page.getByRole("tablist", { name: "Open tabs", exact: true });
    const tabs = strip.getByRole("tab");
    const card = page.locator(".chat-conversations");
    const composer = page.locator(".chat-conversations .chat-surface:visible");

    // Plain choices share the one preview tab.
    await chats.nth(0).click();
    await expect(chats.nth(0)).toHaveAttribute("selected", "");
    await expect(tabs).toHaveCount(1);
    await chats.nth(1).click();
    await expect(chats.nth(1)).toHaveAttribute("selected", "");
    await expect(tabs).toHaveCount(1);
    await expect(strip.locator(".chat-tab[data-preview]")).toHaveCount(1);

    // A double-click keeps the tab, so the next choice opens beside it.
    await tabs.first().dblclick();
    await expect(strip.locator(".chat-tab[data-preview]")).toHaveCount(0);
    await chats.nth(0).click();
    await expect(chats.nth(0)).toHaveAttribute("selected", "");
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await page.screenshot({ path: test.info().outputPath("chat-tabs.png") });

    // Only the chats with a tab are rendered, and a draft waits in its tab while another shows.
    const rendered = card.locator("main.orchestration-chat-page");
    await expect(rendered).toHaveCount(2);
    await expect(card.locator("main.orchestration-chat-page:visible")).toHaveCount(1);
    const message = composer.getByRole("textbox", { name: "Message" });
    await message.fill("a draft that waits");
    await tabs.nth(0).click();
    await expect(chats.nth(1)).toHaveAttribute("selected", "");
    await expect(message).toHaveValue("");
    await tabs.nth(1).click();
    await expect(chats.nth(0)).toHaveAttribute("selected", "");
    await expect(message).toHaveValue("a draft that waits");
    await message.fill("");

    // A reading position waits in its tab too, and behind a document.
    await message.fill(Array.from({ length: 30 }, (_, line) => `line ${line}`).join("\n"));
    await message.press("Enter");
    const transcript = card.locator("main.orchestration-chat-page:visible .chat-transcript");
    await expect(transcript.getByRole("article").first()).toContainText("line 29");
    await transcript.evaluate((element) => {
      element.style.maxHeight = "120px";
    });
    await expect
      .poll(() => transcript.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(40);
    await transcript.evaluate((element) => element.scrollTo(0, 40));
    await expect(card.getByRole("button", { name: "Jump to latest" })).toBeVisible();
    await tabs.nth(0).click();
    await expect(chats.nth(1)).toHaveAttribute("selected", "");
    await tabs.nth(1).click();
    await expect(chats.nth(0)).toHaveAttribute("selected", "");
    await expect.poll(() => transcript.evaluate((element) => element.scrollTop)).toBe(40);
    // Opening a Sidecar tab keeps the chat visible beside it, and a New tab chooser preserves scroll.
    const leftStrip = page.locator(".chat-conversations .chat-tab-strip");
    await showView(page, "Files");
    await expect(composer).toBeVisible();
    await expect.poll(() => transcript.evaluate((element) => element.scrollTop)).toBe(40);
    await leftStrip.getByRole("button", { name: "New tab", exact: true }).click();
    await expect(page.locator("#chat-sidecar")).toBeHidden();
    await strip.getByRole("button", { name: "Close New tab", exact: true }).click();
    await expect(page.locator("#chat-sidecar")).toBeVisible();
    await expect.poll(() => transcript.evaluate((element) => element.scrollTop)).toBe(40);
    await transcript.evaluate((element) => {
      element.style.maxHeight = "";
    });

    // In the history, a double-click keeps the chosen chat's tab and a Ctrl or Command click
    // opens a chat in a new tab, leaving the preview tab alone.
    await chats.nth(0).dblclick();
    await expect(strip.locator(".chat-tab[data-preview]")).toHaveCount(0);
    await chats.nth(2).click();
    await expect(chats.nth(2)).toHaveAttribute("selected", "");
    await expect(tabs).toHaveCount(3);
    await expect(strip.locator(".chat-tab[data-preview]")).toHaveCount(1);
    await strip
      .getByRole("button", { name: /^Close / })
      .nth(2)
      .click();
    await expect(tabs).toHaveCount(2);
    await chats.nth(2).click({ modifiers: ["ControlOrMeta"] });
    await expect(chats.nth(2)).toHaveAttribute("selected", "");
    await expect(tabs).toHaveCount(3);
    await expect(strip.locator(".chat-tab[data-preview]")).toHaveCount(0);
    await strip
      .getByRole("button", { name: /^Close / })
      .nth(2)
      .click();
    await expect(tabs).toHaveCount(2);
    await expect(chats.nth(2)).not.toHaveAttribute("selected", "");
    await chats.nth(2).click({ button: "middle" });
    await expect(chats.nth(2)).toHaveAttribute("selected", "");
    await expect(tabs).toHaveCount(3);
    await strip
      .getByRole("button", { name: /^Close / })
      .nth(2)
      .click();
    await expect(tabs).toHaveCount(2);

    // A chat tab shows its chat; the arrow keys move between tabs.
    await tabs.nth(0).click();
    await expect(chats.nth(1)).toHaveAttribute("selected", "");
    await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
    await tabs.nth(0).press("ArrowRight");
    await expect(tabs.nth(1)).toBeFocused();

    // No inline view switcher remains in the chat header; chat tabs list chats only.
    await expect(page.locator(".chat-view-switcher")).toHaveCount(0);
    await expect(strip.locator("[data-document-tab]")).toHaveCount(0);

    // Switching back to Chat 2 (`tabs.nth(0)`), which has not opened any Sidecar tabs yet:
    // the Chat Sidecar is open by default on the right, separated by a full-height dividing sash,
    // showing the "New Tab" empty page while the chat conversation stays visible on the left.
    await tabs.nth(0).click();
    await expect(chats.nth(1)).toHaveAttribute("selected", "");
    const sidecar = page.locator("#chat-sidecar");
    const sidecarToggle = page.locator("#header-sidecar-toggle");
    await expect(sidecar).toBeVisible();
    await expect(sidecarToggle).toHaveAttribute("aria-expanded", "true");
    await expect(sidecarToggle).toHaveAccessibleName("Hide chat sidecar");
    await expect(composer).toBeVisible();
    await expect(filesRow(page)).toHaveCount(0);
    const newTabPage = sidecar.locator(".chat-sidecar-new-tab:visible");
    await expect(newTabPage.getByRole("heading", { name: "New Tab", exact: true })).toBeVisible();
    for (const label of ["File Explorer", "Terminal", "Changes", "Memory Recall"]) {
      await expect(newTabPage.getByRole("button", { name: label, exact: true })).toBeVisible();
    }

    // The adjustable dividing line runs from the top tab-strip row to the bottom of the workspace.
    const sash = page.getByRole("separator", { name: "Resize chat and sidecar", exact: true });
    await expect(sash).toBeVisible();
    const stripBox = await leftStrip.boundingBox();
    const sashBox = await sash.boundingBox();
    const areaBefore = await card.boundingBox();
    const sidecarBefore = await sidecar.boundingBox();
    expect(Math.abs((sashBox?.y ?? 0) - (stripBox?.y ?? 0))).toBeLessThanOrEqual(1);
    expect((sashBox?.y ?? 0) + (sashBox?.height ?? 0)).toBeCloseTo(900, 0);
    expect((sidecarBefore?.x ?? 0) + (sidecarBefore?.width ?? 0)).toBeCloseTo(1440, 0);
    expect(sidecarBefore?.x).toBeCloseTo((areaBefore?.x ?? 0) + (areaBefore?.width ?? 0), 0);
    await page.screenshot({ path: test.info().outputPath("sidecar-new-tab-light.png") });

    // Keyboard resizing via the dividing sash adjusts the split ratio symmetrically.
    await sash.focus();
    await page.keyboard.press("ArrowLeft");
    const sidecarWider = await sidecar.boundingBox();
    const areaNarrower = await card.boundingBox();
    expect(sidecarWider?.width ?? 0).toBeGreaterThan(sidecarBefore?.width ?? 0);
    expect(areaNarrower?.width ?? 0).toBeLessThan(areaBefore?.width ?? 0);
    await page.keyboard.press("ArrowRight");
    expect((await sidecar.boundingBox())?.width).toBeCloseTo(sidecarBefore?.width ?? 0, 0);

    // Choosing File Explorer on the New Tab page opens Explorer in the Sidecar tab strip.
    await newTabPage.getByRole("button", { name: "File Explorer", exact: true }).click();
    await expect(newTabPage).toHaveCount(0);
    const row = filesRow(page);
    await expect(row.getByRole("tab", { name: "Files: Repo", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Opening files from Explorer creates multiple associated file tabs alongside Explorer.
    const tree = page.getByRole("region", { name: "File Explorer", exact: true }).getByRole("tree");
    await tree.getByRole("treeitem", { name: "one.txt", exact: true }).press("Enter");
    const preview = page.getByRole("complementary", { name: "File preview" });
    await expect(preview).toContainText("one text");
    const one = row.getByRole("tab", { name: "one.txt", exact: true });
    await expect(one).toHaveAttribute("aria-selected", "true");
    await row.getByRole("tab", { name: "Files: Repo", exact: true }).click();
    await tree.getByRole("treeitem", { name: "two.txt", exact: true }).press("Enter");
    const two = row.getByRole("tab", { name: "two.txt", exact: true });
    await expect(two).toHaveAttribute("aria-selected", "true");
    await expect(preview).toContainText("two text");
    await expect(composer).toBeVisible();

    // Once at least one tab is open, clicking `+` shows a dropdown menu instead of the New Tab page.
    // Selecting an already-open "at most one" item focuses that tab without creating a duplicate.
    const addSidecarTab = sidecar.getByRole("button", { name: "Open sidecar tab", exact: true });
    await addSidecarTab.click();
    await expect(newTabPage).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("sidecar-menu-light.png") });
    await page.getByRole("menuitem", { name: "File Explorer", exact: true }).click();
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "dark");
    await page.screenshot({ path: test.info().outputPath("sidecar-explorer-dark.png") });
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "light");
    await expect(row.getByRole("tab", { name: "Files: Repo", exact: true })).toHaveCount(1);
    await expect(row.getByRole("tab", { name: "Files: Repo", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Changes and Memory Recall are also "at most one", while Terminal allows multiple tabs.
    await addSidecarTab.click();
    await page.getByRole("menuitem", { name: "Changes", exact: true }).click();
    await expect(page.getByRole("region", { name: "Changes", exact: true })).toBeVisible();
    await one.click();
    await addSidecarTab.click();
    await page.getByRole("menuitem", { name: "Changes", exact: true }).click();
    await expect(row.getByRole("tab", { name: "Changes", exact: true })).toHaveCount(1);
    await expect(row.getByRole("tab", { name: "Changes", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await addSidecarTab.click();
    await page.getByRole("menuitem", { name: "Memory Recall", exact: true }).click();
    await expect(sidecar.locator(".memory-recall")).toBeVisible();
    await one.click();
    await addSidecarTab.click();
    await page.getByRole("menuitem", { name: "Memory Recall", exact: true }).click();
    await expect(row.getByRole("tab", { name: "Memory Recall", exact: true })).toHaveCount(1);
    await expect(row.getByRole("tab", { name: "Memory Recall", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await addSidecarTab.click();
    await page.getByRole("menuitem", { name: "Terminal", exact: true }).click();
    await addSidecarTab.click();
    await page.getByRole("menuitem", { name: "Terminal", exact: true }).click();
    await expect(row.getByRole("tab", { name: "Terminal", exact: true })).toHaveCount(1);
    await expect(row.getByRole("tab", { name: "Terminal 2", exact: true })).toHaveCount(1);
    await expect(row.getByRole("tab", { name: "Terminal 2", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(sidecar.locator(".file-panel-terminal-slot")).toHaveCount(2);
    await page.screenshot({ path: test.info().outputPath("files-view.png") });

    // Alt+Left and drag-and-drop reorder Sidecar tabs, and closing tabs works individually.
    await two.click();
    await two.press("Alt+ArrowLeft");
    await expect(row.locator("[data-sidecar-tab]").nth(1)).toHaveText("two.txt");
    // Tabs share the narrow strip equally down to a minimum, so some scroll out of view. Bring the
    // drop target in first: scrolling to it after the drag began would move another tab under the
    // pointer.
    await two.scrollIntoViewIfNeeded();
    await one.dragTo(two);
    await expect(row.locator("[data-sidecar-tab]").nth(1)).toHaveText("one.txt");
    await expect(row.locator("[data-sidecar-tab]").nth(2)).toHaveText("two.txt");
    for (const closeLabel of [
      "Close Terminal 2",
      "Close Terminal",
      "Close Memory Recall",
      "Close Changes",
      "Close two.txt",
    ]) {
      await row.getByRole("button", { name: closeLabel, exact: true }).click();
    }
    await expect(two).toHaveCount(0);
    await expect(one).toHaveAttribute("aria-selected", "true");

    // Each chat keeps its own independent Sidecar tabs across chat tab switches.
    await tabs.nth(1).click();
    await expect(chats.nth(0)).toHaveAttribute("selected", "");
    await expect(row.getByRole("tab", { name: "Files: Repo", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(row.getByRole("tab", { name: "one.txt", exact: true })).toHaveCount(0);
    await tabs.nth(0).click();
    await expect(chats.nth(1)).toHaveAttribute("selected", "");
    await expect(one).toHaveAttribute("aria-selected", "true");
    await expect(preview).toContainText("one text");

    // Closing the last open Sidecar tab closes the Chat Sidecar panel entirely rather than
    // returning to the New Tab page; the upper-right header toggle reopens it to New Tab.
    await row.getByRole("button", { name: "Close one.txt", exact: true }).click();
    await row.getByRole("button", { name: "Close Files: Repo", exact: true }).click();
    await expect(sidecar).toBeHidden();
    await expect(sidecarToggle).toHaveAttribute("aria-expanded", "false");
    await expect(sidecarToggle).toHaveAccessibleName("Show chat sidecar");
    await sidecarToggle.click();
    await expect(sidecar).toBeVisible();
    await expect(sidecarToggle).toHaveAttribute("aria-expanded", "true");
    await expect(newTabPage.getByRole("heading", { name: "New Tab", exact: true })).toBeVisible();

    // New tab lists only chats; choosing one opens it in a kept tab of its own.
    await page
      .locator(".chat-conversations .chat-tab-strip")
      .getByRole("button", { name: "New tab", exact: true })
      .click();
    const blank = page.getByRole("region", { name: "New tab", exact: true });
    await expect(blank).toBeVisible();
    await expect(card).toHaveAttribute("data-document-view", "true");
    for (const name of ["Open Files", "Open Changes", "Open Memory Recall", "Open Terminal"])
      await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
    // Only chats without a tab are offered.
    await expect(blank.getByRole("button", { name: "Chat 2", exact: true })).toHaveCount(0);
    await blank.getByRole("button", { name: "Chat 3", exact: true }).click();
    await expect(blank).toHaveCount(0);
    await expect(chats.nth(2)).toHaveAttribute("selected", "");
    await expect(tabs).toHaveCount(3);
    await strip.getByRole("button", { name: "Close Chat 3", exact: true }).click();
    await expect(tabs).toHaveCount(2);

    // Closing a chat tab.
    await tabs.nth(0).click();
    await strip
      .getByRole("button", { name: /^Close / })
      .first()
      .click();
    await expect(strip.locator("[data-chat-tab]")).toHaveCount(1);
    await expect(chats.nth(0)).toHaveAttribute("selected", "");
    await page.screenshot({ path: test.info().outputPath("after-close.png") });
  } finally {
    await fixture.close();
  }
});

test("browser: chat history rows hold still through hover, selection and scrolling", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const repo = join(fixture.directory, "alpha");
    await mkdir(repo, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    await writeFile(join(repo, "one.txt"), "one text\n");
    execFileSync("git", ["add", "."], { cwd: repo });
    commitFixture(repo);
    const { page } = await fixture.open();
    await page.setViewportSize({ width: 1440, height: 900 });
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "alpha");
    const sessions = 9;
    for (let index = 0; index < sessions; index += 1) await newProjectSession(page, "alpha");
    const chats = page.locator(
      'cds-aichat-history-panel-menu[data-history-group="alpha"] cds-aichat-history-panel-item',
    );
    await expect(chats).toHaveCount(sessions + 1);

    // Rows, the panel and the menus inside them never fade (UX-2.1.5), here or in the chat.
    const durations = await page.evaluate(() => {
      const found: string[] = [];
      // Each element, and everything inside its shadow root, recursively. Nothing is left out:
      // the spotlight on a working label is an animation and has no transition.
      const check = (element: Element) => {
        const { transitionDuration } = getComputedStyle(element);
        if (transitionDuration.split(",").some((value) => Number.parseFloat(value) > 0)) {
          found.push(`${element.tagName.toLowerCase()}.${element.getAttribute("class") ?? ""}`);
        }
        if (element.shadowRoot)
          for (const inner of element.shadowRoot.querySelectorAll("*")) check(inner);
      };
      for (const surface of document.querySelectorAll(
        ".chat-history-rail, .chat-conversations, .chat-surface, .chat-sidecar",
      )) {
        const walker = document.createTreeWalker(surface, NodeFilter.SHOW_ELEMENT);
        for (let node: Node | null = walker.currentNode; node; node = walker.nextNode()) {
          check(node as Element);
        }
      }
      return found;
    });
    expect(durations).toEqual([]);

    // A label long enough to truncate shows any change in the width it is given.
    const label = (index: number) =>
      chats.nth(index).evaluate((element) => {
        const name = element.shadowRoot?.querySelector('[part="name"]');
        if (!name) throw new Error("history row has no name part");
        const box = name.getBoundingClientRect();
        // To the half pixel, so subpixel layout differences between runs do not count as moves.
        const half = (value: number) => Math.round(value * 2) / 2;
        return {
          x: half(box.x),
          width: half(box.width),
          right: half(box.right),
          weight: getComputedStyle(name).fontWeight,
        };
      });
    const longName = "A chat whose title runs well past the width of the history rail, twice over";
    const row = chats.nth(1);
    await row.hover();
    await row.locator("cds-overflow-menu").click();
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
    const input = row.locator("cds-aichat-history-panel-item-input input");
    await input.fill(longName);
    await input.press("Enter");
    await expect(row).toHaveAttribute("name", longName);
    await page.mouse.move(1400, 880);
    const resting = await label(1);
    expect(resting.weight).toBe("400");
    await row.hover();
    expect(await label(1)).toEqual(resting);
    await row.click();
    await expect(row).toHaveAttribute("selected", "");
    // The current row keeps its weight, so its label does not widen or truncate elsewhere.
    expect(await label(1)).toEqual(resting);
    await page.mouse.move(1400, 880);
    expect(await label(1)).toEqual(resting);

    // While any chat action is pending a row's actions drop out and React puts a placeholder in
    // their slot. It is the overflow menu's size, so the label keeps its width either way.
    const menuWidth = await row.evaluate(
      (element) =>
        element.shadowRoot?.querySelector("cds-overflow-menu")?.getBoundingClientRect().width,
    );
    expect(menuWidth).toBeGreaterThan(0);
    expect(resting.right).toBeLessThan(
      await row.evaluate((element) => element.getBoundingClientRect().right - 16),
    );
    await row.evaluate(async (element) => {
      const placeholder = document.createElement("span");
      placeholder.slot = "actions";
      placeholder.className = "chat-history-actions-placeholder";
      element.append(placeholder);
      await new Promise(requestAnimationFrame);
    });
    expect(await label(1)).toEqual(resting);
    await row.evaluate((element) => element.querySelector('[slot="actions"]')?.remove());

    // The history reserves its scrollbar's space, so rows keep their width once the list scrolls.
    const content = page.locator(".chat-history-rail cds-aichat-history-content");
    await expect(content).toHaveCSS("scrollbar-gutter", "stable");
    const rowWidth = () =>
      chats
        .first()
        .evaluate((element) => Math.round(element.getBoundingClientRect().width * 2) / 2);
    const roomy = await rowWidth();
    await page.setViewportSize({ width: 1440, height: 420 });
    await expect
      .poll(() => content.evaluate((element) => element.scrollHeight > element.clientHeight))
      .toBe(true);
    expect(await rowWidth()).toBe(roomy);

    // The rings are gone, so a keyboard-focused menu item shows focus with a fill instead.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.mouse.move(1400, 880);
    const focusedItem = () =>
      page.evaluate(() => {
        let active = document.activeElement;
        while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
        const item =
          active?.closest("cds-overflow-menu-item") ??
          (active?.getRootNode() as ShadowRoot | undefined)?.host?.closest(
            "cds-overflow-menu-item",
          );
        return item?.textContent?.trim() ?? null;
      });
    const itemFill = (name: string) =>
      page.getByRole("menuitem", { name, exact: true }).evaluate((item) => {
        const button = item.shadowRoot?.querySelector(".cds--overflow-menu-options__btn");
        if (!button) throw new Error("menu item has no button");
        return getComputedStyle(button).backgroundColor;
      });
    const openMenuByKeyboard = async () => {
      // The row first, then Tab to its menu (shown while the row holds focus), as a keyboard
      // user gets there.
      await row.locator("button.cds--side-nav__link").focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await expect.poll(focusedItem).toBe("Rename");
    };
    // Each item, Rename and the danger Archive, is filled differently while it holds keyboard
    // focus from when it rests (the other one focused, nothing hovered).
    await openMenuByKeyboard();
    const renameFocused = await itemFill("Rename");
    const archiveResting = await itemFill("Archive");
    await page.keyboard.press("ArrowDown");
    await expect.poll(focusedItem).toBe("Archive");
    const archiveFocused = await itemFill("Archive");
    const renameResting = await itemFill("Rename");
    expect(renameFocused).not.toBe(renameResting);
    expect(archiveFocused).not.toBe(archiveResting);
    await page.keyboard.press("Escape");

    // Light and dark previews: a selected row, a hovered row, and the list scrolled.
    const rail = page.locator(".chat-history-rail");
    for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
      await chats.nth(3).hover();
      await rail.screenshot({ path: test.info().outputPath(`gh1083-history-${colorScheme}.png`) });
      await page.setViewportSize({ width: 1440, height: 420 });
      await content.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
      await chats.last().hover();
      await rail.screenshot({ path: test.info().outputPath(`gh1083-scrolled-${colorScheme}.png`) });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.mouse.move(1400, 880);
      await openMenuByKeyboard();
      const menu = await page
        .getByRole("menuitem", { name: "Rename", exact: true })
        .evaluate((item) => {
          const box = (item.parentElement ?? item).getBoundingClientRect();
          return { x: box.x, y: box.y, width: box.width, height: box.height };
        });
      const railBox = await rail.boundingBox();
      if (!railBox) throw new Error("history rail has no box");
      await page.screenshot({
        path: test.info().outputPath(`gh1083-keyboard-focus-${colorScheme}.png`),
        clip: {
          x: railBox.x,
          y: Math.max(0, menu.y - 120),
          width: Math.max(railBox.width, menu.x + menu.width - railBox.x) + 16,
          height: menu.height + 200,
        },
      });
      await page.keyboard.press("Escape");
    }

    // A closed dropdown shows keyboard focus too: its field fills and its bottom border, already
    // there, takes the interactive color. The Health Check filter is a Carbon Dropdown.
    await openSystemPage(page, "Health Check");
    const dropdown = page.locator(".health-toolbar-filter .cds--list-box").first();
    const field = dropdown.locator(".cds--list-box__field");
    await expect(field).toBeVisible();
    await page.mouse.move(1400, 880);
    const look = () =>
      dropdown.evaluate(async (element) => {
        // Carbon's own list-box transitions (outside the chat surfaces) settle before reading.
        await Promise.all(element.getAnimations({ subtree: true }).map((each) => each.finished));
        const style = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        const label = element.querySelector(".cds--list-box__label")?.getBoundingClientRect();
        if (!label) throw new Error("dropdown has no label");
        const half = (value: number) => Math.round(value * 2) / 2;
        return {
          fill: style.backgroundColor,
          border: `${style.borderBlockEndWidth} ${style.borderBlockEndColor}`,
          width: half(box.width),
          height: half(box.height),
          labelX: half(label.x),
          labelY: half(label.y),
          labelHeight: half(label.height),
          fieldHeight: half(
            element.querySelector(".cds--list-box__field")?.getBoundingClientRect().height ?? 0,
          ),
        };
      });
    const isFocused = () => field.evaluate((element) => element === document.activeElement);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
      await page.getByRole("searchbox", { name: "Filter health checks" }).focus();
      const resting = await look();
      // Tab from the filter field, as a keyboard user reaches the dropdown.
      for (let step = 0; step < 6 && !(await isFocused()); step += 1) {
        await page.keyboard.press("Tab");
      }
      expect(await isFocused()).toBe(true);
      const focused = await look();
      expect(focused.fill).not.toBe(resting.fill);
      expect(focused.border).not.toBe(resting.border);
      expect(focused.border).toMatch(/^2px /);
      // The box keeps its size and its label does not move. The thicker border takes 1px from the
      // box's content and the field grows 1px past it (100% + 2px instead of Carbon's 100% + 1px),
      // so on screen the field keeps exactly its resting height and still reaches the bottom.
      const { fill: _fill, border: _border, fieldHeight, ...place } = focused;
      const {
        fill: _restingFill,
        border: _restingBorder,
        fieldHeight: restingFieldHeight,
        ...restingPlace
      } = resting;
      expect(place).toEqual(restingPlace);
      expect(fieldHeight).toBe(restingFieldHeight);
      const toolbar = await page.locator(".health-toolbar-filter").first().boundingBox();
      if (!toolbar) throw new Error("health check filter has no box");
      await page.screenshot({
        path: test.info().outputPath(`gh1083-dropdown-focus-${colorScheme}.png`),
        clip: {
          x: Math.max(0, toolbar.x - 240),
          y: Math.max(0, toolbar.y - 24),
          width: toolbar.width + 280,
          height: toolbar.height + 48,
        },
      });
      await page.keyboard.press("Escape");
      // Open, from the keyboard, the dropdown keeps Carbon's own border and field height.
      await field.focus();
      await page.keyboard.press("ArrowDown");
      await expect(dropdown).toHaveClass(/cds--list-box--expanded/);
      const open = await look();
      expect(open.border).toMatch(/^1px /);
      expect(open.fieldHeight).toBe(restingFieldHeight);
      await page.keyboard.press("Escape");
      await expect(dropdown).not.toHaveClass(/cds--list-box--expanded/);
      // A pointer focus (arriving from elsewhere by mouse, click to open, click to close, pointer
      // moved away) shows no cue at all.
      await page.getByRole("heading", { name: "System health", exact: true }).click();
      expect(await isFocused()).toBe(false);
      await field.click();
      await expect(dropdown).toHaveClass(/cds--list-box--expanded/);
      await field.click();
      await expect(dropdown).not.toHaveClass(/cds--list-box--expanded/);
      await page.mouse.move(1400, 880);
      expect(await isFocused()).toBe(true);
      expect(await look()).toEqual(resting);
    }
  } finally {
    await fixture.close();
  }
});

test("browser: pages open as tabs beside chats, and closing every tab shows the default page", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const repo = join(fixture.directory, "alpha");
    await mkdir(repo, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    await writeFile(join(repo, "one.txt"), "one text\n");
    execFileSync("git", ["add", "."], { cwd: repo });
    commitFixture(repo);
    const { page } = await fixture.open();
    await page.setViewportSize({ width: 1440, height: 900 });
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "alpha");
    const strip = page.getByRole("tablist", { name: "Open tabs", exact: true });
    const tabs = strip.getByRole("tab");
    const sidecar = page.locator("#chat-sidecar");
    const composer = page.locator(".chat-conversations .chat-surface:visible");
    const message = composer.getByRole("textbox", { name: "Message" });
    await expect(tabs).toHaveCount(1);
    const chatTab = tabs.first();
    // Keep the chat's tab, so the page opened next takes a preview tab of its own.
    await chatTab.dblclick();
    await expect(strip.locator(".chat-tab[data-preview]")).toHaveCount(0);

    // The chat's Sidecar has Explorer open, and its message box a draft.
    await sidecar
      .locator(".chat-sidecar-new-tab:visible")
      .getByRole("button", { name: "File Explorer", exact: true })
      .click();
    const row = filesRow(page);
    await expect(row.getByRole("tab", { name: "Files: Repo", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await message.fill("a draft that waits behind Settings");

    // Settings, then Appearance from its list, open in the one preview tab beside the chat.
    await openSettingsPage(page, "Appearance");
    await expect(tabs).toHaveCount(2);
    const appearance = strip.getByRole("tab", { name: "Appearance", exact: true });
    await expect(appearance).toHaveAttribute("aria-selected", "true");
    await expect(strip.locator(".chat-tab[data-preview]")).toHaveCount(1);
    await expect(page.locator("#panel-settings")).toBeVisible();
    // A page tab on show hides the Chat Sidecar.
    await expect(sidecar).toBeHidden();
    await page.screenshot({ path: test.info().outputPath("main-tabs-appearance.png") });

    // Back on the chat: its draft and its Sidecar tabs are as left.
    await chatTab.click();
    await expect(chatTab).toHaveAttribute("aria-selected", "true");
    await expect(message).toHaveValue("a draft that waits behind Settings");
    await expect(sidecar).toBeVisible();
    await expect(row.getByRole("tab", { name: "Files: Repo", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.screenshot({ path: test.info().outputPath("main-tabs-chat-beside-page.png") });

    // Kept, Appearance chosen again focuses its tab: no duplicate. The Settings icon shows the
    // Settings list in the sidebar and opens no tab of its own.
    await appearance.dblclick();
    await expect(strip.locator(".chat-tab[data-preview]")).toHaveCount(0);
    await chatTab.click();
    await openSettingsPage(page, "Appearance");
    await expect(tabs).toHaveCount(2);
    await expect(appearance).toHaveAttribute("aria-selected", "true");

    // Tabs can be dragged to reposition them in the strip, and there is no split view.
    for (const tab of await strip.locator(".chat-tab").all())
      expect(await tab.getAttribute("draggable")).toBe("true");
    await appearance.dragTo(tabs.first());
    await expect(tabs.nth(0)).toHaveAttribute("data-page-tab", "page:settings:appearance");
    await expect(tabs.nth(1)).toHaveAttribute("data-chat-tab", /.+/);
    await expect(appearance).toHaveAttribute("aria-selected", "true");
    await appearance.dragTo(tabs.nth(1));
    await expect(tabs.nth(0)).toHaveAttribute("data-chat-tab", /.+/);
    await expect(tabs.nth(1)).toHaveAttribute("data-page-tab", "page:settings:appearance");
    await expect(page.locator("#panel-chat")).toBeHidden();

    // Every tab can be closed, the last one too; then the default page shows.
    await strip.getByRole("button", { name: "Close Appearance", exact: true }).click();
    await expect(tabs).toHaveCount(1);
    await expect(chatTab).toHaveAttribute("aria-selected", "true");
    await openRelayView(page);
    await page
      .locator("#navigation-sidebar")
      .getByRole("button", { name: "Open in Chats", exact: true })
      .click();
    while ((await strip.locator(".chat-tab-close").count()) > 0) {
      await strip.locator(".chat-tab-close").first().click();
    }
    await expect(tabs).toHaveCount(0);
    const blank = page.getByRole("region", { name: "No tab open", exact: true });
    await expect(blank).toBeVisible();
    await expect(blank.locator(".main-default-title")).toHaveText("Code60");
    await expect(blank.locator(".main-default-version")).toHaveText(/^\d+\.\d+\.\d+/);
    await expect(sidecar).toBeHidden();
    // "Code60" sits in the middle of the area, the version beneath it.
    const area = await blank.boundingBox();
    const title = await blank.locator(".main-default-title").boundingBox();
    const version = await blank.locator(".main-default-version").boundingBox();
    const middle = (box: typeof area) => (box?.x ?? 0) + (box?.width ?? 0) / 2;
    expect(Math.abs(middle(title) - middle(area))).toBeLessThan(2);
    expect(version?.y ?? 0).toBeGreaterThan(title?.y ?? 0);
    await page.screenshot({ path: test.info().outputPath("main-tabs-default-page.png") });

    // From the default page, a chat opens as a tab, its draft intact, and the page goes.
    await page
      .locator(
        'cds-aichat-history-panel-menu[data-history-group="alpha"] cds-aichat-history-panel-item',
      )
      .first()
      .click();
    await expect(tabs).toHaveCount(1);
    await expect(blank).toHaveCount(0);
    await expect(message).toHaveValue("a draft that waits behind Settings");
    await message.fill("");
    // A Settings entry does too.
    await strip.locator(".chat-tab-close").click();
    await expect(blank).toBeVisible();
    await openSettingsPage(page, "Appearance");
    await expect(appearance).toHaveAttribute("aria-selected", "true");
    await expect(blank).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});

test("browser: Faster Quick moves the selection paint and leaves the controls and chat still", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await page.setViewportSize({ width: 1440, height: 900 });
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openChat(page);
    const row = page.locator(
      'cds-aichat-history-panel-item[name="Relay"] button.cds--side-nav__link',
    );
    await row.hover();
    const rowBox = await row.boundingBox();
    await page.mouse.down();
    await expect(row).toHaveCSS("background-image", /linear-gradient/);
    expect(await row.boundingBox()).toEqual(rowBox);
    await page.mouse.up();

    const strip = page.locator(".chat-conversations .chat-tab-strip");
    const add = strip.getByRole("button", { name: "New tab", exact: true });
    const message = page.locator(".chat-surface:visible").getByRole("textbox", { name: "Message" });
    await message.fill("Draft kept across switches");
    const send = page.locator(".chat-surface:visible .chat-composer-send");
    await send.hover();
    const buttonBox = await send.boundingBox();
    await page.mouse.down();
    const press = await send.evaluate((button) => {
      const fill = getComputedStyle(button, "::before");
      return [fill.opacity, fill.backgroundColor, fill.pointerEvents];
    });
    expect(press[0]).toBe("1");
    expect(press[1]).toContain("0.06");
    expect(press[2]).toBe("none");
    expect(await send.boundingBox()).toEqual(buttonBox);
    await add.hover();
    await page.mouse.up();

    const marker = () =>
      strip.locator(".chat-tab[data-selected]").evaluate((element) => {
        const style = getComputedStyle(element, "::before");
        return [style.animationName, style.animationDuration];
      });
    await add.click();
    await expect(strip.getByRole("tab")).toHaveCount(2);
    expect(await marker()).toEqual(["quick-tab", "0.11s"]);
    await strip.getByRole("tab").first().click();
    await expect(message).toHaveValue("Draft kept across switches");
    expect(await marker()).toEqual(["quick-tab", "0.11s"]);
    await expect(page.locator(".chat-surface:visible .chat-transcript")).toHaveCSS(
      "animation-name",
      "none",
    );

    const toggle = page.locator("#header-sidecar-toggle");
    const sidecar = page.locator("#chat-sidecar");
    await expect(sidecar).toBeVisible();
    await toggle.click();
    await expect(sidecar).toBeHidden();
    expect(await toggle.evaluate((el) => getComputedStyle(el, "::before").transitionDuration)).toBe(
      "0.08s",
    );
    await toggle.click();
    await expect(sidecar).toHaveCSS("animation-name", "quick-panel");
    for (const media of [
      { reducedMotion: "reduce", forcedColors: "none" },
      { reducedMotion: "no-preference", forcedColors: "active" },
    ] as const) {
      await page.emulateMedia(media);
      await strip.getByRole("tab").last().click();
      expect(await marker()).toEqual(["none", "0s"]);
      await strip.getByRole("tab").first().click();
      await expect(sidecar).toHaveCSS("animation-name", "none");
      await expect(message).toHaveValue("Draft kept across switches");
    }
    await page.emulateMedia({ reducedMotion: "no-preference", forcedColors: "none" });
    await strip.getByRole("tab").last().click();
    await strip.getByRole("button", { name: "Close New tab", exact: true }).click();
    await expect(strip.getByRole("tab")).toHaveCount(1);
    expect(await marker()).toEqual(["quick-tab", "0.08s"]);

    const projects = page.locator('[data-activity-item="projects"]');
    const search = page.locator('[data-activity-item="search"]');
    await projects.click();
    await search.click();
    await expect(search).toHaveAttribute("aria-current", "page");
    const rail = await search.evaluate((el) => ({
      animation: getComputedStyle(el, "::after").animationName,
      offset: parseFloat(el.style.getPropertyValue("--selection-origin")),
      overflow: getComputedStyle(el).overflowY,
    }));
    expect(rail.animation).toBe("quick-activity");
    expect(rail.offset).toBeLessThan(0);
    expect(rail.overflow).toBe("visible");
    const dock = page.locator("#navigation-dock-button");
    const workspace = page.locator(".app-workspace");
    await dock.click();
    await expect(page.locator("#navigation-sidebar")).toBeHidden();
    await expect(workspace).toHaveCSS("--sidebar-reveal", "0");
    await dock.click();
    await expect(page.locator("#navigation-sidebar")).toBeVisible();
    await expect(workspace).toHaveCSS("transition-duration", "0.11s");
    await expect(workspace).toHaveCSS("--sidebar-reveal", "1");
    await expect(message).toHaveValue("Draft kept across switches");
  } finally {
    await fixture.close();
  }
});

for (const group of ["tab", "document", "sidecar"] as const) {
  for (const theme of ["Light", "Dark"] as const) {
    test(`browser: tab insertion line in ${group} / ${theme}`, async ({ browser }) => {
      const fixture = await browserApp(browser, ["--session-info", "--campaign", "--restore"]);
      try {
        const repo = join(fixture.directory, "alpha");
        await mkdir(repo);
        execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
        commitFixture(repo);
        const { page } = await fixture.open();
        await page.setViewportSize({ width: 2400, height: 1100 });
        await onboard(page);
        await createDatabase(page, fixture.directory);
        await openProject(page, fixture.directory, "alpha");
        await checkTabInsertion(page, fixture.directory, group, theme);
      } finally {
        await fixture.close();
      }
    });
  }
}
