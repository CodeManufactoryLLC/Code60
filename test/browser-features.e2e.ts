import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { expect, type Page, test } from "@playwright/test";
import { loadedProjects, recentProjects } from "../src/bridge/index.js";
import {
  openChat,
  openHome,
  openNavigation,
  openNewChatModal,
  openPageFromCommands,
  openSettings,
  openSettingsPage,
  openSystem,
  openSystemPage,
  pickerLabel,
} from "./fixtures/browser-actions.js";
import {
  browserApp,
  createDatabase,
  newProjectSession,
  onboard,
  openProject,
} from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";
import {
  fakeGithub,
  issueFixture,
  json,
  pullFixture,
  readOnlyRequest,
} from "./support/fake-github.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

test("browser: skips pairing by default and can require or skip it again without restarting work", async ({
  browser,
}) => {
  const fixture = await browserApp(browser, ["--relay", "--session-info"], false);
  const gate = join(fixture.directory, "finish-policy-smoke");
  const policy = (mode: string) =>
    promisify(execFile)(
      process.execPath,
      [resolve("dist/management/main.js"), "pairing", mode, "--yes"],
      { env: fixture.env, timeout: 15_000 },
    );
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    await expect(page.getByLabel("Pairing code", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Backend connected", { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByText("Backend connected", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Pairing code", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Relay", exact: true }).click();
    const chat = page.locator(".orchestration-chat-page:visible");
    const composer = chat.getByRole("textbox", { name: "Message to orchestrator", exact: true });
    await composer.fill(
      JSON.stringify([
        { message: "Waiting during pairing policy change" },
        { waitForFile: gate },
        { message: "Continued after pairing policy change" },
      ]),
    );
    await composer.press("Enter");
    await expect(chat).toContainText("Waiting during pairing policy change");
    const launches = await readdir(fixture.processLog);
    await policy("on");
    await expect(page.getByLabel("Pairing code", { exact: true })).toBeVisible();
    await page.getByLabel("Pairing code", { exact: true }).fill(fixture.gateway.proof());
    await page.getByRole("button", { name: "Connect to Code60", exact: true }).click();
    await expect(page.getByText("Backend connected", { exact: true })).toBeVisible();
    await policy("off");
    await expect(page.getByText("Backend connected", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Pairing code", { exact: true })).toHaveCount(0);
    expect(await readdir(fixture.processLog)).toEqual(launches);
    await writeFile(gate, "continue");
    await expect(chat).toContainText("Continued after pairing policy change");
    await expect(composer).toBeEditable();
    const second = await fixture.open();
    await expect(
      second.page.getByRole("button", { name: "Take control", exact: true }),
    ).toBeVisible();
    await second.page.getByRole("button", { name: "Take control", exact: true }).click();
    await expect(page.getByRole("button", { name: "Take control", exact: true })).toBeVisible();
    expect(await readFile(join(fixture.directory, "projects.sqlite"))).toBeTruthy();
    await fixture.restart();
    const reopened = await fixture.open();
    await expect(reopened.page.getByRole("banner", { name: "Code60" })).toBeVisible();
    await expect(reopened.page.getByLabel("Pairing code", { exact: true })).toHaveCount(0);
    expect(JSON.parse((await policy("status")).stdout)).toEqual({ requirePairing: false });
  } finally {
    await writeFile(gate, "continue").catch(() => {});
    await fixture.close();
  }
});

async function start(page: Page, directory: string) {
  await onboard(page);
  await createDatabase(page, directory);
  await expect
    .poll(async () => (await page.evaluate(() => window.code60.snapshot())).database)
    .toBe(join(directory, "projects.sqlite"));
  // A connected database opens the Factory; Relay is a Chats row away.
  await expect(page.getByRole("main", { name: "Factory", exact: true })).toBeVisible();
  await openChat(page);
  await expect(page.getByRole("heading", { level: 1, name: "Relay", exact: true })).toBeVisible();
}
/** Opens Search from its sidebar row. */
async function openSearch(page: Page) {
  const nav = await openNavigation(page);
  await nav
    .getByRole("tablist", { name: "Primary", exact: true })
    .getByRole("tab", { name: "Search", exact: true })
    .click();
}
/**
 * Opens a destination the System or Settings page lists, from that page's sidebar row, or
 * Scheduled Jobs from its command, which opens the Factory's Schedules tab.
 */
async function app(
  page: Page,
  name: "Data Viewer" | "Memory" | "Appearance" | "Updates" | "Scheduled Jobs",
) {
  if (name === "Scheduled Jobs") await openPageFromCommands(page, name);
  else if (name === "Data Viewer" || name === "Memory") await openSystemPage(page, name);
  else await openSettingsPage(page, name);
}
/**
 * Turns auto-approve off on Settings → Auto-Approve, so permission requests wait for an answer,
 * then returns to Chat.
 */
async function turnOffAutoApprove(page: Page) {
  await openSettingsPage(page, "Auto-Approve");
  const approval = page.getByRole("switch", {
    name: "Auto-approve permission requests",
    exact: true,
  });
  await expect(approval).toBeEnabled();
  if (await approval.isChecked()) {
    await approval.focus();
    await page.keyboard.press("Space");
  }
  await expect(approval).not.toBeChecked();
  await openChat(page);
}

test("browser: Settings → Rules saves global rules and keeps them across a reload", async ({
  browser,
}) => {
  const fixture = await browserApp(browser, ["--relay", "--session-info"], false);
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    const openRules = async () => {
      await openSettingsPage(page, "Rules");
      await expect(page.getByRole("heading", { name: "Rules", exact: true })).toBeVisible();
    };
    await openRules();
    const field = page.getByRole("textbox", { name: "Rules for all agents", exact: true });
    const save = page.getByRole("button", { name: "Save", exact: true });
    await expect(field).toBeEnabled();
    await expect(field).toHaveValue("");
    await expect(save).toBeDisabled();

    await field.fill("Use metric units.\nAsk before you add a dependency.");
    await expect(save).toBeEnabled();
    await save.click();
    // Save is offered again only for a new change, so a disabled button shows the save finished.
    await expect(save).toBeDisabled();
    await expect(page.getByText("Could not save rules.", { exact: false })).toHaveCount(0);

    await page.reload();
    await openRules();
    await expect(field).toHaveValue("Use metric units.\nAsk before you add a dependency.");
    await expect(save).toBeDisabled();
  } finally {
    await fixture.close();
  }
});

test("browser: approved conversation continues with no browser and reattaches without resubmitting", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  const gate = join(fixture.directory, "continue");
  const startReply = join(fixture.directory, "start-reply");
  try {
    const first = await fixture.open();
    await start(first.page, fixture.directory);
    await first.page.getByRole("button", { name: "Relay", exact: true }).click();
    const composer = first.page.getByRole("textbox", {
      name: "Message to orchestrator",
      exact: true,
    });
    await composer.focus();
    await composer.fill(
      JSON.stringify([
        { waitForFile: startReply },
        { message: "Before tab closed" },
        { waitForFile: gate },
        { message: "After tab closed" },
      ]),
    );
    await composer.press("Enter");
    const chat = first.page.locator(".orchestration-chat-page:visible");
    const status = chat.locator(".chat-status");
    const circle = status.locator(".cds--loading--small");
    const rowKinds = () =>
      chat
        .locator(".chat-row")
        .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-kind")));
    await expect(circle).toBeVisible();
    await expect(circle).not.toHaveCSS("animation-name", "none");
    await expect(status).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(status).toHaveCSS("border-top-width", "0px");
    await expect(status.locator(".chat-status-label")).toHaveCSS("animation-name", "none");
    // The live status is one row, and it is always the last row of the transcript.
    await expect(status).toHaveCount(1);
    await expect.poll(rowKinds).toEqual(["prompt", "status"]);
    await first.page.emulateMedia({ colorScheme: "dark" });
    await status.hover();
    await expect(circle.locator(".cds--loading__svg")).toHaveCSS("fill", "none");
    await expect(status).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await first.page.screenshot({ path: test.info().outputPath("chat-activity-circle-dark.png") });
    await first.page.emulateMedia({ reducedMotion: "reduce" });
    await expect(circle).toHaveCSS("animation-name", "none");
    await first.page.emulateMedia({ forcedColors: "none", reducedMotion: "no-preference" });
    await writeFile(startReply, "release");
    await expect(chat.getByRole("article", { name: "Assistant" })).toContainText(
      "Before tab closed",
    );
    await expect(chat.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    // The reply streams above the status; nothing in the conversation is in motion
    // except the status spinner, and nothing renders below the composer.
    await expect.poll(rowKinds).toEqual(["prompt", "reply", "status"]);
    const contract = await chat.evaluate((root) => {
      const surface = root.querySelector(".chat-surface");
      const moving = root
        .getAnimations({ subtree: true })
        .map((animation) => animation.effect)
        .filter((effect): effect is KeyframeEffect => effect instanceof KeyframeEffect)
        .map((effect) => effect.target)
        .filter((target): target is Element => target instanceof Element)
        .filter((target) => !target.closest(".chat-status-visual"))
        .map((target) => target.className.toString());
      return {
        moving,
        last: surface?.lastElementChild?.className,
        embedded: root.querySelectorAll("cds-aichat-container, cds-aichat-custom-element").length,
      };
    });
    expect(contract).toEqual({ moving: [], last: "chat-composer", embedded: 0 });
    // Reading earlier content stops following; one control returns to the newest row.
    const transcript = chat.locator(".chat-transcript");
    await transcript.evaluate((element) => {
      element.style.maxHeight = "60px";
    });
    // Following keeps the newest row in view once the content overflows.
    await expect.poll(() => transcript.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await transcript.evaluate((element) => element.scrollTo(0, 0));
    const jump = chat.getByRole("button", { name: "Jump to latest" });
    await expect(jump).toBeVisible();
    await jump.click();
    await expect(jump).toHaveCount(0);
    await expect(status).toBeInViewport();
    await transcript.evaluate((element) => {
      element.style.maxHeight = "";
    });
    const launches = await readdir(fixture.processLog);
    await first.context.close();
    await writeFile(gate, "release");
    const second = await fixture.open();
    await second.page.getByRole("button", { name: "Take control", exact: true }).click();
    await expect(second.page.getByRole("banner", { name: "Code60" })).toBeVisible();
    // A fresh window opens on the Factory; Relay is in Chats.
    await openChat(second.page);
    await second.page.getByRole("button", { name: "Relay", exact: true }).click();
    await expect(second.page.locator(".orchestration-chat-page:visible")).toContainText(
      "After tab closed",
    );
    expect(await readdir(fixture.processLog)).toEqual(launches);
    await expect(
      second.page.getByRole("textbox", { name: "Message to orchestrator", exact: true }),
    ).toBeEditable();
  } finally {
    await writeFile(gate, "release").catch(() => {});
    await fixture.close();
  }
});

test("browser: Relay keeps its conversation across a backend restart and scrolls back through saved pages", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const first = await fixture.open();
    await start(first.page, fixture.directory);
    await first.page.getByRole("button", { name: "Relay", exact: true }).click();
    let chat = first.page.locator(".orchestration-chat-page:visible");
    const composer = chat.getByRole("textbox", { name: "Message to orchestrator", exact: true });
    await composer.fill(JSON.stringify([{ message: "Reply before restart" }]));
    await composer.press("Enter");
    await expect(chat.getByRole("article", { name: "Assistant" })).toContainText(
      "Reply before restart",
    );
    await expect(composer).toBeEditable();
    await first.context.close();
    // A long earlier conversation, saved after the first request, as Relay's journal records it.
    await fixture.gateway.stop();
    const { RelayStore } = (await import(
      pathToFileURL(resolve("dist/application/relay-store.js")).href
    )) as typeof import("../src/application/relay-store.js");
    const store = await RelayStore.open(join(fixture.directory, "state/code60/relay"));
    try {
      for (let index = 0; index < 119; index++)
        await store.append({
          id: randomUUID(),
          role: index % 2 ? "assistant" : "human",
          at: new Date().toISOString(),
          text: `Saved message ${index}`,
        });
    } finally {
      await store.close();
    }
    await fixture.restart();
    const second = await fixture.open();
    await expect(second.page.getByRole("banner", { name: "Code60" })).toBeVisible();
    // A fresh window opens on the Factory; Relay is in Chats.
    await openChat(second.page);
    await second.page.getByRole("button", { name: "Relay", exact: true }).click();
    chat = second.page.locator(".orchestration-chat-page:visible");
    const saved = chat.locator('.chat-row[data-kind="saved"]');
    // The newest page is shown at once, below nothing but older saved pages.
    await expect(saved.last()).toContainText("Saved message 118");
    await expect(saved).toHaveCount(50);
    await expect(chat.getByRole("button", { name: /earlier|older/i })).toHaveCount(0);
    const transcript = chat.locator(".chat-transcript");
    const reading = saved.filter({ hasText: "Saved message 69" });
    await transcript.evaluate((element) => element.scrollTo(0, 0));
    await expect(saved).toHaveCount(100);
    // The reader stays on the message they were reading while rows are added above it.
    await expect(reading).toBeInViewport();
    await transcript.evaluate((element) => element.scrollTo(0, 0));
    await expect(saved).toHaveCount(121);
    await expect(saved.first()).toContainText(
      JSON.stringify([{ message: "Reply before restart" }]),
    );
    await expect(saved.nth(1)).toContainText("Reply before restart");
    await expect(saved.first().getByRole("button", { name: /copy/i })).toHaveCount(0);
    await expect(
      chat.getByRole("textbox", { name: "Message to orchestrator", exact: true }),
    ).toBeEditable();
  } finally {
    await fixture.close();
  }
});

test("browser: chat links require an explicit decision and open with an isolated opener", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page, context } = await fixture.open();
    await start(page, fixture.directory);
    await page.getByRole("button", { name: "Relay", exact: true }).click();
    const composer = page.getByRole("textbox", { name: "Message to orchestrator", exact: true });
    const url = "https://example.test/fixture?view=modal";
    await context.route(url, (route) =>
      route.fulfill({ contentType: "text/html", body: "Fixture destination" }),
    );
    await composer.fill(JSON.stringify([{ message: `[Fixture destination](${url})` }]));
    await composer.press("Enter");
    const source = page.getByRole("link", { name: /Fixture destination: https/ });
    await source.click();
    const dialog = page.getByRole("dialog", { name: "Open web link?", exact: true });
    await expect(dialog).toContainText(url);
    await page.mouse.click(2, 2);
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(source).toBeFocused();
    expect(context.pages()).toHaveLength(1);
    await source.press("Enter");
    const [destination] = await Promise.all([
      context.waitForEvent("page"),
      dialog.getByRole("button", { name: "Open link", exact: true }).click(),
    ]);
    await expect(destination).toHaveURL(url);
    expect(await destination.evaluate(() => window.opener === null)).toBe(true);
    await expect(dialog).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});

