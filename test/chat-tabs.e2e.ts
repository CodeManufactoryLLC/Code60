import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { showDocument } from "./fixtures/browser-actions.js";
import {
  browserApp,
  createDatabase,
  newProjectSession,
  onboard,
  openProject,
} from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";

test("browser: chats and documents open as tabs over the work area", async ({ browser }) => {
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
    await showDocument(page, "File Explorer");
    await expect(card).toHaveAttribute("data-document-view", "true");
    await tabs.nth(1).click();
    await expect(card).not.toHaveAttribute("data-document-view", "true");
    await expect.poll(() => transcript.evaluate((element) => element.scrollTop)).toBe(40);
    await strip.getByRole("button", { name: "Close File Explorer", exact: true }).click();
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

    // The File Explorer opens as a document that fills the work area in the chat's place.
    await showDocument(page, "File Explorer");
    await expect(card).toHaveAttribute("data-document-view", "true");
    await expect(composer).toHaveCount(0);
    const tree = page.getByRole("region", { name: "File Explorer", exact: true }).getByRole("tree");
    await tree.getByRole("treeitem", { name: "one.txt", exact: true }).press("Enter");
    const preview = page.getByRole("complementary", { name: "File preview" });
    await expect(preview).toContainText("one text");
    const document = strip.getByRole("tab", { name: "one.txt", exact: true });
    await expect(document).toHaveAttribute("aria-selected", "true");
    // The document takes the whole work area under the strip, beside the history.
    const panel = await page.getByRole("region", { name: "Document: one.txt" }).boundingBox();
    const area = await card.boundingBox();
    const bar = await strip.boundingBox();
    const history = await page.getByRole("complementary", { name: "Chat history" }).boundingBox();
    // The chat history is the left sidebar, whose 1px divider runs past the history to its foot
    // (backend marks and version), so the work area starts at the sidebar's edge.
    const sidebar = await page.locator("#navigation-sidebar").boundingBox();
    expect(panel?.x).toBeCloseTo(area?.x ?? 0, 0);
    expect(panel?.width).toBeCloseTo(area?.width ?? 0, 0);
    expect(Math.abs((panel?.y ?? 0) - (bar?.y ?? 0) - (bar?.height ?? 0))).toBeLessThanOrEqual(1);
    expect(panel?.x).toBeCloseTo((sidebar?.x ?? 0) + (sidebar?.width ?? 0), 0);
    expect((sidebar?.x ?? 0) + (sidebar?.width ?? 0)).toBeCloseTo(
      (history?.x ?? 0) + (history?.width ?? 0) + 1,
      0,
    );
    expect((panel?.x ?? 0) + (panel?.width ?? 0)).toBeCloseTo(1440, 0);
    // Nothing is left of the side panel: no toggle, no dropdown of views, no resize grip.
    await expect(page.getByRole("button", { name: "Toggle files panel" })).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Files view" })).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("document-view.png") });

    // The chat's tab brings the chat back; its documents stay in the strip.
    await tabs.nth(0).click();
    await expect(card).not.toHaveAttribute("data-document-view", "true");
    await expect(composer).toHaveCount(1);
    await expect(document).toHaveAttribute("aria-selected", "false");

    // Closing a document tab and a chat tab.
    await document.click();
    await expect(card).toHaveAttribute("data-document-view", "true");
    // Alt+Left moves the focused document tab before the File Explorer.
    await document.press("Alt+ArrowLeft");
    await expect(strip.locator("[data-document-tab]").first()).toHaveText("one.txt");
    // Choosing a chat in the history shows that chat, not the document that was over it.
    await chats.nth(1).click();
    await expect(composer).toHaveCount(1);
    await document.click();
    await strip.getByRole("button", { name: "Close one.txt", exact: true }).click();
    await expect(document).toHaveCount(0);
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