test("browser: custom assistant, memory settings and manual update information survive refresh", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    // Custom Assistants are created from the Chats history.
    await openChat(page);
    await page.getByRole("button", { name: "New Assistant", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "New Assistant", exact: true });
    await editor.getByLabel("Name", { exact: true }).fill("Browser reviewer");
    await editor
      .getByLabel("Special instructions", { exact: true })
      .fill("Review the requested change with concise findings.");
    await page.route("**/api/operation", async (route) => {
      if (route.request().postDataJSON()?.operation === "custom-agent")
        await route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ error: "Fixture save rejected" }),
        });
      else await route.continue();
    });
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      editor.getByRole("alert").filter({ hasText: "Fixture save rejected" }),
    ).toBeVisible();
    await expect(editor.getByLabel("Name", { exact: true })).toHaveValue("Browser reviewer");
    await expect(editor.getByLabel("Special instructions", { exact: true })).toHaveValue(
      "Review the requested change with concise findings.",
    );
    await page.unroute("**/api/operation");
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    const reviewerRow = page.locator('cds-aichat-history-panel-item[name="Browser reviewer"]');
    await expect(reviewerRow).toBeVisible();
    await reviewerRow.click();
    const reviewer = page.getByRole("main", { name: "Browser reviewer", exact: true });
    await expect(reviewer).toBeVisible();
    const reviewerInput = reviewer.getByRole("textbox", {
      name: "Message to orchestrator",
      exact: true,
    });
    await reviewerInput.fill(JSON.stringify([{ message: "Reviewer response" }]));
    await reviewerInput.press("Enter");
    await expect(reviewer.getByRole("article", { name: "Assistant" })).toHaveText(
      /Reviewer response/,
    );
    await app(page, "Memory");
    const memory = page.getByRole("switch", { name: "Memory", exact: true });
    await memory.focus();
    await page.keyboard.press("Space");
    await expect(memory).not.toBeChecked();
    await page.reload();
    await app(page, "Memory");
    await expect(memory).not.toBeChecked();
    await memory.focus();
    await page.keyboard.press("Space");
    await expect(memory).toBeChecked();
    await app(page, "Updates");
    await expect(page.locator(".updates-page, #app-updates").first()).toContainText(
      "does not check for or install updates",
    );
    await expect(page.locator("#app-updates")).toContainText("Installed version:");
    await page.setViewportSize({ width: 900, height: 760 });
    await page.screenshot({ path: test.info().outputPath("browser-manual-update.png") });
    expect(await readFile(join(fixture.directory, "projects.sqlite"))).toBeTruthy();
  } finally {
    await fixture.close();
  }
});

test("browser: Carbon application navigation, appearance controls and retained drafts", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    page.setDefaultTimeout(10_000);
    await start(page, fixture.directory);
    await openSystem(page);
    await expect(page.locator(".page-panel:not([hidden])")).toHaveCount(1);
    await expect(page.locator("#panel-system .navigation-list-row").first()).toBeVisible();
    await expect(page.locator("#panel-system [data-slot='card']")).toHaveCount(0);
    // The product navigation is a hamburger overlay at every width and starts closed.
    await expect(page.getByRole("button", { name: "Open product navigation" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Product navigation" })).toBeHidden();
    await page.screenshot({
      path: test.info().outputPath("carbon-system-light.png"),
      animations: "disabled",
    });
    // Measure visible content from the workspace edge across both shell layouts.
    async function expectPageAlignment(heading: string, content: string) {
      for (const [width, inset] of [
        [390, 16],
        [672, 32],
        [673, 96],
        [768, 96],
        [1600, 96],
      ] as const) {
        await page.setViewportSize({ width, height: 1000 });
        const workspace = page.locator(".app-workspace");
        const title = page.locator(heading).filter({ visible: true }).first();
        const body = page.locator(content).filter({ visible: true }).first();
        await expect
          .poll(async () => {
            const left = (element: Element) => element.getBoundingClientRect().left;
            const bounds = await workspace.evaluate((el) => el.getBoundingClientRect().toJSON());
            const panelRight = await workspace
              .locator(".page-panel:not([hidden])")
              .evaluate((el) => el.getBoundingClientRect().right);
            return [
              (await title.evaluate(left)) - bounds.left,
              (await body.evaluate(left)) - bounds.left,
              bounds.right - panelRight,
            ];
          })
          .toEqual([inset, inset, inset]);
      }
    }
    await expectPageAlignment(
      "#panel-system .content-page-title",
      "#panel-system .navigation-list",
    );
    const nav = page.getByRole("navigation", { name: "Product navigation" });
    await openNavigation(page);
    // System and Settings are rows that open their pages; nothing in the sidebar is a group.
    await expect(nav.locator("[id^=nav-group-]")).toHaveCount(0);
    await expect(nav.getByRole("tab", { name: "MCP Servers" })).toHaveCount(0);
    const settingsRow = nav.getByRole("tab", { name: "Settings", exact: true });
    // Responsive layout can settle before the sidebar's input fence is released.
    await expect(nav).toHaveJSProperty("inert", false);
    await settingsRow.press("Escape");
    await expect(nav).toBeHidden();
    await expect(page.locator("#navigation-menu-button")).toBeFocused();
    await expect(page.locator("#panel-system")).toBeVisible();
    await openNavigation(page);
    await settingsRow.click();
    // Choosing a destination closes the overlay navigation and returns focus to its menu button.
    await expect(nav).toBeHidden();
    await expect(page.locator("#navigation-menu-button")).toBeFocused();
    await page
      .locator("#panel-settings")
      .getByRole("button", { name: "Open MCP Servers", exact: true })
      .click();
    await expect(page.locator("#panel-mcp-servers")).toBeVisible();
    await openNavigation(page);
    // A page the Settings page lists selects the Settings row.
    await expect(settingsRow).toHaveAttribute("aria-selected", "true");
    // Scheduled Jobs keeps its command, and its id opens the Factory's Schedules tab.
    await openPageFromCommands(page, "Scheduled Jobs");
    await openNavigation(page);
    // Scheduled Jobs is the Factory's Schedules tab, so the Factory row is the selected one.
    await expect(nav.getByRole("tab", { name: "Factory", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(nav.getByRole("tab", { name: "Scheduled Jobs" })).toHaveCount(0);
    await page.getByRole("link", { name: "Skip to main content" }).press("Enter");
    await expect(page.locator("#panel-factory")).toBeFocused();
    await expectPageAlignment("#jobs-page-heading", "#panel-factory .cds--tabs");
    await openNavigation(page);
    const primary = nav.getByRole("tablist", { name: "Primary", exact: true });
    await expect(primary.getByRole("tab")).toHaveText([
      "Inbox",
      "Factory",
      "Projects",
      "Chats",
      "Search",
      "System",
      "Settings",
    ]);
    await primary.getByRole("tab", { name: "System", exact: true }).click();
    const systemPage = page.locator("#panel-system");
    await expect(
      page.getByRole("heading", { name: "System", level: 1, exact: true }),
    ).toBeVisible();
    await expectPageAlignment(
      "#panel-system .content-page-title",
      "#panel-system .navigation-list",
    );
    await expect(systemPage.locator(".navigation-destination")).toHaveText([
      "Codebase Index",
      "Data Viewer",
      "Debugger",
      "Health Check",
      "Maintenance",
      "Memory",
      "OpenSpec",
      "Services",
      "Specs",
      "Usage",
    ]);
    await openSettings(page);
    const settingsPage = page.locator("#panel-settings");
    await expect(
      page.getByRole("heading", { name: "Settings", level: 1, exact: true }),
    ).toBeVisible();
    await expect(settingsPage.locator(".navigation-destination")).toHaveText([
      "About",
      "Appearance",
      "Auto-Approve",
      "Auto-Refresh",
      "Clone Code60",
      "Commands",
      "Container Preview",
      "Decision Model",
      "GitHub",
      "Keyboard Shortcuts",
      "MCP Servers",
      "Memory Tester",
      "Mission Control",
      "Notifications",
      "Plugins",
      "Providers",
      "Remote Access (Beta)",
      "Retrieval Tests",
      "Rules",
      "System Prompts",
      "Table Defaults",
      "Text",
      "TokenVision",
      "Updates",
    ]);
    await settingsPage.getByRole("button", { name: "Open System Prompts", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "System Prompts", level: 1, exact: true }),
    ).toBeVisible();
    const promptPanel = page.locator("#panel-prompts");
    await expect(promptPanel.locator(".prompt-system-toggle span:first-of-type")).toHaveText([
      "Command",
      "Context",
      "Contract",
      "Handoff",
      "Memory",
      "Plan",
      "Review",
      "Spec",
      "Task",
      "Utility",
      "Worker",
      "Workflow",
    ]);
    await expect(promptPanel.locator(".prompt-editor-id-badge code")).toHaveText(
      "contract.operating",
    );
    const promptFilter = promptPanel.getByRole("searchbox", { name: "Filter prompts" });
    await promptFilter.fill("plan.accepted.project");
    await promptPanel.getByRole("button", { name: /plan\.accepted\.project/ }).click();
    await expect(promptPanel.locator(".prompt-editor-id-badge code")).toHaveText(
      "plan.accepted.project",
    );
    await promptPanel.getByLabel("Template", { exact: true }).fill("Run accepted plan {{planId}}.");
    await promptPanel.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      promptPanel.locator(".prompt-editor-meta-card").getByText("Saved edit", { exact: true }),
    ).toBeVisible();
    await promptPanel.getByRole("button", { name: "Actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Reset to default", exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Reset template", exact: true })
      .click();
    await expect(
      promptPanel.locator(".prompt-editor-meta-card").getByText("Saved edit", { exact: true }),
    ).toBeHidden();
    await promptFilter.fill("contract.relay-addendum");
    await promptPanel.getByRole("button", { name: /contract\.relay-addendum/ }).click();
    await expect(promptPanel.locator(".prompt-editor-id-badge code")).toHaveText(
      "contract.relay-addendum",
    );
    await expect(promptPanel.locator(".prompt-editor-readonly-note")).toContainText(
      "Read-only prompt",
    );
    await expect(promptPanel.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
    await promptFilter.fill("");
    await openSettingsPage(page, "Commands");
    await expect(
      page.getByRole("heading", { name: "Commands", level: 1, exact: true }),
    ).toBeVisible();
    const commandsPanel = page.locator("#panel-commands");
    const form = commandsPanel.locator("form");
    await expectPageAlignment(
      "#panel-commands .content-page-title",
      "#panel-commands .prompt-editor-list",
    );
    await expect(form.locator("[aria-invalid=true]")).toHaveCount(0);
    await commandsPanel.getByRole("button", { name: "Actions", exact: true }).click();
    await expect(
      page.getByRole("menuitem", { name: "Discard changes", exact: true }),
    ).toBeDisabled();
    await page.keyboard.press("Escape");
    const name = form.getByLabel("Name", { exact: true });
    await name.fill("Invalid name");
    await name.press("Tab");
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await expect(form.getByText("Use 1–64 lowercase letters, digits or hyphens")).toBeVisible();
    await name.fill("review");
    await expect(name).not.toHaveAttribute("aria-invalid", "true");
    await commandsPanel.getByRole("button", { name: "Actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Discard changes", exact: true }).click();
    await expect(name).toHaveValue("");
    await commandsPanel.getByRole("button", { name: "Save", exact: true }).click();
    await expect(form.getByLabel("Title", { exact: true })).toBeFocused();
    await expect(form.locator("[aria-invalid=true]")).toHaveCount(3);
    await app(page, "Appearance");
    const appearance = page.locator("#panel-settings-appearance");
    await expect(appearance.getByRole("switch", { name: "Monochrome" })).toHaveCount(0);
    const picker = appearance.getByLabel("Accent color", { exact: true });
    const reset = appearance.getByRole("button", { name: "Reset to verdigris" });
    await expect(picker).toHaveValue("#43b3ae");
    await expect(reset).toBeDisabled();
    const otherTab = await page.context().newPage();
    await otherTab.goto(page.url());
    await expect(otherTab.locator("html")).toHaveCSS("--code60-accent", "#43b3ae");
    await picker.fill("#813051");
    await expect(otherTab.locator("html")).toHaveCSS("--code60-accent", "#813051");
    await otherTab.close();
    await expect(reset).toHaveCSS("color", "rgb(129, 48, 81)");
    await page.reload();
    await expect(picker).toHaveValue("#813051");
    await appearance.getByRole("combobox", { name: "Theme", exact: true }).selectOption("dark");
    await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "dark");
    await expect(reset).toHaveCSS("color", "rgb(194, 174, 180)");
    await openChat(page);
    const prompt = page.getByRole("textbox", { name: "Message to orchestrator", exact: true });
    await expect(prompt).toHaveCSS("--cds-link-primary", "#c2aeb4");
    await app(page, "Appearance");
    await page.emulateMedia({ forcedColors: "active" });
    await expect(page.locator("html")).toHaveCSS("--cds-link-primary", "LinkText");
    await page.emulateMedia({ forcedColors: "none" });
    await reset.click();
    await expect(picker).toHaveValue("#43b3ae");
    await openNavigation(page);
    await page.screenshot({
      path: test.info().outputPath("carbon-appearance-dark.png"),
      animations: "disabled",
    });
    await appearance.getByRole("combobox", { name: "Theme", exact: true }).selectOption("light");
    await openSettingsPage(page, "Text");
    const size = page
      .locator("#panel-settings-text")
      .getByRole("combobox", { name: "Interface text size", exact: true })
      .first();
    await size.selectOption("18");
    await size.press("Tab");
    await expect(size).toHaveValue("18");
    await openChat(page);
    const composer = page
      .locator(".orchestration-chat-page:visible")
      .getByRole("textbox", { name: "Message to orchestrator", exact: true });
    await expect(composer).toBeEditable();
    await expect
      .poll(() =>
        page
          .locator(".chat-workspace-body")
          .evaluate((body) =>
            Math.round(
              body.getBoundingClientRect().height -
                (body.parentElement?.getBoundingClientRect().height ?? 0),
            ),
          ),
      )
      .toBe(0);
    await composer.fill("Unsent Carbon migration draft");
    for (const [label, panelId] of [
      ["Memory Tester", "episodic-memory"],
      ["Retrieval Tests", "rag"],
      ["About", "settings-about"],
      ["Auto-Approve", "settings-auto-approve"],
      ["Auto-Refresh", "settings-polling-settings"],
      ["Plugins", "settings-plugins"],
      ["Rules", "settings-rules"],
      ["Table Defaults", "settings-table-defaults"],
      ["Updates", "settings-updates"],
      ["Remote Access (Beta)", "web-server"],
    ] as const) {
      await openSettingsPage(page, label);
      await expect(page.locator(`#panel-${panelId}`)).toBeVisible();
      await expect(page.getByRole("heading", { name: label, exact: true })).toBeVisible();
    }
    await openSystemPage(page, "Data Viewer");
    await expect(page.locator("#panel-tables")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Data Viewer", exact: true })).toBeVisible();
    await openNavigation(page);
    await page.setViewportSize({ width: 1600, height: 1280 });
    await page.screenshot({ path: test.info().outputPath("sidebar-rows.png") });
    await app(page, "Memory");
    await openChat(page);
    await expect(composer).toHaveValue("Unsent Carbon migration draft");
    expect(fixture.gateway.application.snapshot().runs).toHaveLength(0);
  } finally {
    await fixture.close();
  }
});

test("browser: Carbon scheduled jobs edit, run, evidence, cancellation and browser independence", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const fixture = await browserApp(browser);
  const repo = join(fixture.directory, "scheduled-repo");
  const gate = join(fixture.directory, "release-schedule");
  const cancelGate = join(fixture.directory, "cancel-schedule");
  await mkdir(repo);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8", timeout: 10_000 });
  git("init", "-q", "-b", "main");
  await writeFile(join(repo, "result.txt"), "original\n");
  await writeFile(join(repo, "unrelated.txt"), "base\n");
  git("add", ".");
  commitFixture(repo);
  await writeFile(join(repo, "unrelated.txt"), "staged\n");
  git("add", "unrelated.txt");
  await writeFile(join(repo, "unrelated.txt"), "unstaged\n");
  const head = git("rev-parse", "HEAD");
  const index = await readFile(join(repo, ".git/index"));
  const jobName = "Carbon scheduled checks";
  const savedPrompt = (wait: string) =>
    JSON.stringify([
      { waitForFile: wait },
      { write: { path: "result.txt", content: "scheduled result\n" } },
      { message: "Schedule completed offline" },
    ]);
  let ownedPids: number[] = [];
  const unchanged = async () => {
    expect(await readFile(join(repo, "result.txt"), "utf8")).toBe("original\n");
    expect(await readFile(join(repo, "unrelated.txt"), "utf8")).toBe("unstaged\n");
    expect(git("show", ":unrelated.txt")).toBe("staged\n");
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(await readFile(join(repo, ".git/index"))).toEqual(index);
  };
  try {
    const first = await fixture.open();
    first.page.setDefaultTimeout(10_000);
    await start(first.page, fixture.directory);
    await openSystemPage(first.page, "Services");
    // A page the System page lists selects the System row.
    const appsTab = first.page
      .getByRole("navigation", { name: "Product navigation" })
      .getByRole("tab", { name: "System", exact: true });
    const tabStyles = () =>
      appsTab.evaluate((element) => {
        const style = getComputedStyle(element);
        return { font: style.font, background: style.backgroundColor, border: style.borderRadius };
      });
    await openNavigation(first.page);
    await first.page.mouse.move(1590, 10);
    await expect(appsTab).toHaveCSS("background-color", "rgb(224, 224, 224)");
    const shellBefore = await tabStyles();
    await app(first.page, "Scheduled Jobs");
    const panel = first.page.locator("#panel-factory");
    const pageContent = first.page.locator(".carbon-scheduled-jobs:not(.carbon-job-modal-host)");
    await expect(pageContent.getByText("No scheduled jobs.", { exact: true })).toBeVisible();
    const tab = (page: Page, name: string) =>
      page
        .getByRole("tablist", { name: "Scheduled Jobs views" })
        .getByRole("tab", { name, exact: true });
    const menu = async (page: Page, action: string) => {
      await page.getByRole("button", { name: `Actions for ${jobName}`, exact: true }).click();
      return page.getByRole("menuitem", { name: action, exact: true });
    };
    // Held as the Factory's Schedules tab, the page keeps Factory as its title.
    await expect(panel.getByRole("heading", { name: "Factory", level: 1 })).toBeVisible();
    await tab(first.page, "Execution history").click();
    await expect(pageContent.getByText("No executions yet.", { exact: true })).toBeVisible();
    await tab(first.page, "Schedules").click();
    await expect(
      first.page.getByRole("button", { name: "Scheduled Jobs actions", exact: true }),
    ).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "New scheduled job", exact: true })).toHaveCSS(
      "background-color",
      "rgb(39, 112, 108)",
    );
    await expect(panel.getByRole("button", { name: "New scheduled job", exact: true })).toHaveCSS(
      "height",
      "40px",
    );
    await panel.getByRole("button", { name: "New scheduled job", exact: true }).click();
    const form = first.page.getByRole("region", { name: "New scheduled job", exact: true });
    await expect(form.getByLabel("Name", { exact: true })).toBeFocused();
    await form.getByLabel("Name", { exact: true }).fill(jobName);
    await form.getByLabel("Saved prompt", { exact: true }).fill(savedPrompt(gate));
    await expect(form.getByLabel("Schedule enabled", { exact: true })).not.toBeChecked();
    await form.getByLabel("Frequency", { exact: true }).selectOption("weekly");
    await expect(form.getByLabel("Mon", { exact: true })).toBeChecked();
    await form.getByLabel("Mon", { exact: true }).focus();
    await first.page.keyboard.press("Space");
    await expect(form.getByLabel("Mon", { exact: true })).not.toBeChecked();
    await expect(form.getByText("Enter a valid schedule", { exact: true })).toBeVisible();
    await form.getByLabel("Frequency", { exact: true }).selectOption("interval");
    await form.getByLabel("Every (minutes)", { exact: true }).fill("0");
    await expect(form.getByText("Enter a valid schedule", { exact: true })).toBeVisible();
    await form.getByLabel("Frequency", { exact: true }).selectOption("daily");
    await form.getByRole("button", { name: "Choose repository", exact: true }).click();
    const chooser = first.page.getByRole("dialog", { name: "Choose repository", exact: true });
    await expect(chooser).toBeVisible();
    const chooseRepository = chooser.getByRole("button", {
      name: "Choose repository",
      exact: true,
    });
    // Only Git repository roots can be chosen; choosing one is the whole confirmation.
    await pickerLabel(chooser, "processes").click();
    await expect(chooseRepository).toBeDisabled();
    await expect(chooser.locator(".picker-selected")).toContainText("Not a Git repository");
    await pickerLabel(chooser, "scheduled-repo").click();
    await chooseRepository.click();
    await expect(chooser).toHaveCount(0);
    await expect(form.getByRole("button", { name: "Create job", exact: true })).toBeEnabled();
    await first.page.screenshot({ path: test.info().outputPath("carbon-job-form-light.png") });
    await form.getByRole("button", { name: "Create job", exact: true }).click();
    await expect(form).toHaveCount(0);
    await expect(pageContent.getByRole("button", { name: `Expand ${jobName}` })).toBeFocused();
    await pageContent.getByRole("button", { name: `Expand ${jobName}` }).click();
    await (await menu(first.page, "Edit job")).click();
    const edit = pageContent.getByRole("region", { name: "Edit scheduled job", exact: true });
    await expect(edit.getByRole("button", { name: "Save changes", exact: true })).toBeDisabled();
    await edit.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(
      pageContent.getByRole("button", { name: `Actions for ${jobName}`, exact: true }),
    ).toBeFocused();
    await (await menu(first.page, "Edit job")).click();
    await edit.getByLabel("Local base branch").fill("missing-fixture-branch");
    await edit.getByRole("button", { name: "Save changes" }).click();
    await expect(edit.getByText("Could not save the job.", { exact: true })).toBeVisible();
    await expect(edit.getByLabel("Local base branch")).toHaveValue("missing-fixture-branch");
    await expect(edit.getByLabel("Saved prompt")).toHaveValue(savedPrompt(gate));
    await edit.getByLabel("Local base branch").fill("main");
    await edit.getByLabel("Turn timeout", { exact: true }).fill("15m");
    await edit.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(edit).toHaveCount(0);
    await expect(pageContent).toContainText("15m");
    await unchanged();
    await first.page.getByRole("button", { name: `Run ${jobName}`, exact: true }).click();
    await expect(
      first.page.getByRole("button", { name: `Stop ${jobName}`, exact: true }),
    ).toBeVisible();
    await expect(await menu(first.page, "Delete")).toBeDisabled();
    await first.page.keyboard.press("Escape");
    await expect(pageContent.getByText("Paused", { exact: true })).toBeVisible();
    await first.context.close();
    await writeFile(gate, "continue");

    const second = await fixture.open();
    second.page.setDefaultTimeout(10_000);
    await second.page.getByRole("button", { name: "Take control", exact: true }).click();
    await expect(second.page.getByRole("banner", { name: "Code60" })).toBeVisible();
    await app(second.page, "Scheduled Jobs");
    const content = second.page.locator(".carbon-scheduled-jobs:not(.carbon-job-modal-host)");
    await expect(
      second.page.getByRole("button", { name: `Run ${jobName}`, exact: true }),
    ).toBeVisible();
    await (await menu(second.page, "View history")).click();
    await expect(content.getByText(`Schedule: ${jobName}`)).toBeVisible();
    const table = content.getByRole("table", { name: "Execution history", exact: true });
    await expect(table).toContainText("finished");
    const history = (await fixture.gateway.scheduler?.request({ action: "history" })) as {
      status: string;
      runId: string;
    }[];
    expect(history).toHaveLength(1);
    expect(history[0]?.status).toBe("finished");
    const current = fixture.gateway.application.snapshot();
    const worker = [
      ...current.runs,
      ...loadedProjects(current).flatMap((project) => project.workerSummaries ?? []),
    ].find((run) => run.record.id === history[0]?.runId);
    // Scheduled runs belong to the scheduler, rather than interactive application runs.
    expect(worker).toBeUndefined();
    const worktreeLines = git("worktree", "list", "--porcelain")
      .split("\n")
      .filter((line) => line.startsWith("worktree "));
    const output = await Promise.all(
      worktreeLines.slice(1).map((line) => readFile(join(line.slice(9), "result.txt"), "utf8")),
    );
    expect(output).toContain("scheduled result\n");
    await unchanged();
    await content
      .getByRole("searchbox", { name: "Search current history page", exact: true })
      .fill("no-match");
    await expect(table).toContainText("No executions match this search.");
    await content
      .getByRole("searchbox", { name: "Search current history page", exact: true })
      .fill("finished");
    await expect(table.getByRole("radio")).toHaveCount(1);
    await table.getByRole("radio").focus();
    await second.page.keyboard.press("Space");
    await expect(table.getByRole("radio")).toBeChecked();
    const transcriptButton = content.getByRole("button", { name: "Transcript", exact: true });
    await transcriptButton.click();
    const transcript = second.page.getByRole("dialog", {
      name: "Execution transcript",
      exact: true,
    });
    await expect(transcript).toContainText("Schedule completed offline");
    await expect(
      transcript.getByRole("button", { name: "Close Execution transcript", exact: true }),
    ).toBeFocused();
    await second.page.keyboard.press("Escape");
    await expect(transcript).toHaveCount(0);
    await expect(transcriptButton).toBeFocused();
    await content.getByRole("button", { name: "Changes", exact: true }).click();
    const changes = second.page.getByRole("dialog", {
      name: "Read-only execution evidence",
      exact: true,
    });
    await expect(changes).toContainText("result.txt");
    await second.page.screenshot({ path: test.info().outputPath("carbon-job-evidence.png") });
    await second.page.keyboard.press("Escape");
    await expect(changes).toHaveCount(0);
    await expect(content.getByRole("button", { name: "Changes", exact: true })).toBeFocused();
    await second.page.screenshot({ path: test.info().outputPath("carbon-jobs-history-light.png") });
    await tab(second.page, "Schedules").click();
    await (await menu(second.page, "Edit job")).click();
    const secondEdit = content.getByRole("region", { name: "Edit scheduled job", exact: true });
    await secondEdit.getByLabel("Saved prompt", { exact: true }).fill(savedPrompt(cancelGate));
    await secondEdit.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(secondEdit).toHaveCount(0);
    await second.page.getByRole("button", { name: `Run ${jobName}`, exact: true }).click();
    await second.page.getByRole("button", { name: `Stop ${jobName}`, exact: true }).click();
    await tab(second.page, "Execution history").click();
    await content
      .getByRole("searchbox", { name: "Search current history page", exact: true })
      .fill("");
    await expect(table).toContainText("cancelled");
    await unchanged();
    await content
      .getByRole("searchbox", { name: "Search current history page", exact: true })
      .fill("");
    await expect(table.getByRole("radio")).toHaveCount(2);
    await table
      .getByRole("columnheader", { name: /Started/ })
      .getByRole("button")
      .click();
    await expect(table.getByRole("columnheader", { name: /Started/ })).toHaveAttribute(
      "aria-sort",
      "ascending",
    );
    await content.getByRole("button", { name: "Show all schedules", exact: true }).click();
    // System mode follows the browser's resolved color scheme without altering saved appearance.
    await second.page.emulateMedia({ colorScheme: "dark" });
    await expect(content).toHaveCSS("background-color", "rgb(22, 22, 22)");
    await second.page.emulateMedia({ colorScheme: "light" });
    await expect(content).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await tab(second.page, "Schedules").click();
    await second.page.getByRole("button", { name: "Workspace", exact: true }).click();
    await second.page.getByLabel("Color theme", { exact: true }).selectOption("dark");
    await second.page.keyboard.press("Escape");
    await expect(content).toHaveCSS("background-color", "rgb(22, 22, 22)");
    await expect(content).toHaveCSS("color", "rgb(244, 244, 244)");
    await second.page.screenshot({
      path: test.info().outputPath("carbon-jobs-dark.png"),
      animations: "disabled",
    });
    await second.page.getByRole("button", { name: "Workspace", exact: true }).click();
    await second.page.getByLabel("Color theme", { exact: true }).selectOption("light");
    await second.page.keyboard.press("Escape");
    await second.page.setViewportSize({ width: 390, height: 844 });
    await second.page.getByRole("button", { name: "Open product navigation" }).click();
    await expect(
      second.page
        .getByRole("navigation", { name: "Product navigation" })
        .getByRole("tab", { name: "Factory", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await second.page.getByRole("button", { name: "Close product navigation" }).click();
    await second.page.screenshot({
      path: test.info().outputPath("carbon-jobs-mobile.png"),
      animations: "disabled",
    });
    await second.page.setViewportSize({ width: 800, height: 800 });
    await second.page.evaluate(() => {
      document.documentElement.style.zoom = "2";
    });
    const secondPanel = second.page.locator("#panel-factory");
    await expect(
      secondPanel.getByRole("button", { name: "New scheduled job", exact: true }),
    ).toBeVisible();
    await secondPanel
      .getByRole("button", { name: "New scheduled job", exact: true })
      .scrollIntoViewIfNeeded();
    await second.page.screenshot({
      path: test.info().outputPath("carbon-jobs-zoom-narrow.png"),
      animations: "disabled",
    });
    await second.page.evaluate(() => {
      document.documentElement.style.zoom = "";
    });
    await second.page.emulateMedia({ reducedMotion: "reduce", forcedColors: "active" });
    await expect(
      secondPanel.getByRole("button", { name: "New scheduled job", exact: true }),
    ).toHaveCSS("transition-duration", "0s");
    await second.page.screenshot({ path: test.info().outputPath("carbon-jobs-forced-colors.png") });
    await second.page.emulateMedia({ reducedMotion: "no-preference", forcedColors: "none" });
    await second.page.setViewportSize({ width: 1600, height: 1000 });

    await (await menu(second.page, "Delete")).click();
    await second.page
      .getByRole("dialog", { name: "Delete automation?", exact: true })
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    await expect(
      second.page.getByRole("button", { name: `Run ${jobName}`, exact: true }),
    ).toBeVisible();
    await (await menu(second.page, "Delete")).click();
    await second.page
      .getByRole("dialog", { name: "Delete automation?", exact: true })
      .getByRole("button", { name: "Delete automation", exact: true })
      .click();
    await expect(content.getByText("No scheduled jobs.", { exact: true })).toBeVisible();
    await tab(second.page, "Execution history").click();
    await expect(table.getByRole("radio")).toHaveCount(2);
    await openSystemPage(second.page, "Services");
    await openNavigation(second.page);
    await second.page.mouse.move(1590, 10);
    await expect
      .poll(() =>
        second.page
          .getByRole("navigation", { name: "Product navigation" })
          .getByRole("tab", { name: "System", exact: true })
          .evaluate((element) => {
            const style = getComputedStyle(element);
            return {
              font: style.font,
              background: style.backgroundColor,
              border: style.borderRadius,
            };
          }),
      )
      .toEqual(shellBefore);
    ownedPids = await Promise.all(
      (await readdir(fixture.processLog)).map(
        async (name) =>
          JSON.parse(await readFile(join(fixture.processLog, name), "utf8")).pid as number,
      ),
    );
  } finally {
    await writeFile(gate, "continue").catch(() => {});
    await writeFile(cancelGate, "continue").catch(() => {});
    await fixture.close();
    for (const pid of ownedPids) expect(() => process.kill(pid, 0)).toThrow();
  }
});

test("browser: confirmed Stop Backend closes the runtime and preserves its database", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    await page.getByRole("button", { name: "Workspace", exact: true }).click();
    await page.getByRole("button", { name: "Stop Code60 Backend", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Stop Code60 Backend?", exact: true })
      .getByRole("button", { name: "Stop backend", exact: true })
      .click();
    await expect
      .poll(async () =>
        fetch(fixture.gateway.origin).then(
          () => false,
          () => true,
        ),
      )
      .toBe(true);
    expect(
      (await readFile(join(fixture.directory, "projects.sqlite"))).subarray(0, 16).toString(),
    ).toBe("SQLite format 3\0");
    await fixture.restart();
    const next = await fixture.open();
    await expect(next.page.getByRole("banner", { name: "Code60" })).toBeVisible();
    // The preserved database reopens, so a fresh window starts on the Factory.
    await expect(next.page.getByRole("main", { name: "Factory", exact: true })).toBeVisible();
    expect(fixture.gateway.application.snapshot().runs).toHaveLength(0);
  } finally {
    await fixture.close();
  }
});

test("browser: pending agent permission survives refresh and cancellation prevents later writes", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  const forbidden = join(fixture.directory, "must-not-exist.txt");
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    await turnOffAutoApprove(page);
    await page.getByRole("button", { name: "Relay", exact: true }).click();
    const chat = page.locator(".orchestration-chat-page:visible");
    const composer = chat.getByRole("textbox", { name: "Message to orchestrator", exact: true });
    await composer.fill(
      JSON.stringify([
        { permission: { id: "browser-deny", title: "Run fixture command", kind: "execute" } },
      ]),
    );
    await composer.press("Enter");
    await expect(chat.getByRole("button", { name: "Deny", exact: true })).toBeVisible();
    await page.reload();
    await openChat(page);
    await expect(
      chat.getByRole("region", { name: "Pending approvals", exact: true }),
    ).toContainText("Run fixture command");
    await chat.getByRole("button", { name: "Deny", exact: true }).click();
    await expect(chat).toContainText("permission browser-deny: opt-reject_once");
    await expect(chat.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    await composer.fill(
      JSON.stringify([
        { message: "Waiting for cancellation" },
        { hang: "cancellable" },
        { write: { path: forbidden, content: "bad" } },
      ]),
    );
    await composer.press("Enter");
    await expect(chat).toContainText("Waiting for cancellation");
    await chat.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(composer).toBeEditable();
    await expect(chat.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await expect(readFile(forbidden)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await fixture.close();
  }
});

test("browser: navigation retains two projects and searches their real files", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  const repositories: string[] = [];
  for (const name of ["alpha", "beta"]) {
    const repo = join(fixture.directory, name);
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    await writeFile(join(repo, "README.md"), `${name} browser search evidence\n`);
    execFileSync("git", ["add", "."], { cwd: repo });
    commitFixture(repo);
    repositories.push(repo);
  }
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    await openProject(page, fixture.directory, "alpha");
    await openProject(page, fixture.directory, "beta");
    const snapshot = await page.evaluate(() => window.code60.snapshot());
    expect(
      loadedProjects(snapshot)
        .map((project) => project.path)
        .sort(),
    ).toEqual(repositories.sort());
    await openSearch(page);
    const search = page.getByRole("main", { name: "Search", exact: true });
    await search
      .getByRole("searchbox", { name: "Query", exact: true })
      .fill("browser search evidence");
    await search.getByRole("button", { name: "Search", exact: true }).click();
    const results = search.getByRole("list", { name: "Search results", exact: true });
    await expect(results).toContainText("alpha");
    await expect(results).toContainText("beta");
    for (const repo of repositories) {
      expect(await readFile(join(repo, "README.md"), "utf8")).toContain("browser search evidence");
      expect(execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" })).toBe(
        "",
      );
    }
    // Beta opened last; alpha's file result opens alpha's file in this window.
    await results
      .getByRole("listitem")
      .filter({ hasText: "alpha" })
      .locator(".search-result-title button")
      .first()
      .click();
    await expect(page.getByText("alpha browser search evidence").first()).toBeVisible();
  } finally {
    await fixture.close();
  }
});

test("browser: resumes a verified destination per database and recovers a removed conversation without running it", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    const scope = (name: string) =>
      `code60.resume.${JSON.stringify(join(fixture.directory, name))}`;
    const first = scope("projects.sqlite");
    // With a database, the wordmark and a saved Home both open the Factory.
    await openHome(page);
    await expect(page.getByRole("main", { name: "Factory", exact: true })).toBeVisible();
    await expect(page.locator("#panel-home")).toBeHidden();
    await openSearch(page);
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), first))
      .toBe(JSON.stringify({ page: "search" }));
    await page.reload();
    await expect(page.locator("#panel-search")).toBeVisible();
    const launches = await readdir(fixture.processLog);
    await page.evaluate(
      (key) =>
        localStorage.setItem(key, JSON.stringify({ page: "chat", chat: "removed-conversation" })),
      first,
    );
    await page.reload();
    // A saved chat that no longer exists falls back to the Factory once a database is connected.
    await expect(page.getByRole("main", { name: "Factory", exact: true })).toBeVisible();
    await page.evaluate(
      (key) => localStorage.setItem(key, JSON.stringify({ page: "home" })),
      first,
    );
    await page.reload();
    await expect(page.getByRole("main", { name: "Factory", exact: true })).toBeVisible();
    await openSearch(page);
    await page.getByRole("button", { name: "Workspace", exact: true }).click();
    await page.locator(".footer-database-create").click();
    const chooser = page.getByRole("dialog", { name: "Create database", exact: true });
    await pickerLabel(chooser, fixture.directory).click();
    await chooser.getByLabel("Database filename", { exact: true }).fill("second.sqlite");
    await chooser.getByRole("button", { name: "Create database", exact: true }).click();
    await expect(chooser).toHaveCount(0);
    await expect(page.getByRole("main", { name: "Factory", exact: true })).toBeVisible();
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), scope("second.sqlite")))
      .toBe(JSON.stringify({ page: "factory" }));
    expect(await page.evaluate((key) => localStorage.getItem(key), first)).toBe(
      JSON.stringify({ page: "search" }),
    );
    expect(await readdir(fixture.processLog)).toEqual(launches);
  } finally {
    await fixture.close();
  }
});

test("browser: reads a search result in place under the query and recovers from no matches", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const project = "cedar-release";
    const path = join(fixture.directory, project);
    await mkdir(path);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: path });
    await writeFile(join(path, "README.md"), "# Cedar release\nReview the release checklist.\n");
    execFileSync("git", ["add", "README.md"], { cwd: path });
    commitFixture(path);
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    await openSearch(page);
    await expect(page.getByRole("heading", { name: "No projects in this database" })).toBeVisible();
    await page.getByRole("button", { name: "Open project", exact: true }).click();
    // It opens the folder tree directly.
    await expect(page.getByRole("dialog", { name: "Choose folder", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await openProject(page, fixture.directory, project);
    await openSearch(page);
    const panel = page.locator("#panel-search");
    const query = panel.getByRole("searchbox", { name: "Query", exact: true });
    await query.fill("cedar");
    await query.press("Enter");
    const list = panel.getByRole("list", { name: "Search results" });
    const result = list.getByRole("listitem").first();
    await expect(result).toContainText(/cedar/i);
    await expect(result.getByRole("heading", { level: 3 }).getByRole("button")).toBeVisible();
    await expect(query).toHaveValue("cedar");
    await page.screenshot({ path: test.info().outputPath("search-results.png") });
    await panel.getByRole("button", { name: "Clear search input", exact: true }).click();
    await expect(query).toHaveValue("");
    await expect(query).toBeFocused();
    await expect(list).toHaveCount(0);
    await query.fill("unmatched446247ceacd");
    await query.press("Enter");
    await expect(list).toHaveCount(0);
    await panel.getByRole("button", { name: "Clear search", exact: true }).click();
    await expect(query).toHaveValue("");
    let unavailable = true;
    await page.route("**/api/operation", async (route) => {
      if (unavailable && route.request().postDataJSON().operation === "project-search") {
        unavailable = false;
        await route.fulfill({ status: 503, json: { error: "Fixture source offline" } });
      } else await route.continue();
    });
    await query.fill("cedar");
    await query.press("Enter");
    await expect(
      panel.getByRole("alert").filter({ hasText: "Fixture source offline" }),
    ).toBeVisible();
    await panel.getByRole("button", { name: "Retry search" }).click();
    await expect(result).toBeVisible();
  } finally {
    await fixture.close();
  }
});

test("browser: concurrent project conversations retain their own streaming response and draft", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  const names = ["release-client", "release-server"];
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    const chat = page.locator(".orchestration-chat-page:visible");
    const composer = chat.getByRole("textbox", { name: "Message to orchestrator" });
    const select = async (name: string) => {
      const entry = page
        .locator(
          `cds-aichat-history-panel-menu[data-history-group="${name}"] cds-aichat-history-panel-item`,
        )
        .first();
      await entry.click();
      await expect(entry).toHaveAttribute("selected", "");
      const id = await entry.getAttribute("id");
      if (!id) throw new Error("Selected conversation is missing its navigation identity.");
      await expect(page.locator("#panel-chat")).toHaveAttribute("aria-labelledby", id);
      await expect(chat).not.toHaveAttribute("inert", "");
      // The window shows a chat of that project; the backend's selection need not move.
      await expect
        .poll(async () => {
          const shown = await chat.getAttribute("data-chat-id");
          const chats = await page.evaluate(
            async (path) =>
              (await window.code60.snapshot()).knownProjects?.find(
                (entry) => entry.instanceId && entry.loaded && entry.path === path,
              )?.loaded?.chatIds ?? [],
            join(fixture.directory, name),
          );
          return shown !== null && chats.includes(shown);
        })
        .toBe(true);
    };
    for (const name of names) {
      const repo = join(fixture.directory, name);
      await mkdir(repo);
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
      await writeFile(join(repo, "README.md"), name);
      execFileSync("git", ["add", "README.md"], { cwd: repo });
      commitFixture(repo);
      await openProject(page, fixture.directory, name);
      await newProjectSession(page, name);
    }
    for (const name of names) {
      await select(name);
      await composer.fill(
        JSON.stringify([
          { message: `Started ${name}` },
          { waitForFile: join(fixture.directory, `${name}.gate`) },
          { message: `Completed ${name}` },
        ]),
      );
      await composer.press("Enter");
      await expect(chat.getByText(`Started ${name}`, { exact: true })).toBeVisible();
    }
    await writeFile(join(fixture.directory, "release-server.gate"), "continue");
    await expect(chat.getByRole("article", { name: "Assistant" })).toContainText(
      "Completed release-server",
    );
    await composer.fill("Server follow-up draft");
    await select("release-client");
    await expect(chat.getByText("Started release-client", { exact: true })).toBeVisible();
    await expect(chat.getByRole("article", { name: "Assistant" })).not.toContainText(
      "Completed release-server",
    );
    await writeFile(join(fixture.directory, "release-client.gate"), "continue");
    await expect(chat.getByRole("article", { name: "Assistant" })).toContainText(
      "Completed release-client",
    );
    await select("release-server");
    await expect(composer).toHaveText("Server follow-up draft");
    for (const name of names)
      expect(
        execFileSync("git", ["status", "--porcelain"], {
          cwd: join(fixture.directory, name),
          encoding: "utf8",
        }),
      ).toBe("");
  } finally {
    for (const name of names)
      await writeFile(join(fixture.directory, `${name}.gate`), "continue").catch(() => {});
    await fixture.close();
  }
});

test("browser: chats and workers of different projects open without moving the backend's project", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  const names = ["alpha", "beta"];
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    for (const name of names) {
      const repo = join(fixture.directory, name);
      await mkdir(repo);
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
      await writeFile(join(repo, `${name}-notes.txt`), name);
      execFileSync("git", ["add", "."], { cwd: repo });
      commitFixture(repo);
      await openProject(page, fixture.directory, name);
      await newProjectSession(page, name);
    }
    const beta = join(fixture.directory, "beta");
    const chat = page.locator(".orchestration-chat-page:visible");
    const composer = chat.getByRole("textbox", { name: "Message to orchestrator" });
    const select = async (name: string) => {
      const entry = page
        .locator(
          `cds-aichat-history-panel-menu[data-history-group="${name}"] cds-aichat-history-panel-item`,
        )
        .first();
      await entry.click();
      await expect(entry).toHaveAttribute("selected", "");
      await expect(chat).not.toHaveAttribute("inert", "");
    };
    // The File Explorer lists the shown chat's own project.
    const tree = page.getByRole("region", { name: "File Explorer", exact: true }).getByRole("tree");
    const files = async (shown: string, hidden: string) => {
      const toggle = page.getByRole("button", { name: "Toggle files panel", exact: true });
      const view = page.getByRole("combobox", { name: "Files view", exact: true });
      if (!(await view.isVisible())) await toggle.click();
      await view.click();
      await page.getByRole("option", { name: "File Explorer", exact: true }).click();
      await expect(tree.getByRole("treeitem", { name: `${shown}-notes.txt` })).toBeVisible();
      await expect(tree.getByRole("treeitem", { name: `${hidden}-notes.txt` })).toHaveCount(0);
    };
    await select("alpha");
    await files("alpha", "beta");
    const alpha = join(fixture.directory, "alpha");
    await composer.fill(
      "Relay target: " +
        JSON.stringify({
          label: "Alpha worker",
          prompt: JSON.stringify([{ message: "Alpha worker reporting." }]),
        }),
    );
    await composer.press("Enter");
    await expect(chat.getByText(/^Dispatched /)).toBeVisible();
    await select("beta");
    await files("beta", "alpha");
    // Open alpha's worker while beta's chat is shown: the window shows alpha's chat and worker.
    await page.locator('cds-aichat-history-panel-item[name*="Alpha worker"]').click();
    const worker = page.locator(".worker-chat-page:visible");
    await expect(worker.getByRole("article", { name: "Assistant" }).last()).toContainText(
      "Alpha worker reporting.",
    );
    // The opened worker belongs to alpha's runtime.
    const owners = await page.evaluate(async () =>
      // Loaded projects, as `loadedProjects` derives them, inlined for the page.
      ((await window.code60.snapshot()).knownProjects ?? []).flatMap((entry) =>
        entry.instanceId && entry.loaded
          ? [{ path: entry.path, workers: entry.loaded.workerIds.length }]
          : [],
      ),
    );
    expect(owners).toEqual(
      expect.arrayContaining([
        { path: alpha, workers: 1 },
        { path: beta, workers: 0 },
      ]),
    );
    // Relay shows in this window too.
    await page.getByRole("button", { name: "Relay", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Relay", exact: true })).toBeVisible();
    await select("alpha");
    await files("alpha", "beta");
  } finally {
    await fixture.close();
  }
});

test("browser: pages retained diagnostic records through the gateway", async ({ browser }) => {
  const fixture = await browserApp(browser);
  try {
    const { DesktopLogStore } = await import("../src/application/index.js");
    const store = new DesktopLogStore(join(fixture.directory, "state", "code60", "logs"));
    try {
      for (let n = 0; n < 125; n++)
        store.sink({ event: "app.ready", outcome: "succeeded", operationId: crypto.randomUUID() });
      expect(await store.flush(10000)).toBe(true);
    } finally {
      await store.close();
    }
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    await app(page, "Data Viewer");
    await page.getByRole("button", { name: "Open Logs", exact: true }).click();
    const logs = page.locator("#panel-logs");
    // Logs shows every project's records; with no project known there is nothing to filter on.
    await expect(logs.getByLabel("Project", { exact: true })).toHaveCount(0);
    const search = logs.getByRole("searchbox", { name: "Search retained logs" });
    await search.fill("Desktop startup completed");
    await search.press("Enter");
    const older = logs.getByRole("button", { name: "Older page", exact: true });
    await expect(older).toBeEnabled();
    await older.click();
    await expect(logs).toContainText("Page 2");
    await expect(logs.getByRole("table")).toContainText("Desktop startup completed");
    await logs.getByRole("button", { name: "Newer page", exact: true }).click();
    await expect(logs).toContainText("Page 1");
    await logs.getByRole("table").getByRole("radio").first().press("Space");
    const record = page.getByRole("dialog", { name: "Log record", exact: true });
    await expect(record.getByRole("button", { name: "Copy record", exact: true })).toBeVisible();
    await page.mouse.click(2, 2);
    await expect(record).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});

test("browser: GitHub page offers write-only token entry while not connected", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await onboard(page);
    await openSettingsPage(page, "GitHub");
    const github = page.getByRole("main", { name: "GitHub", exact: true });
    const form = github.getByRole("form", { name: "GitHub token" });
    const token = form.getByLabel("Personal access token", { exact: true });
    await expect(token).toHaveAttribute("type", "password");
    const submit = form.getByRole("button");
    await expect(submit).toHaveText(/^(Connect|Keep until restart)$/);
    await expect(submit).toBeDisabled();
    // Nothing to refresh, replace or remove, and no repository data, before a token is stored.
    await expect(page.getByText("Last checked:")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Actions", exact: true })).toHaveCount(0);
    await expect(github.getByRole("tab")).toHaveCount(0);
    await expect(github.getByRole("table")).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});

test("browser: GitHub page switches between the open projects' repositories", async ({
  browser,
}) => {
  // The token is synthetic and arrives through the backend environment, so nothing reaches a
  // keychain; the GitHub network is the only replaced boundary (TEST-1.1.1).
  const token = syntheticSecret("github", "pat", "browser", "fixture");
  const repository = (name: string, pulls: number[], issues: number[]) => ({
    [`/repos/acme/${name}/pulls`]: () =>
      json(pulls.map((number) => pullFixture(number, { title: `${name} pull ${number}` }))),
    [`/repos/acme/${name}/issues`]: () =>
      json(issues.map((number) => issueFixture(number, { title: `${name} issue ${number}` }))),
    ...Object.fromEntries(
      pulls.map((number) => [
        `/repos/acme/${name}/commits/sha${number}/check-runs`,
        () =>
          json({
            total_count: 2,
            check_runs: [
              { name: "build", status: "completed", conclusion: "success" },
              {
                name: "test",
                status: "completed",
                conclusion: number % 2 ? "failure" : "success",
              },
            ],
          }),
      ]),
    ),
  });
  const github = fakeGithub(token, {
    "/user": () => json({ login: "octo", name: "Octo Cat" }),
    ...repository("alpha", [1, 2], [5]),
    ...repository("beta", [4], [6, 7, 8]),
  });
  const fixture = await browserApp(
    browser,
    undefined,
    undefined,
    undefined,
    undefined,
    { CODE60_GITHUB_TOKEN: token },
    { githubFetch: github.network },
  );
  for (const name of ["alpha", "beta", "gamma"]) {
    const repo = join(fixture.directory, name);
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    await writeFile(join(repo, "README.md"), `${name}\n`);
    execFileSync("git", ["add", "."], { cwd: repo });
    commitFixture(repo);
    // gamma has no remote: it is open but offers no repository.
    if (name !== "gamma")
      execFileSync("git", ["remote", "add", "origin", `git@github.com:acme/${name}.git`], {
        cwd: repo,
      });
  }
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    for (const name of ["alpha", "gamma", "beta"]) await openProject(page, fixture.directory, name);
    await openSettingsPage(page, "GitHub");
    const main = page.getByRole("main", { name: "GitHub", exact: true });

    // The page starts on the first open repository, whatever chat the window shows, and names
    // the account; another repository is one pick away.
    const switcher = main.getByRole("combobox", { name: "Repository", exact: true });
    await expect(switcher).toHaveValue("acme/alpha");
    await expect(switcher.getByRole("option")).toHaveText(["acme/alpha", "acme/beta"]);
    await switcher.selectOption("acme/beta");
    await expect(switcher).toHaveValue("acme/beta");
    await expect(main.getByText("Octo Cat (octo)", { exact: true })).toBeVisible();
    await expect(
      main.getByText("Set in the backend environment (CODE60_GITHUB_TOKEN)", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Last checked:")).toBeVisible();
    // An environment token is read-only: nothing to type, replace or remove.
    await expect(page.getByRole("button", { name: "Actions", exact: true })).toHaveCount(0);
    await expect(main.locator('input[type="password"]')).toHaveCount(0);

    await expect(main.getByRole("tab", { name: "Pull Requests (1)", exact: true })).toBeVisible();
    const pulls = main.getByRole("table", { name: "Open pull requests", exact: true });
    await expect(pulls.locator("thead .cds--table-header-label")).toHaveText([
      "Number",
      "Pull Request",
      "Status",
      "Branch",
      "Author",
      "Checks",
      "Updated",
      // The row menu's column, named for screen readers only.
      "Actions",
    ]);
    // Each row's changes sit in its own menu; a passed pull request has nothing to rerun.
    await pulls.getByRole("button", { name: "Actions for #4", exact: true }).click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem")).toHaveText([
      "Comment",
      "Merge",
      "Rerun Failed Checks",
      "Close",
    ]);
    await expect(menu.getByRole("menuitem", { name: "Rerun Failed Checks" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    // The number is its own column; the title is the link.
    await expect(pulls.getByRole("row").nth(1).getByRole("cell").first()).toHaveText("#4");
    const link = pulls.getByRole("link", { name: "beta pull 4", exact: true });
    await expect(link).toHaveAttribute("href", "https://github.com/acme/beta/pull/4");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await expect(pulls.getByRole("row").nth(1)).toContainText("Passed");
    await expect(pulls.getByRole("row").nth(1)).toContainText("2 of 2");
    // The toolbar sits above the table it filters.
    const search = main.getByRole("searchbox", { name: "Filter pull requests", exact: true });
    const [searchBox, headBox] = await Promise.all([
      search.boundingBox(),
      pulls.locator("thead").boundingBox(),
    ]);
    expect((searchBox?.y ?? 0) + (searchBox?.height ?? 0)).toBeLessThanOrEqual(headBox?.y ?? 0);

    await main.getByRole("tab", { name: "Issues (3)", exact: true }).click();
    const issues = main.getByRole("table", { name: "Open issues", exact: true });
    await expect(issues.getByRole("row")).toHaveCount(4);
    // Every column sorts with Carbon's cycle: ascending, descending, then GitHub's order again.
    const numbers = () => issues.getByRole("row").locator("td:first-child");
    const header = (name: string) =>
      issues.locator("thead th").filter({ has: page.getByText(name, { exact: true }) });
    for (const name of ["Number", "Issue", "Author", "Labels", "Comments", "Updated"])
      await expect(header(name)).toHaveAttribute("aria-sort", "none");
    await expect(numbers()).toHaveText(["#6", "#7", "#8"]);
    await header("Number").getByRole("button").click();
    await expect(header("Number")).toHaveAttribute("aria-sort", "ascending");
    await expect(numbers()).toHaveText(["#6", "#7", "#8"]);
    await header("Number").getByRole("button").click();
    await expect(header("Number")).toHaveAttribute("aria-sort", "descending");
    await expect(numbers()).toHaveText(["#8", "#7", "#6"]);
    // Choosing another column starts it ascending and clears the first.
    await header("Issue").getByRole("button").click();
    await expect(header("Issue")).toHaveAttribute("aria-sort", "ascending");
    await expect(header("Number")).toHaveAttribute("aria-sort", "none");
    await expect(numbers()).toHaveText(["#6", "#7", "#8"]);
    await header("Issue").getByRole("button").click();
    await expect(numbers()).toHaveText(["#8", "#7", "#6"]);
    await header("Issue").getByRole("button").click();
    await expect(header("Issue")).toHaveAttribute("aria-sort", "none");
    await expect(numbers()).toHaveText(["#6", "#7", "#8"]);
    await main.getByRole("searchbox", { name: "Filter issues", exact: true }).fill("issue 7");
    await expect(issues.getByRole("row")).toHaveCount(2);
    await expect(issues.getByRole("link")).toHaveText(["beta issue 7"]);
    await expect(issues.getByRole("row").nth(1).getByRole("cell").first()).toHaveText("#7");
    await main.getByRole("searchbox", { name: "Filter issues", exact: true }).fill("no such issue");
    await expect(issues.getByRole("cell")).toHaveText(["No issues match the filter"]);

    // Switching reads the other project's repository, by opaque identity only.
    const before = github.requests.length;
    await switcher.selectOption("acme/alpha");
    await expect(main.getByRole("tab", { name: "Pull Requests (2)", exact: true })).toBeVisible();
    await expect(main.getByRole("tab", { name: "Issues (1)", exact: true })).toBeVisible();
    const alpha = main.getByRole("table", { name: "Open pull requests", exact: true });
    await expect(alpha.getByRole("link")).toHaveText(["alpha pull 1", "alpha pull 2"]);
    await expect(alpha.getByRole("row").nth(1)).toContainText("Failed");
    await expect(alpha.getByRole("row").nth(1)).toContainText("1 of 2");
    await expect(main.getByRole("link", { name: "Open on GitHub", exact: true })).toHaveAttribute(
      "href",
      "https://github.com/acme/alpha",
    );
    const read = github.requests.slice(before);
    // One GraphQL read covers pull requests, their checks and issues. The page read alpha when it
    // opened, so the backend may answer the switch back from that recent read.
    expect(read.map((request) => request.url.pathname)).toEqual(read.length ? ["/graphql"] : []);
    // SEC-4.5.3 and SEC-4.5.4: read-only requests to api.github.com, and the token only there.
    for (const request of github.requests) {
      expect(readOnlyRequest(request)).toBe(true);
      expect(request.url.origin).toBe("https://api.github.com");
    }
    expect(await page.content()).not.toContain(token);
  } finally {
    await fixture.close();
  }
});

test("browser: manage providers on a single page", async ({ browser }) => {
  const fixture = await browserApp(browser);
  try {
    const configPath = join(fixture.directory, "config/code60/config.json");
    const config = JSON.parse(await readFile(configPath, "utf8"));
    config.agents.droid = config.agents.claude;
    await writeFile(configPath, JSON.stringify(config));
    await fixture.restart();
    const { page } = await fixture.open();
    await onboard(page);
    await openSettings(page);
    const list = page.locator("#panel-settings");
    for (const name of ["GitHub", "MCP Servers", "Providers"])
      await expect(list.getByRole("button", { name: `Open ${name}`, exact: true })).toBeVisible();
    await list.getByRole("button", { name: "Open Providers", exact: true }).click();
    const providers = page.getByRole("main", { name: "Providers", exact: true });
    const names = providers.getByRole("heading", { level: 2 });
    await expect(names).toHaveText(["Claude (Primary)"]);
    await page
      .locator("#panel-providers")
      .getByRole("button", { name: "Add Provider", exact: true })
      .click();
    const wizard = page.locator(".agent-setup-dialog");
    await wizard.getByRole("button", { name: "Droid", exact: true }).click();
    await expect(wizard.getByRole("status")).toHaveText("Droid connected");
    await wizard.getByRole("button", { name: "Close provider setup" }).click();
    await expect(names).toHaveText(["Claude (Primary)", "Droid"]);
    await providers.getByRole("button", { name: "More actions for Droid" }).click();
    await page.getByRole("menuitem", { name: "Set as Primary" }).click();
    await expect(names).toHaveText(["Claude", "Droid (Primary)"]);
    await providers.getByRole("button", { name: "More actions for Claude" }).click();
    await page.getByRole("menuitem", { name: "Disconnect" }).click();
    const disconnectModal = page.getByRole("dialog", { name: "Disconnect Claude?" });
    await expect(disconnectModal).toBeVisible();
    await disconnectModal.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(names).toHaveText(["Droid (Primary)"]);
    const saved = JSON.parse(
      await readFile(join(fixture.directory, "state/code60/desktop.json"), "utf8"),
    );
    expect(saved.agentSetup).toMatchObject({ primary: "droid", enabled: ["droid"] });
  } finally {
    await fixture.close();
  }
});

test("browser: Commands open, forget and forget all projects", async ({ browser }) => {
  const fixture = await browserApp(browser);
  try {
    const name = "sample-project-with-a-long-name-for-the-recent-projects-list";
    const repo = join(fixture.directory, name);
    const second = join(fixture.directory, "second-project");
    for (const path of [repo, second]) {
      await mkdir(path);
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: path });
      commitFixture(path);
    }
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
    const search = async (query: string) => {
      await page.getByRole("button", { name: "Commands", exact: true }).click();
      await palette.getByRole("combobox").fill(query);
    };
    const openPaths = async () =>
      loadedProjects(await page.evaluate(() => window.code60.snapshot())).map(
        (project) => project.path,
      );
    const recentCount = async () =>
      recentProjects(await page.evaluate(() => window.code60.snapshot())).length;

    // Open project goes straight to the folder tree.
    await search("Open project");
    await palette.getByRole("option", { name: /^Open project/ }).click();
    const chooser = page.getByRole("dialog", { name: "Choose folder", exact: true });
    await expect(chooser.getByRole("tree")).toBeVisible();
    await pickerLabel(chooser, name).click();
    await chooser.getByRole("button", { name: "Choose folder", exact: true }).click();
    await expect.poll(openPaths).toContain(repo);
    await openProject(page, fixture.directory, "second-project");

    // Stored projects are commands, with the full path beside each name.
    await search("Open project:");
    const openRepo = palette.getByRole("option", { name: new RegExp(`^Open project: ${name}`) });
    await expect(openRepo).toContainText(repo);
    await expect(
      palette.getByRole("option", { name: /^Open project: second-project/ }),
    ).toBeVisible();
    await page.setViewportSize({ width: 375, height: 667 });
    expect(await palette.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await palette.screenshot({ path: test.info().outputPath("recent-375.png") });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openRepo.click();
    await expect.poll(openPaths).toContain(repo);

    // Remove one project from the list without touching its folder.
    await search("Forget project");
    await palette.getByRole("option", { name: /^Forget project: second-project/ }).click();
    await expect(page.getByText("Forgot second-project.", { exact: true })).toBeVisible();
    await expect.poll(recentCount).toBe(1);

    // Clearing asks first, and Cancel keeps the list.
    await search("Forget all");
    await palette.getByRole("option", { name: /^Forget all projects/ }).click();
    const confirm = page.getByRole("dialog", { name: "Forget all projects?", exact: true });
    await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    expect(await recentCount()).toBe(1);
    await search("Forget all");
    await palette.getByRole("option", { name: /^Forget all projects/ }).click();
    await confirm.getByRole("button", { name: "Forget all projects", exact: true }).click();
    await expect.poll(recentCount).toBe(0);
    await search("recent");
    await expect(palette.getByRole("option", { name: /^Open project: / })).toHaveCount(0);
    await page.keyboard.press("Escape");
    for (const path of [repo, second])
      expect(execFileSync("git", ["status", "--porcelain"], { cwd: path, encoding: "utf8" })).toBe(
        "",
      );
  } finally {
    await fixture.close();
  }
});

test("browser: Carbon project commands retain arguments after a rejected send and render once", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    const external = new Set<string>();
    const violations: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).origin !== fixture.gateway.origin) external.add(request.url());
    });
    await page.exposeFunction("recordChatPolicyViolation", (directive: string) =>
      violations.push(directive),
    );
    await page.evaluate(() =>
      document.addEventListener("securitypolicyviolation", (event) => {
        (
          window as unknown as { recordChatPolicyViolation(directive: string): void }
        ).recordChatPolicyViolation(event.effectiveDirective);
      }),
    );
    await start(page, fixture.directory);
    await openSettingsPage(page, "Commands");
    const commands = page.locator(".commands-page");
    await commands.getByRole("button", { name: "New command", exact: true }).click();
    await commands.getByLabel("Title", { exact: true }).fill("Review fixture");
    await commands.getByLabel("Name", { exact: true }).fill("review-fixture");
    await commands.getByLabel("Prompt", { exact: true }).fill("Review the requested fixture.");
    await page
      .locator("#panel-commands")
      .getByRole("button", { name: "Save", exact: true })
      .click();
    await expect(
      commands.getByRole("button", { name: /review-fixture.*Review fixture/ }),
    ).toBeVisible();
    const repo = join(fixture.directory, "command-project");
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    await writeFile(join(repo, "README.md"), "command test");
    execFileSync("git", ["add", "README.md"], { cwd: repo });
    commitFixture(repo);
    await openProject(page, fixture.directory, "command-project");
    const chat = page.locator(".orchestration-chat-page:visible");
    await expect(page.getByRole("main", { name: "Chat 1", exact: true })).toBeVisible();
    const input = chat.getByRole("textbox", { name: "Message to orchestrator" });
    await expect(input).toBeEditable();
    const session = chat.getByRole("region", { name: "Session information" });
    const model = session.getByRole("button", { name: "Model", exact: true });
    const mode = session.getByRole("button", { name: "Harness mode", exact: true });
    const usage = session.getByRole("img", { name: /Context:/ });
    for (const [trigger, label] of [
      [model, "Model settings"],
      [mode, "Harness modes"],
    ] as const) {
      // Session controls stay unavailable until the provider has connected.
      await expect(trigger).toHaveAttribute("aria-disabled", "false");
      await trigger.press("ArrowDown");
      const menu = page.getByRole("menu", { name: label, exact: true });
      await expect(menu).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(trigger).toBeFocused();
    }
    await input.click();
    const promptFrame = chat.getByRole("region", { name: "Chat composer" });
    await expect(promptFrame).toHaveCSS("outline-style", "none");
    await expect(promptFrame).toHaveCSS("box-shadow", "none");
    await input.click();
    await input.pressSequentially("/review-fix");
    const option = chat.getByRole("option").filter({ hasText: "review-fixture" });
    await expect(option).toBeVisible();
    await option.click();
    await page.keyboard.type(" project arguments");
    const attempts: { text: string; command?: string }[] = [];
    await page.route("**/api/operation", async (route) => {
      const body = route.request().postDataJSON();
      if (body.operation === "orchestration-chat" && body.value.type === "send") {
        attempts.push(body.value);
        if (attempts.length === 1) {
          await route.fulfill({ status: 503, json: { error: "Fixture send unavailable" } });
          return;
        }
      }
      await route.continue();
    });
    await input.press("Enter");
    await expect(chat.getByRole("alert")).toContainText("Fixture send unavailable");
    await expect(input).toHaveValue(/project arguments$/);
    await expect(chat.locator("article.event.prompt")).toHaveCount(0);
    await chat.getByRole("button", { name: "Send", exact: true }).click();
    await expect(chat.locator("article.event.prompt")).toHaveCount(1);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]?.command).toBe("review-fixture");
    expect(attempts[0]?.text).toMatch(/^\$review-fixture\s+project arguments$/);
    expect(attempts[1]).toEqual(attempts[0]);
    await page.reload();
    await expect(chat.locator("article.event.prompt")).toHaveCount(1);
    await expect(chat.getByRole("button", { name: /open chat history/i })).toHaveCount(0);
    for (const [name, width, height, colorScheme, forcedColors] of [
      ["light", 1440, 900, "light", "none"],
      ["tablet", 900, 700, "light", "none"],
      ["dark", 375, 667, "dark", "none"],
      ["short", 375, 300, "light", "none"],
      ["forced", 375, 667, "dark", "active"],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme, forcedColors });
      await expect(chat.locator('.transcript-content[data-variant="agent"]').first()).toHaveCSS(
        "background-color",
        "rgba(0, 0, 0, 0)",
      );
      const closeNavigation = page.getByRole("button", { name: "Close product navigation" });
      if (await closeNavigation.isVisible()) await closeNavigation.click();
      await expect(input).toBeInViewport();
      await input.click({ trial: true });
      const frame = (await promptFrame.boundingBox())!;
      const editor = (await input.boundingBox())!;
      expect(frame.height).toBeGreaterThanOrEqual(96);
      for (const control of [model, usage, mode]) {
        const box = (await control.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(frame.x);
        expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);
        expect(box.y).toBeGreaterThanOrEqual(editor.y + editor.height - 1);
        expect(frame.y + frame.height - box.y - box.height).toBeLessThanOrEqual(24);
        expect(box.y + box.height).toBeLessThanOrEqual(frame.y + frame.height);
      }
      const lastControl = (await mode.boundingBox())!;
      expect(frame.x + frame.width - lastControl.x - lastControl.width).toBeLessThan(72);
      const surface = chat.locator(".chat-surface");
      const panelToggle = page.locator("#workspace-panel-actions").getByRole("button");
      const assertChatEdges = () =>
        expect
          .poll(() =>
            surface.evaluate((element) => {
              const box = element.getBoundingClientRect();
              const column = document.querySelector(".app-workspace")!.getBoundingClientRect();
              const header = document.querySelector(".product-header")!.getBoundingClientRect();
              const historyRail = document
                .querySelector(".chat-history-rail")
                ?.getBoundingClientRect();
              const inspector = document.querySelector(
                '.file-panel[data-minimized="false"]:not([inert])',
              );
              const left =
                historyRail && historyRail.width > 0 && historyRail.width < column.width - 2
                  ? historyRail.right
                  : column.left;
              const top =
                historyRail && historyRail.width >= column.width - 2
                  ? historyRail.bottom
                  : header.bottom;
              const right = inspector?.getBoundingClientRect().left ?? window.innerWidth;
              return [
                box.left - left,
                box.top - top,
                box.right - right,
                box.bottom - window.innerHeight,
              ].map((difference) => Math.round(difference) || 0);
            }),
          )
          .toEqual([0, 0, 0, 0]);
      await assertChatEdges();
      if (name === "light" || name === "tablet" || name === "dark") {
        await panelToggle.click();
        await expect(panelToggle).toHaveAttribute("aria-expanded", "true");
        await expect(page.locator('.file-panel[data-minimized="false"]:visible')).toBeInViewport();
        if (width > 672) {
          await assertChatEdges();
          await page.screenshot({
            animations: "disabled",
            path: test.info().outputPath(`carbon-chat-${name}-inspector.png`),
          });
        } else {
          await expect(input).toBeHidden();
        }
        await panelToggle.click();
        await expect(panelToggle).toHaveAttribute("aria-expanded", "false");
      }
      await page.screenshot({
        animations: "disabled",
        path: test.info().outputPath(`carbon-chat-${name}.png`),
      });
    }
    expect([...external]).toEqual([]);
    expect(violations).toEqual([]);
  } finally {
    await fixture.close();
  }
});

test("browser: picking a command with Enter, Tab or hover completes it instead of sending (#359)", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    await openSettingsPage(page, "Commands");
    const commands = page.locator(".commands-page");
    await commands.getByRole("button", { name: "New command", exact: true }).click();
    await commands.getByLabel("Title", { exact: true }).fill("Review fixture");
    await commands.getByLabel("Name", { exact: true }).fill("review-fixture");
    await commands.getByLabel("Prompt", { exact: true }).fill("Review the requested fixture.");
    await page
      .locator("#panel-commands")
      .getByRole("button", { name: "Save", exact: true })
      .click();
    await expect(
      commands.getByRole("button", { name: /review-fixture.*Review fixture/ }),
    ).toBeVisible();
    const repo = join(fixture.directory, "picker-project");
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    await writeFile(join(repo, "README.md"), "picker test");
    execFileSync("git", ["add", "README.md"], { cwd: repo });
    commitFixture(repo);
    await openProject(page, fixture.directory, "picker-project");
    const chat = page.locator(".orchestration-chat-page:visible");
    const input = chat.getByRole("textbox", { name: "Message to orchestrator" });
    await expect(input).toBeEditable();
    const sends: { text: string; command?: string }[] = [];
    await page.route("**/api/operation", async (route) => {
      const body = route.request().postDataJSON();
      if (body.operation === "orchestration-chat" && body.value.type === "send") {
        sends.push(body.value);
        await route.fulfill({ status: 503, json: { error: "Fixture send recorded" } });
        return;
      }
      await route.continue();
    });
    for (const [trigger, pick] of [
      ["/", "Enter"],
      ["/", "Tab"],
      ["/", "hover"],
      ["$", "Enter"],
    ] as const) {
      await input.click();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
      await input.pressSequentially(`${trigger}review-fix`);
      const option = chat.getByRole("option").filter({ hasText: "review-fixture" });
      await expect(option).toBeVisible();
      if (pick === "hover") {
        await option.hover();
        await input.press("Enter");
      } else await input.press(pick);
      await expect(option).toBeHidden();
      // The command was completed in place: nothing was sent and the composer keeps focus.
      expect(sends).toHaveLength(0);
      await expect(input).toBeFocused();
      await expect(input).toHaveValue(/^\$review-fixture\s*$/);
      await page.keyboard.type(" with arguments");
      await expect(input).toHaveValue(/with arguments$/);
      await input.press("Enter");
      await expect.poll(() => sends.length).toBe(1);
      expect(sends[0]?.command).toBe("review-fixture");
      expect(sends[0]?.text).toMatch(/^\$review-fixture\s+with arguments$/);
      sends.length = 0;
      await expect(chat.getByRole("alert")).toContainText("Fixture send recorded");
    }
  } finally {
    await fixture.close();
  }
});

test("browser: the worker prompt line owns its permission decision and follow-up", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    await turnOffAutoApprove(page);
    await page.getByRole("button", { name: "Relay", exact: true }).click();
    const relay = page.locator(".orchestration-chat-page:visible");
    const target = join(fixture.directory, "worker-target");
    await mkdir(target);
    const request =
      "Relay target: " +
      JSON.stringify({
        cwd: target,
        workspaceMode: "direct",
        label: "Permission worker",
        prompt: JSON.stringify([
          { permission: { id: "worker-approval", title: "Write worker evidence", kind: "edit" } },
          { write: { path: "approved.txt", content: "worker approved" } },
        ]),
      });
    const parentInput = relay.getByRole("textbox", { name: "Message to orchestrator" });
    await parentInput.fill(request);
    await parentInput.press("Enter");
    await page.locator('cds-aichat-history-panel-item[name*="Permission worker"]').click();
    const worker = page.locator(".worker-chat-page:visible");
    const allow = worker.getByRole("button", { name: "Allow once", exact: true });
    await expect(allow).toBeVisible();
    const waiting = worker.locator('.worker-chat-subtitle[data-status="waiting"]');
    await expect(waiting).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    // The worker shows the same single live status as every chat: last row, after approvals.
    const workerStatus = worker.locator(".chat-status");
    await expect(workerStatus).toHaveCount(1);
    await expect(workerStatus.locator(".cds--loading--small")).toBeVisible();
    await expect(workerStatus).toContainText("Waiting for approval");
    await expect(worker.locator(".chat-row").last()).toHaveAttribute("data-kind", "status");
    await expect(
      worker.locator(".chat-row[data-kind='approvals'] ~ .chat-row[data-kind='prompt']"),
    ).toHaveCount(0);
    await expect(readFile(join(target, "approved.txt"))).rejects.toMatchObject({ code: "ENOENT" });
    await allow.click();
    await expect
      .poll(() => readFile(join(target, "approved.txt"), "utf8").catch(() => ""))
      .toBe("worker approved");
    const input = worker.getByRole("textbox", { name: "Message", exact: true });
    await expect(input).toBeEditable();
    await input.fill(JSON.stringify([{ message: "Only this worker received the follow-up." }]));
    await input.press("Enter");
    await expect(worker.getByRole("article", { name: "Assistant" }).last()).toContainText(
      "Only this worker received the follow-up.",
    );
  } finally {
    await fixture.close();
  }
});

test("browser: removes focus highlight borders across Carbon controls, shadow chat, and settings", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    await page.evaluate(() => localStorage.setItem("code60.focusHighlight", "on"));
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Relay", exact: true })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.dataset.focusHighlight),
    ).toBeUndefined();

    const expectNoFocusBorder = async (label: string) => {
      const samples = await page.evaluate(
        () =>
          new Promise<
            {
              frame: number;
              tag: string;
              className: string;
              outlineStyle: string;
              outlineWidth: string;
              outlineColor: string;
              boxShadow: string;
            }[]
          >((resolve) => {
            const results: {
              frame: number;
              tag: string;
              className: string;
              outlineStyle: string;
              outlineWidth: string;
              outlineColor: string;
              boxShadow: string;
            }[] = [];
            let frame = 0;
            const capture = () => {
              let active: Element | null = document.activeElement;
              while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
              if (active) {
                const style = getComputedStyle(active);
                results.push({
                  frame,
                  tag: active.tagName.toLowerCase(),
                  className: typeof active.className === "string" ? active.className : "",
                  outlineStyle: style.outlineStyle,
                  outlineWidth: style.outlineWidth,
                  outlineColor: style.outlineColor,
                  boxShadow: style.boxShadow,
                });
              }
              frame += 1;
              if (frame < 8) requestAnimationFrame(capture);
              else resolve(results);
            };
            capture();
          }),
      );
      expect(samples.length, `${label}: expected an active element`).toBeGreaterThan(0);
      for (const state of samples) {
        const outlineInvisible =
          state.outlineStyle === "none" ||
          state.outlineWidth === "0px" ||
          state.outlineColor === "rgba(0, 0, 0, 0)";
        expect(
          outlineInvisible,
          `${label} frame ${state.frame} outline: ${JSON.stringify(state)}`,
        ).toBe(true);
        expect(state.boxShadow, `${label} frame ${state.frame} box-shadow`).not.toMatch(
          /inset 0px 0px 0px [12]px/,
        );
      }
    };

    const verifySurface = async (scheme: "light" | "dark") => {
      const settingsRow = (await openNavigation(page)).getByRole("tab", {
        name: "Settings",
        exact: true,
      });
      await settingsRow.click();
      await expectNoFocusBorder(`${scheme} sidebar Settings row (click)`);
      await openNavigation(page);
      await settingsRow.focus();
      await expectNoFocusBorder(`${scheme} sidebar Settings row (focus)`);
      await openSettingsPage(page, "Appearance");

      const appearancePanel = page.locator("#panel-settings-appearance");
      await expect(appearancePanel).toBeVisible();
      await expect(
        appearancePanel.getByRole("switch", { name: "Focus highlight border" }),
      ).toHaveCount(0);

      const themeSelect = appearancePanel.getByLabel("Theme", { exact: true });
      await themeSelect.selectOption(scheme);
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", scheme);
      await themeSelect.focus();
      await expectNoFocusBorder(`${scheme} Theme select`);

      const signalsSwitch = appearancePanel.getByRole("switch", { name: "Signal colors" });
      await signalsSwitch.focus();
      await signalsSwitch.press("Space");
      await expectNoFocusBorder(`${scheme} Signal colors switch`);
      const switchAfterOutline = await appearancePanel
        .locator(".cds--toggle__switch")
        .first()
        .evaluate((el) => {
          const after = getComputedStyle(el, "::after");
          return {
            style: after.outlineStyle,
            width: after.outlineWidth,
            color: after.outlineColor,
          };
        });
      expect(
        switchAfterOutline.style === "none" ||
          switchAfterOutline.width === "0px" ||
          switchAfterOutline.color === "rgba(0, 0, 0, 0)",
        `${scheme} Carbon switch ::after outline: ${JSON.stringify(switchAfterOutline)}`,
      ).toBe(true);
      await signalsSwitch.press("Space");

      const headerBrand = page.getByRole("link", { name: "Code60", exact: true });
      await headerBrand.focus();
      await expectNoFocusBorder(`${scheme} header brand link`);

      const commandsButton = page.getByRole("button", { name: "Commands", exact: true });
      await commandsButton.click();
      const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
      await expect(palette).toBeVisible();
      const paletteInput = palette.getByRole("combobox");
      await paletteInput.fill("Focus highlight");
      await expect(palette.getByRole("option", { name: /Focus highlight/i })).toHaveCount(0);
      await expectNoFocusBorder(`${scheme} command palette input`);
      await page.keyboard.press("Escape");
      await expect(palette).toBeHidden();

      const workspaceButton = page.getByRole("button", { name: "Workspace", exact: true });
      await workspaceButton.click();
      const workspaceDialog = page.getByRole("dialog", { name: "Workspace", exact: true });
      await expect(workspaceDialog).toBeVisible();
      const closeModal = workspaceDialog.locator(".cds--modal-close");
      await closeModal.focus();
      await expectNoFocusBorder(`${scheme} modal close button`);
      await page.keyboard.press("Escape");
      await expect(workspaceDialog).toBeHidden();

      await openChat(page);
      const chat = page.locator(".orchestration-chat-page:visible");
      const input = chat.getByRole("textbox", { name: "Message to orchestrator", exact: true });
      await input.click();
      await expectNoFocusBorder(`${scheme} AI Chat composer input`);
      await input.fill("Focus check");
      const sendButton = chat.getByRole("button", { name: "Send", exact: true });
      await sendButton.focus();
      await expectNoFocusBorder(`${scheme} AI Chat shadow Send button`);
      const modelButton = chat.getByRole("button", { name: "Model", exact: true });
      await modelButton.focus();
      await expectNoFocusBorder(`${scheme} chat Model button`);
      const filesToggle = page.getByRole("button", { name: "Toggle files panel", exact: true });
      await filesToggle.focus();
      await expectNoFocusBorder(`${scheme} Toggle files panel button`);
      await input.fill("");

      await page.keyboard.press("Tab");
      await expectNoFocusBorder(`${scheme} keyboard Tab focus`);
    };

    await verifySurface("light");
    await verifySurface("dark");
  } finally {
    await fixture.close();
  }
});

test("browser: scheduled workflow branches from baseBranch, runs with autoApprove, and opens interactively in Workflows", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const fixture = await browserApp(browser);
  const repo = join(fixture.directory, "scheduled-workflow-repo");
  await mkdir(repo);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8", timeout: 10_000 });
  git("init", "-q", "-b", "main");
  await writeFile(join(repo, "README.md"), "# Committed base\n");
  git("add", ".");
  commitFixture(repo);
  // Leave an uncommitted dirty file; scheduled workflows must branch from refs/heads/main.
  await writeFile(join(repo, "UNCOMMITTED.txt"), "local-only\n");
  const head = git("rev-parse", "HEAD");
  const jobName = "Nightly workflow check";
  try {
    const view = await fixture.open();
    view.page.setDefaultTimeout(15_000);
    await start(view.page, fixture.directory);
    await app(view.page, "Scheduled Jobs");
    const content = view.page.locator(".carbon-scheduled-jobs:not(.carbon-job-modal-host)");
    await view.page
      .locator("#panel-factory")
      .getByRole("button", { name: "New scheduled job", exact: true })
      .click();
    const form = view.page.getByRole("region", { name: "New scheduled job", exact: true });
    await form.getByLabel("Name", { exact: true }).fill(jobName);
    await form.getByLabel("Job type", { exact: true }).selectOption("workflow");
    await form.getByRole("button", { name: "Choose repository", exact: true }).click();
    const chooser = view.page.getByRole("dialog", { name: "Choose repository", exact: true });
    await expect(chooser).toBeVisible();
    await pickerLabel(chooser, "scheduled-workflow-repo").click();
    await chooser.getByRole("button", { name: "Choose repository", exact: true }).click();
    await expect(chooser).toHaveCount(0);
    await expect(form.getByLabel("Automatically approve harness permissions")).toBeChecked();
    for (const [action, title, text] of [
      ["name", "Name", "Build check"],
      ["instructions", "Implementation instructions", "Update README with verification note"],
      ["verification criteria", "Verification criteria", "README exists and looks valid"],
    ] as const) {
      await form.getByRole("button", { name: `Edit task 1 ${action}`, exact: true }).click();
      const dialog = view.page.getByRole("dialog", { name: `Task 1: ${title}`, exact: true });
      await dialog.getByRole("textbox").fill(text);
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await expect(dialog).toHaveCount(0);
    }
    await form.getByRole("button", { name: "Create job", exact: true }).click();
    await expect(form).toHaveCount(0);

    // Verify Workflow badge on row and expanded workflow facts.
    const row = content.locator("tr", { hasText: jobName }).first();
    await expect(row).toContainText("Workflow");
    await content.getByRole("button", { name: `Expand ${jobName}` }).click();
    await expect(content).toContainText("Workflow tasks (1)");
    await expect(content).toContainText("Auto-approve");

    // Run immediately and verify completion in Execution history.
    await content.getByRole("button", { name: `Run ${jobName}`, exact: true }).click();
    await content.getByRole("button", { name: `Actions for ${jobName}`, exact: true }).click();
    await view.page.getByRole("menuitem", { name: "View history", exact: true }).click();
    const table = content.getByRole("table", { name: "Execution history", exact: true });
    await expect(table).toContainText("Workflow (1/1)", { timeout: 30_000 });
    await expect(table).toContainText("finished", { timeout: 30_000 });

    // Select execution and jump directly into Apps -> Workflows via "Open in Workflows".
    await table.getByRole("radio").first().focus();
    await view.page.keyboard.press("Space");
    await expect(table.getByRole("radio").first()).toBeChecked();
    await content.getByRole("button", { name: "Open in Workflows", exact: true }).click();

    const workflowsPage = view.page.locator(".workflows-page");
    await expect(workflowsPage).toBeVisible();
    await expect(workflowsPage.locator(".workflow-scheduled-origin")).toContainText("Scheduled");
    await expect(workflowsPage.locator(".workflow-scheduled-origin")).toContainText(jobName);
    await expect(workflowsPage.locator(".workflow-scheduled-origin")).toContainText("main");
    await expect(workflowsPage).toContainText("Completed");

    // Source checkout remains untouched and worktree does not include uncommitted dirty files.
    expect(git("rev-parse", "HEAD")).toBe(head);
    const worktrees = git("worktree", "list", "--porcelain")
      .split("\n")
      .filter((line) => line.startsWith("worktree "))
      .map((line) => line.slice(9));
    expect(worktrees.length).toBe(2);
    await expect(readFile(join(worktrees[1] ?? "", "UNCOMMITTED.txt"), "utf8")).rejects.toThrow();
  } finally {
    await fixture.close();
  }
});

test("browser: redesigned Carbon Commands menu supports search, recovery, keyboard navigation, and Carbon layout", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const fixture = await browserApp(browser);
  try {
    const view = await fixture.open();
    const { page } = view;
    page.setDefaultTimeout(15_000);
    await start(page, fixture.directory);

    const commandsButton = page.getByRole("button", { name: "Commands", exact: true });
    await expect(commandsButton).toHaveAttribute("aria-haspopup", "dialog");
    await commandsButton.click();

    const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
    await expect(palette).toBeVisible();

    const search = palette.getByRole("combobox", { name: "Search commands", exact: true });
    await expect(search).toBeFocused();

    // Verify Carbon layout: pinned body (no double scroll), full-width borderless options, no solid-red danger button.
    const layout = await palette.evaluate((el) => {
      const content = el.querySelector<HTMLElement>(".cds--modal-content");
      const list = el.querySelector<HTMLElement>(".command-palette-list");
      const firstOption = el.querySelector<HTMLElement>(".command-palette-option");
      const dangerOption = el.querySelector<HTMLElement>(
        '.command-palette-option[data-danger="true"]',
      );
      return {
        contentOverflow: content ? getComputedStyle(content).overflowY : null,
        listOverflow: list ? getComputedStyle(list).overflowY : null,
        listWidth: list?.clientWidth ?? 0,
        optionWidth: firstOption?.getBoundingClientRect().width ?? 0,
        optionBorderTop: firstOption ? getComputedStyle(firstOption).borderTopWidth : null,
        optionRadius: firstOption ? getComputedStyle(firstOption).borderRadius : null,
        dangerBg: dangerOption ? getComputedStyle(dangerOption).backgroundColor : null,
      };
    });
    expect(layout.contentOverflow).toBe("hidden");
    expect(layout.listOverflow).toBe("auto");
    expect(layout.optionWidth).toBeGreaterThanOrEqual(layout.listWidth - 2);
    expect(layout.optionBorderTop).toBe("0px");
    expect(layout.optionRadius).toBe("0px");
    expect(layout.dangerBg).toBe("rgba(0, 0, 0, 0)");

    // Disabled commands explain why they are unavailable.
    const stopAll = palette.getByRole("option", { name: /Stop all runs/ });
    await expect(stopAll).toBeDisabled();
    await expect(stopAll).toContainText("No active runs");

    // Resting state keeps the result count visually quiet; filtering shows match highlight and count.
    const count = palette.locator(".command-palette-count");
    await expect(count).toHaveText("");
    await search.fill("Dark");
    await expect(count).toHaveText("1 result");
    const darkOption = palette.getByRole("option", { name: /Theme: Dark/ });
    await expect(darkOption).toHaveAttribute("aria-selected", "true");
    await expect(darkOption.locator("mark")).toHaveText("Dark");

    // Pressing Enter runs the active command and closes the palette.
    await page.keyboard.press("Enter");
    await expect(palette).toBeHidden();
    await expect(page.locator(":root")).toHaveAttribute("data-color-scheme", "dark");

    // Reopen via keyboard shortcut (Mod+Shift+P; Mod+K belongs to Ask).
    await page.keyboard.press("ControlOrMeta+Shift+KeyP");
    await expect(palette).toBeVisible();
    await expect(search).toBeFocused();

    // Empty state offers Clear search recovery returning focus to the combobox.
    await search.fill("zzznomatch");
    await expect(count).toHaveText("0 results");
    await expect(palette.getByText("No matching commands.")).toBeVisible();
    await palette
      .locator(".command-palette-empty")
      .getByRole("button", { name: "Clear search" })
      .click();
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();
    await expect(count).toHaveText("");

    // Escape closes immediately even when search text is present.
    await search.fill("Light");
    await expect(palette.getByRole("option", { name: /Theme: Light/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();

    // Mod+K opens Ask: Relay in a side sheet beside the page, which keeps its own scroll. Escape
    // closes it and returns focus. Opening it sends nothing to Relay.
    const chatActions: string[] = [];
    const recordChatAction = (request: import("@playwright/test").Request) => {
      const body = request.postData() ?? "";
      if (request.url().includes("/api/operation") && body.includes("orchestration-chat"))
        chatActions.push(body);
    };
    page.on("request", recordChatAction);
    const askButton = page.getByRole("button", { name: "Ask", exact: true });
    await expect(askButton).toHaveAttribute("aria-expanded", "false");
    await commandsButton.focus();
    await page.keyboard.press("ControlOrMeta+KeyK");
    const ask = page.getByRole("complementary", { name: "Ask", exact: true });
    await expect(ask).toBeVisible();
    await expect(askButton).toHaveAttribute("aria-expanded", "true");
    await expect(ask.locator(".ask-drawer-heading")).toHaveText("Relay");
    await expect(ask.getByRole("heading", { name: "Relay", exact: true })).toHaveCount(1);
    await expect
      .poll(() =>
        page.evaluate(() =>
          document.getElementById("ask-drawer")?.contains(document.activeElement),
        ),
      )
      .toBe(true);
    const sheet = await page.evaluate(() => {
      const drawer = document.getElementById("ask-drawer");
      const grid = document.querySelector<HTMLElement>(".product-page-grid");
      const transcript = drawer?.querySelector<HTMLElement>(".chat-transcript");
      return {
        drawerOverflow: drawer ? getComputedStyle(drawer).overflowY : null,
        transcriptOverflow: transcript ? getComputedStyle(transcript).overflowY : null,
        drawerLeft: drawer?.getBoundingClientRect().left ?? 0,
        drawerRight: drawer?.getBoundingClientRect().right ?? 0,
        gridRight: grid?.getBoundingClientRect().right ?? Number.POSITIVE_INFINITY,
      };
    });
    expect(sheet.drawerOverflow).toBe("hidden");
    expect(sheet.transcriptOverflow).toBe("auto");
    expect(sheet.gridRight).toBeLessThanOrEqual(sheet.drawerLeft + 1);
    expect(sheet.drawerRight).toBeGreaterThanOrEqual((page.viewportSize()?.width ?? 0) - 1);
    await page.keyboard.press("Escape");
    await expect(ask).toBeHidden();
    await expect(askButton).toHaveAttribute("aria-expanded", "false");
    await expect(commandsButton).toBeFocused();
    page.off("request", recordChatAction);
    expect(chatActions).toEqual([]);

    // Restore Light theme via arrow navigation + Enter.
    await commandsButton.click();
    await expect(palette).toBeVisible();
    await search.fill("Theme:");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    await expect(palette.getByRole("option", { name: /Theme: Light/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.keyboard.press("Enter");
    await expect(palette).toBeHidden();
    await expect(page.locator(":root")).toHaveAttribute("data-color-scheme", "light");
  } finally {
    await fixture.close();
  }
});

test("browser: top-level Chats button opens Relay with Carbon Chat History at the page's left edge, Workflows as a Factory tab, and Custom Assistants in Chat History", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const fixture = await browserApp(browser);
  const projectName = "demo";
  const projectDir = join(fixture.directory, projectName);
  try {
    await mkdir(projectDir);
    const { page } = await fixture.open();
    page.setDefaultTimeout(15_000);
    await start(page, fixture.directory);

    const sidebar = page.locator("#navigation-sidebar");
    await openNavigation(page);
    // Left nav has top-level Inbox, Factory, Projects (the task page), Chats, Search, System and
    // Settings rows, no groups, and no projects tree node.
    await expect(sidebar.locator(".product-nav-primary [role=tab]")).toHaveText([
      "Inbox",
      "Factory",
      "Projects",
      "Chats",
      "Search",
      "System",
      "Settings",
    ]);
    await expect(sidebar.locator("[id^=nav-group-]")).toHaveCount(0);
    await expect(sidebar.locator("#tab-chat")).toBeVisible();
    await expect(sidebar.locator("#tab-chat")).toHaveText("Chats");
    const pkg = JSON.parse(await readFile(resolve("package.json"), "utf8")) as { version: string };
    const navVersion = sidebar.locator(".product-navigation-version");
    await expect(navVersion).toBeVisible();
    await expect(navVersion).toHaveText(`v${pkg.version}`);
    const versionPlacement = await page.evaluate(() => {
      const nav = document.getElementById("navigation-sidebar")?.getBoundingClientRect();
      const ver = document
        .querySelector("#navigation-sidebar .product-navigation-version")
        ?.getBoundingClientRect();
      return nav && ver
        ? {
            centered: Math.abs(ver.left + ver.width / 2 - (nav.left + nav.width / 2)) <= 2,
            atBottom: nav.bottom - ver.bottom <= 4,
          }
        : null;
    });
    expect(versionPlacement).toEqual({ centered: true, atBottom: true });
    await expect(sidebar.locator("#nav-group-Develop")).toHaveCount(0);
    await expect(sidebar.locator("#nav-group-Chat")).toHaveCount(0);
    // The only projects row is the top-level Projects task page.
    await expect(sidebar.locator('[data-sidebar-item="projects"]')).toHaveCount(1);
    await expect(
      sidebar.locator('.product-nav-primary [data-sidebar-item="projects"]'),
    ).toHaveCount(1);

    // Workflows is the Factory's Templates tab, with no row of its own.
    await expect(sidebar.locator("#tab-workflows")).toHaveCount(0);
    await expect(sidebar.locator(".product-nav-primary #tab-factory")).toBeVisible();

    // The chat history footer offers only Add Project, with no "Projects" word beside it.
    const projectsBar = page.getByRole("region", { name: "Projects", exact: true });
    await expect(
      projectsBar.getByRole("button", { name: "Add Project", exact: true }),
    ).toBeVisible();
    await expect(projectsBar.getByText("Projects", { exact: true })).toHaveCount(0);
    // Custom Assistants has no row; its page id opens Chats at New Assistant in Chat History.
    await expect(sidebar.locator("#nav-group-Customize")).toHaveCount(0);
    await expect(sidebar.locator("#tab-custom-agents")).toHaveCount(0);
    await expect(sidebar.locator("#custom-agent-pages")).toHaveCount(0);
    await page.locator("#navigation-menu-button").click();
    await expect(sidebar).toBeHidden();
    const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
    await page.keyboard.press("ControlOrMeta+Shift+KeyP");
    await palette.getByRole("combobox").fill("Custom Assistants");
    await palette.getByRole("option", { name: /^Custom Assistants/ }).click();
    await expect(page.locator("#panel-chat")).toBeVisible();
    const newAssistant = page.getByRole("button", { name: "New Assistant", exact: true });
    await expect(newAssistant).toBeFocused();

    // Create two Custom Assistants out of alphabetical order to verify the alpha-sorted listing.
    for (const assistantName of ["Zebra Helper", "Alpha Helper"]) {
      await newAssistant.click();
      const editor = page.getByRole("dialog", { name: "New Assistant", exact: true });
      await editor.getByLabel("Name", { exact: true }).fill(assistantName);
      await editor
        .getByLabel("Special instructions", { exact: true })
        .fill(`Help with ${assistantName}.`);
      await editor.getByRole("button", { name: "Save", exact: true }).click();
      await expect(editor).toBeHidden();
      await expect(
        page.locator(`cds-aichat-history-panel-item[name="${assistantName}"]`),
      ).toBeVisible();
    }

    // Navigate away to the Factory, then click Chats to open Relay + Carbon Chat History.
    await openNavigation(page);
    await sidebar.locator("#tab-factory").click();
    await expect(page.locator("#panel-factory")).toBeVisible();

    await openChat(page);
    await expect(page.locator("#panel-chat")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Relay", exact: true })).toBeVisible();

    // The header centers the backend status glyph (auto-approve lives in Settings now), and the
    // provider logo sits to the left of Model inside the chat box.
    await expect(page.locator(".product-header-center .backend-status")).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "auto-approve", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Code60 auto-approval" })).toHaveCount(0);
    const composerLayout = await page.evaluate(() => {
      const header = document.querySelector(".product-header")?.getBoundingClientRect();
      const center = document.querySelector(".product-header-center")?.getBoundingClientRect();
      const controls = document.querySelector(
        ".orchestration-chat-page:not([hidden]) .chat-prompt-controls",
      );
      const logo = controls?.querySelector(".composer-harness")?.getBoundingClientRect();
      const model = controls?.querySelector(".composer-model")?.getBoundingClientRect();
      return header && center && logo && model
        ? {
            centerBalanced:
              Math.abs(center.left + center.width / 2 - (header.left + header.width / 2)) < 40,
            logoLeftOfModel: logo.right <= model.left + 2,
          }
        : null;
    });
    expect(composerLayout?.centerBalanced).toBe(true);
    expect(composerLayout?.logoLeftOfModel).toBe(true);

    // The overlay navigation is closed, so Carbon's chat history shell starts at the page's left
    // edge with the conversation to its right.
    await expect(sidebar).toBeHidden();
    const layout = await page.evaluate(() => {
      const history = document.querySelector("cds-aichat-history-shell")?.getBoundingClientRect();
      const conv = document.querySelector(".chat-conversations")?.getBoundingClientRect();
      return history && conv
        ? {
            historyAtPageStart: history.left <= 2,
            convRightOfHistory: conv.left >= history.right - 2,
            historyWidth: history.width,
          }
        : null;
    });
    expect(layout?.historyAtPageStart).toBe(true);
    expect(layout?.convRightOfHistory).toBe(true);
    expect(layout?.historyWidth).toBeGreaterThan(200);

    // Open a project (which automatically starts and selects Chat 1).
    await openProject(page, fixture.directory, projectName);

    // Project group and its Chat 1 appear inside Carbon's Chat History panel.
    // Custom Assistants are a group, alphabetically sorted, below Relay and above project folders.
    const assistantsMenu = page.locator(
      'cds-aichat-history-panel-menu[data-history-group="Custom Assistants"]',
    );
    await expect
      .poll(() =>
        assistantsMenu
          .locator("cds-aichat-history-panel-item")
          .evaluateAll((items) => items.map((item) => item.getAttribute("name"))),
      )
      .toEqual(["Alpha Helper", "Zebra Helper"]);
    const projectMenu = page.locator(
      `cds-aichat-history-panel-menu[data-history-group="${projectName}"]`,
    );
    await expect(projectMenu).toBeVisible();
    await expect(projectMenu.locator('svg[slot="title-icon"]')).toBeVisible();
    const topLevelOrder = await page.evaluate(() => {
      const container = document.querySelector("cds-aichat-history-panel-items");
      if (!container) return [];
      // A project group wraps its panel menu so its New chat action can sit on the header row.
      return Array.from(container.children).map((child) => {
        const el = child.matches(".chat-history-project-group")
          ? (child.querySelector("cds-aichat-history-panel-menu") ?? child)
          : child;
        return {
          tag: el.tagName.toLowerCase(),
          label: el.getAttribute("name") ?? el.getAttribute("data-history-group") ?? "",
        };
      });
    });
    expect(topLevelOrder).toEqual([
      { tag: "cds-aichat-history-panel-item", label: "Relay" },
      { tag: "cds-aichat-history-panel-menu", label: "Custom Assistants" },
      { tag: "cds-aichat-history-panel-menu", label: projectName },
    ]);
    const projectChatItem = projectMenu.locator("cds-aichat-history-panel-item").first();
    await expect(projectChatItem).toHaveAttribute("name", /Chat 1/);
    await expect(projectChatItem).toHaveAttribute("selected", "");
    // The chat's own provider mark paints before its label, inside the row.
    await expect(projectChatItem).toHaveAttribute("data-agent", /\S/);
    const providerMark = await projectChatItem.evaluate((item) => {
      const name = item.shadowRoot?.querySelector('[part="name"]');
      if (!name) return null;
      const mark = getComputedStyle(name, "::before");
      const box = name.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(name);
      const text = range.getBoundingClientRect();
      return {
        image: mark.backgroundImage,
        width: Number.parseFloat(mark.width),
        textStart: text.left - box.left,
      };
    });
    expect(providerMark?.image).toMatch(/^url\(/);
    expect(providerMark?.width).toBe(16);
    expect(providerMark?.textStart).toBeGreaterThanOrEqual(16);

    // Collapse the project folder, then click Relay and Chat; the folder must stay collapsed.
    await projectMenu.locator('button[part="expando"]').click();
    await expect(projectMenu).not.toHaveAttribute("expanded", "");
    await page.locator('cds-aichat-history-panel-item[name="Relay"]').click();
    await expect(page.getByRole("heading", { level: 1, name: "Relay", exact: true })).toBeVisible();
    await expect(projectMenu).not.toHaveAttribute("expanded", "");

    // Switch back to Relay from the left nav Chat button; the collapsed folder stays collapsed.
    await openChat(page);
    await expect(page.getByRole("heading", { level: 1, name: "Relay", exact: true })).toBeVisible();
    await expect(projectMenu).not.toHaveAttribute("expanded", "");

    // Re-expand the project folder and verify search filters history items.
    await projectMenu.locator('button[part="expando"]').click();
    await expect(projectMenu).toHaveAttribute("expanded", "");

    // Search inside Carbon's HistoryToolbar filters history items.
    const searchInput = page.locator("cds-aichat-history-toolbar cds-search input");
    await searchInput.fill("Chat 1");
    const searchResult = page.locator("cds-aichat-history-search-item").first();
    await expect(searchResult).toBeVisible();
    await searchResult.click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Chat 1", exact: true }),
    ).toBeVisible();

    // Send a prompt in Chat 1 and confirm user messages omit Carbon's "You <time>" header line.
    const chatMain = page.locator(".orchestration-chat-page:visible");
    const promptInput = chatMain.getByRole("textbox", {
      name: "Message to orchestrator",
      exact: true,
    });
    await expect(promptInput).toBeEditable();
    const replyGate = join(fixture.directory, "history-working-gate");
    await promptInput.fill(
      JSON.stringify([{ waitForFile: replyGate }, { message: "Hello from assistant" }]),
    );
    await promptInput.press("Enter");
    // While Chat 1 takes its turn, its history row spins a ring around the provider mark.
    const workingRow = page.locator("cds-aichat-history-shell [data-working]");
    await expect(workingRow).toHaveCount(1);
    const ring = await workingRow.evaluate((item) => {
      const name = item.shadowRoot?.querySelector('[part="name"]');
      if (!name) return null;
      const after = getComputedStyle(name, "::after");
      return { animation: after.animationName, width: Number.parseFloat(after.width) };
    });
    expect(ring).toEqual({ animation: "chat-history-working", width: 20 });
    await writeFile(replyGate, "release");
    await expect(chatMain.getByRole("article", { name: "Assistant" })).toHaveText(
      /Hello from assistant/,
    );
    await expect(workingRow).toHaveCount(0);
    // Messages carry no repeated speaker heading: the user's bubble sits at the trailing
    // edge and the reply starts at the leading edge of the same reading column.
    await expect(chatMain.locator(".chat-row").first()).toHaveAttribute("data-kind", "prompt");
    const messageAlignment = await chatMain.evaluate((rootEl) => {
      const list = rootEl.querySelector(".chat-transcript-list");
      const style = list ? getComputedStyle(list) : null;
      const bounds = list?.getBoundingClientRect();
      const agentText = rootEl.querySelector(".agent-message-bubble .chat-markdown");
      const userBubble = rootEl.querySelector('.transcript-content[data-variant="human"]');
      const userStyle = userBubble ? getComputedStyle(userBubble) : null;
      return {
        columnLeft: bounds && style ? bounds.left + Number.parseFloat(style.paddingLeft) : null,
        columnRight: bounds && style ? bounds.right - Number.parseFloat(style.paddingRight) : null,
        agentLeft: agentText ? agentText.getBoundingClientRect().left : null,
        userRight: userBubble ? userBubble.getBoundingClientRect().right : null,
        headings: [...rootEl.querySelectorAll(".chat-transcript *")].filter(
          (node) =>
            node.children.length === 0 && /^(You|Code60|Assistant)$/.test(node.textContent ?? ""),
        ).length,
        userRadius: userStyle?.borderTopLeftRadius ?? "",
        userBg: userStyle?.backgroundColor ?? "",
      };
    });
    expect(messageAlignment.headings).toBe(0);
    expect(messageAlignment.agentLeft).not.toBeNull();
    expect(
      Math.abs((messageAlignment.columnLeft ?? 0) - (messageAlignment.agentLeft ?? -99)),
    ).toBeLessThanOrEqual(2);
    expect(
      Math.abs((messageAlignment.columnRight ?? 0) - (messageAlignment.userRight ?? -99)),
    ).toBeLessThanOrEqual(2);
    expect(Number.parseFloat(messageAlignment.userRadius)).toBeGreaterThan(0);
    expect(messageAlignment.userBg).not.toBe("rgba(0, 0, 0, 0)");

    // Collapse Chat History rail and reopen via the sidebar Chat button (no floating reopen icon).
    await page.locator("cds-aichat-history-header cds-icon-button").click();
    await expect(page.locator("cds-aichat-history-shell")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Open chat history", exact: true })).toHaveCount(
      0,
    );
    await openNavigation(page);
    await page.locator("#tab-chat").click();
    await expect(page.locator("cds-aichat-history-shell")).toBeVisible();

    // The project group's header "+" starts a new chat in that project directly, on its row.
    const projectNewChat = page.getByRole("button", {
      name: `New chat in ${projectName}`,
      exact: true,
    });
    const headerRows = await projectMenu.evaluate((menu) => {
      const header = menu.shadowRoot?.querySelector('button[part="expando"]');
      const action = menu.parentElement?.querySelector(".chat-history-project-new-chat button");
      const a = header?.getBoundingClientRect();
      const b = action?.getBoundingClientRect();
      return a && b ? { top: b.top - a.top, inside: b.left > a.left && b.right < a.right } : null;
    });
    expect(headerRows).toEqual({ top: 0, inside: true });
    await projectNewChat.click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Chat 2", exact: true }),
    ).toBeVisible();
    await expect(
      projectMenu.locator('cds-aichat-history-panel-item[name="Chat 2"]'),
    ).toHaveAttribute("selected", "");

    // Stop project work asks for its confirmation from the New chat modal.
    const newChat = await openNewChatModal(page);
    await newChat
      .getByRole("button", { name: `Stop project work in ${projectName}`, exact: true })
      .click();
    const confirmDialog = page.getByRole("dialog", { name: "Stop project work?", exact: true });
    await expect(confirmDialog).toBeVisible();
    await confirmDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(confirmDialog).toBeHidden();

    // Forget asks for its own confirmation; cancelling keeps the project listed.
    const removeChat = await openNewChatModal(page);
    await removeChat.getByRole("button", { name: `Forget ${projectName}`, exact: true }).click();
    const removeDialog = page.getByRole("dialog", { name: "Forget project?" });
    await expect(removeDialog).toBeVisible();
    await removeDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(removeDialog).toBeHidden();
    await expect(
      (await openNewChatModal(page)).getByRole("button", {
        name: `Forget ${projectName}`,
        exact: true,
      }),
    ).toBeVisible();
  } finally {
    await fixture.close();
  }
});
