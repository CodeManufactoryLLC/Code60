import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { loadedProjects, recentProjects } from "../src/bridge/index.js";
import {
  closeNavigationOverlay,
  openChat,
  openHome,
  openNavigation,
  openNewChatModal,
  openRelayView,
  openSettings,
  openSettingsPage,
  openSubagentFromSidecar,
  openSystem,
  openSystemPage,
  pickerLabel,
  showChat,
  showExplorer,
} from "./fixtures/browser-actions.js";
import {
  browserApp,
  createDatabase,
  newProjectSession,
  onboard,
  openProject,
} from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";
import { CHAT_RECONCILE_BUDGET_MS } from "./support/budgets.js";
import {
  fakeGithub,
  fakeKeychain,
  issueFixture,
  json,
  pullFixture,
  readOnlyRequest,
  signedInKeychain,
} from "./support/fake-github.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

/**
 * How much wider the box a spotlight crosses is than the text in it, in pixels: 0 when the box is
 * the text, or when the text is cut off and fills it. `part` names a label inside a shadow root.
 */
function spotlightSpare(element: Element, part?: string) {
  const node = part ? element.shadowRoot?.querySelector(`[part="${part}"]`) : element;
  if (!node) return Number.NaN;
  if (node.scrollWidth > node.clientWidth) return 0;
  const style = getComputedStyle(node);
  const range = document.createRange();
  // A part whose slot is filled holds no text itself: the text is then the host's own.
  range.selectNodeContents(node.querySelector("slot")?.assignedNodes().length ? element : node);
  return Math.round(
    node.getBoundingClientRect().width -
      Number.parseFloat(style.paddingLeft) -
      Number.parseFloat(style.paddingRight) -
      range.getBoundingClientRect().width,
  );
}

test("browser: Relay manages its timers in a dialog and keeps the draft", async ({ browser }) => {
  const fixture = await browserApp(browser, ["--relay", "--session-info"], false);
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    const chat = page.locator(".orchestration-chat-page:visible");
    const composer = chat.getByRole("textbox", { name: "Message", exact: true });
    const timers = chat.getByRole("button", { name: /^Timers \(/ });
    await expect(timers).toHaveCount(0);
    await composer.fill("Set chat timers");
    await composer.press("Enter");
    await expect(chat).toContainText("Timers set.");
    await expect(timers).toHaveText("2");
    await expect(chat.locator(".chat-composer-tray")).toHaveCount(0);
    await composer.fill("Keep this draft");
    await timers.click();
    const dialog = page.getByRole("dialog", { name: "Timers", exact: true });
    const rows = dialog.getByRole("listitem");
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("Every 5 minutes");
    await expect(rows.last()).toContainText("Once");
    const countdown = rows.first().getByRole("timer");
    await expect(countdown).toHaveText(/\dm \d+s/);
    await expect(countdown).not.toHaveText((await countdown.textContent()) ?? "");
    const deploy = dialog.getByRole("button", { name: "Actions for Check the deploy" });
    // A row's tooltip shows whole and leaves the dialog without scrollbars.
    const tooltipFits = async (row: typeof rows) => {
      await row.getByRole("button").hover();
      await expect(row.locator(".cds--popover--open")).toHaveCount(1);
      const tip = row.getByRole("tooltip", { includeHidden: true });
      await expect(tip).toBeVisible();
      await expect(tip).toBeInViewport({ ratio: 1 });
      expect(
        await dialog.locator(".cds--modal-content").evaluate((body) => ({
          across: body.scrollWidth - body.clientWidth,
          down: body.scrollHeight - body.clientHeight,
        })),
      ).toEqual({ across: 0, down: 0 });
    };
    await tooltipFits(rows.first());
    await tooltipFits(rows.last());
    await deploy.click();
    await dialog.getByRole("menuitem", { name: "Pause" }).click();
    await expect(rows.filter({ hasText: "Check the deploy" })).toContainText("Paused");
    await deploy.click();
    await dialog.getByRole("menuitem", { name: "Resume" }).click();
    await expect(rows.filter({ hasText: "Check the deploy" })).not.toContainText("Paused");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(timers).toBeFocused();
    // Relay's view in the Primary Sidebar shows the same timers in its header.
    await openRelayView(page);
    const relayView = page.locator("#navigation-sidebar #relay-view");
    await relayView.getByRole("button", { name: "Timers (2)" }).click();
    await expect(rows).toHaveCount(2);
    await dialog.getByRole("button", { name: "Close Timers" }).click();
    await relayView.getByRole("button", { name: "Open in Chats", exact: true }).click();
    await expect(relayView).toHaveCount(0);
    await timers.click();
    await page.setViewportSize({ width: 390, height: 700 });
    await expect(rows.last().getByRole("button")).toBeInViewport();
    await rows.last().getByRole("button").click();
    await dialog.getByRole("menuitem", { name: "End" }).click();
    await expect(rows).toHaveCount(1);
    await page.setViewportSize({ width: 1600, height: 1000 });
    await expect(timers).toHaveText("1");
    await tooltipFits(rows.first());
    await deploy.click();
    await dialog.getByRole("menuitem", { name: "End" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(timers).toHaveCount(0);
    await expect(composer).toHaveValue("Keep this draft");
  } finally {
    await fixture.close();
  }
});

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
    const composer = chat.getByRole("textbox", { name: "Message", exact: true });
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
    // The backend restarts on its last port, so open tabs would reconnect and one
    // could take control before the new tab loads. Close them so the new tab is the only one.
    await Promise.all([page.context().close(), second.context.close()]);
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
  // A connected database opens Chats, on Relay.
  await openChat(page);
  await expect(page.getByRole("heading", { level: 1, name: "Relay", exact: true })).toBeVisible();
}
/** Opens Search from its icon in the activity bar. */
async function openSearch(page: Page) {
  await page.locator("#activity-bar").getByRole("button", { name: "Search", exact: true }).click();
}
/** Opens a destination the System or Settings page lists, from that page. */
async function app(page: Page, name: "Data Viewer" | "Memory" | "Appearance" | "Updates") {
  if (name === "Data Viewer" || name === "Memory") await openSystemPage(page, name);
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
      name: "Message",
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
    // While the turn runs, the status label carries the spotlight; no wheel stands beside it.
    const label = status.locator(".chat-status-label");
    const rowKinds = () =>
      chat
        .locator(".chat-row")
        .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-kind")));
    await expect(status.locator(".wheel-spinner")).toHaveCount(0);
    await expect(label).toHaveAttribute("data-spotlight", "own");
    await expect(label).toHaveCSS("animation-name", "label-spotlight");
    // The band crosses the label's text, not spare room beside it.
    expect(await label.evaluate(spotlightSpare)).toBeLessThanOrEqual(1);
    await expect(status.locator(".chat-status-visual svg")).toBeVisible();
    await expect(status).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(status).toHaveCSS("border-top-width", "0px");
    // The live status is one row, and it is always the last row of the transcript.
    await expect(status).toHaveCount(1);
    await expect.poll(rowKinds).toEqual(["prompt", "status"]);
    const checkScrollbar = async () => {
      const thumb = await chat.locator(".chat-transcript").evaluate((el) => {
        const style = getComputedStyle(el, "::-webkit-scrollbar-thumb");
        return { color: style.backgroundColor, radius: style.borderRadius };
      });
      expect(thumb.radius).toBe("0px");
      expect(thumb.color).not.toBe("rgba(0, 0, 0, 0)");
    };
    await checkScrollbar();
    await first.page.emulateMedia({ colorScheme: "dark" });
    await status.hover();
    await checkScrollbar();
    await expect(label).toHaveCSS("background-clip", "text");
    await expect(status).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await first.page.screenshot({
      path: test.info().outputPath("chat-activity-spotlight-dark.png"),
    });
    await first.page.emulateMedia({ colorScheme: "light" });
    await first.page.screenshot({
      path: test.info().outputPath("chat-activity-spotlight-light.png"),
    });
    await first.page.emulateMedia({ colorScheme: "dark" });
    // Without motion the label is steady, with a dotted line under it that an idle one lacks.
    await first.page.emulateMedia({ reducedMotion: "reduce" });
    await expect(label).toHaveCSS("animation-name", "none");
    await expect(label).toHaveCSS("text-decoration-line", "underline");
    await expect(label).toHaveCSS("text-decoration-style", "dotted");
    await expect(label).toHaveCSS("background-image", "none");
    await first.page.emulateMedia({ forcedColors: "none", reducedMotion: "no-preference" });
    await writeFile(startReply, "release");
    await expect(chat.getByRole("article", { name: "Assistant" })).toContainText(
      "Before tab closed",
    );
    await expect(chat.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    // The reply streams above the status; nothing in the conversation is in motion
    // except the spotlight on the status label, and nothing renders below the composer.
    await expect.poll(rowKinds).toEqual(["prompt", "reply", "status"]);
    const contract = await chat.evaluate((root) => {
      const surface = root.querySelector(".chat-surface");
      const moving = root
        .getAnimations({ subtree: true })
        .map((animation) => animation.effect)
        .filter((effect): effect is KeyframeEffect => effect instanceof KeyframeEffect)
        .map((effect) => effect.target)
        .filter((target): target is Element => target instanceof Element)
        .filter((target) => !target.matches("[data-spotlight]"))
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
    // Relay is in Chats.
    await openChat(second.page);
    await second.page.getByRole("button", { name: "Relay", exact: true }).click();
    await expect(second.page.locator(".orchestration-chat-page:visible")).toContainText(
      "After tab closed",
    );
    expect(await readdir(fixture.processLog)).toEqual(launches);
    await expect(second.page.getByRole("textbox", { name: "Message", exact: true })).toBeEditable();
  } finally {
    await writeFile(gate, "release").catch(() => {});
    await fixture.close();
  }
});

test("browser: Relay keeps its conversation across a backend restart and scrolls back through saved pages", async ({
  browser,
}) => {
  const checkAlignment = async (row: Locator, role: "human" | "agent") => {
    const metrics = await row.evaluate((element, role) => {
      const bounds = element.getBoundingClientRect();
      const node = element.querySelector(`[data-variant="${role}"]`);
      if (!node) throw new Error(`Missing ${role} message`);
      const message = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      const avatar =
        element.querySelector(".chat-agent-avatar") ??
        element.previousElementSibling?.querySelector(".chat-agent-avatar");
      const avatarIcon = avatar?.querySelector(".chat-agent-icon");
      const signatureRule =
        element.querySelector(".chat-agent-byline") ??
        element.previousElementSibling?.querySelector(".chat-agent-byline");
      const ruleRect = signatureRule?.getBoundingClientRect();
      const ruleStyle = signatureRule ? getComputedStyle(signatureRule) : null;
      return {
        leftGap: message.left - bounds.left,
        rightGap: bounds.right - message.right,
        radius: style.borderRadius,
        textAlign: style.textAlign,
        avatarGap: avatar ? avatar.getBoundingClientRect().left - bounds.left : null,
        avatarMark: avatarIcon?.getAttribute("data-agent-mark") ?? null,
        ruleBorderWidth: ruleStyle?.borderBottomWidth ?? null,
        ruleLeftGap: ruleRect ? ruleRect.left - bounds.left : null,
        ruleRightGap: ruleRect ? bounds.right - ruleRect.right : null,
      };
    }, role);
    expect(Math.abs(metrics.leftGap)).toBeLessThanOrEqual(2);
    expect(Math.abs(metrics.rightGap)).toBeLessThanOrEqual(2);
    if (role === "human") {
      expect(metrics.radius).toBe("3px");
      expect(["start", "left"]).toContain(metrics.textAlign);
    } else {
      expect(metrics.avatarGap).not.toBeNull();
      expect(Math.abs(metrics.avatarGap ?? -99)).toBeLessThanOrEqual(2);
      expect(metrics.avatarMark).toBe("relay");
      expect(metrics.ruleBorderWidth).toBe("2px");
      expect(Math.abs(metrics.ruleLeftGap ?? -99)).toBeLessThanOrEqual(2);
      expect(Math.abs(metrics.ruleRightGap ?? -99)).toBeLessThanOrEqual(2);
    }
  };
  const fixture = await browserApp(browser);
  try {
    const first = await fixture.open();
    await start(first.page, fixture.directory);
    await first.page.getByRole("button", { name: "Relay", exact: true }).click();
    let chat = first.page.locator(".orchestration-chat-page:visible");
    const composer = chat.getByRole("textbox", { name: "Message", exact: true });
    await composer.fill(JSON.stringify([{ message: "Reply before restart" }]));
    await composer.press("Enter");
    await expect(chat.getByRole("article", { name: "Assistant" })).toContainText(
      "Reply before restart",
    );
    await checkAlignment(chat.locator('.chat-row[data-kind="prompt"]'), "human");
    await checkAlignment(chat.locator('.chat-row[data-kind="reply"]'), "agent");
    await expect(chat.locator('.chat-row[data-kind="reply"] .message-copy')).toHaveCount(0);
    const signatureCopy = chat.locator(".chat-agent-byline > .message-copy");
    await expect(signatureCopy).toHaveCount(1);
    await composer.hover();
    await expect(signatureCopy).toHaveCSS("opacity", "0");
    await chat.locator('.chat-row[data-kind="reply"] .agent-message-bubble').hover();
    await expect(signatureCopy).toHaveCSS("opacity", "1");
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
    // Relay is in Chats.
    await openChat(second.page);
    await second.page.getByRole("button", { name: "Relay", exact: true }).click();
    chat = second.page.locator(".orchestration-chat-page:visible");
    const saved = chat.locator('.chat-row[data-kind="saved"]');
    // The newest page is shown at once, below nothing but older saved pages.
    await expect(saved.last()).toContainText("Saved message 118");
    await expect(saved).toHaveCount(50);
    await checkAlignment(saved.last(), "human");
    await checkAlignment(saved.nth(-2), "agent");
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
    await checkAlignment(saved.first(), "human");
    await checkAlignment(saved.nth(1), "agent");
    await expect(saved.first().getByRole("button", { name: /copy/i })).toHaveCount(0);
    await expect(chat.getByRole("textbox", { name: "Message", exact: true })).toBeEditable();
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
    const composer = page.getByRole("textbox", { name: "Message", exact: true });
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
      name: "Message",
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
    await expect(page.locator(".updates-page, #app-updates").first()).not.toContainText(
      "does not check for or install updates",
    );
    await expect(page.locator("#app-updates")).toContainText("Version");
    await page.setViewportSize({ width: 900, height: 760 });
    await page.screenshot({ path: test.info().outputPath("browser-manual-update.png") });
    expect(await readFile(join(fixture.directory, "projects.sqlite"))).toBeTruthy();
  } finally {
    await fixture.close();
  }
});

test("browser: independent palettes follow System, persist and respect a shared accent", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await page.emulateMedia({ colorScheme: "light" });
    await start(page, fixture.directory);
    await app(page, "Appearance");
    const root = page.locator("html");
    const panel = page.locator("#panel-settings-appearance");
    const mode = panel.getByRole("combobox", { name: "Theme", exact: true });
    const radio = (group: string, name: string) =>
      panel.getByRole("radiogroup", { name: group }).getByRole("radio", { name });
    const accent = panel.getByLabel("Accent color", { exact: true });
    await expect(radio("Light mode", "Code60")).toBeChecked();
    await expect(radio("Dark mode", "Code60")).toBeChecked();
    await radio("Light mode", "Code60").focus();
    await page.keyboard.press("ArrowRight");
    await expect(radio("Light mode", "Dune")).toBeChecked();
    await expect(root).toHaveAttribute("data-palette", "dune");
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(255, 250, 241)");
    await expect(accent).toHaveValue("#984623");
    await panel.getByRole("radiogroup", { name: "Dark mode" }).getByText("Fjord").click();
    await expect(root).toHaveAttribute("data-palette", "dune");
    await page.screenshot({ path: test.info().outputPath("dune-light.png") });
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(root).toHaveAttribute("data-palette", "fjord");
    await expect(root).toHaveCSS("--cds-text-primary", "#cbdfe9");
    await expect(accent).toHaveValue("#006861");
    await page.screenshot({ path: test.info().outputPath("fjord-dark.png") });
    await page.reload();
    await expect(radio("Light mode", "Dune")).toBeChecked();
    await expect(radio("Dark mode", "Fjord")).toBeChecked();
    await expect(mode).toHaveValue("system");
    await accent.fill("#813051");
    await mode.selectOption("light");
    await expect(root).toHaveAttribute("data-palette", "dune");
    await expect(root).toHaveCSS("--code60-accent", "#813051");
    await expect(page.locator("#activity-bar")).toHaveCSS("background-color", "rgb(118, 62, 35)");
    await panel.getByRole("button", { name: "Reset", exact: true }).click();
    await expect(accent).toHaveValue("#984623");
    const other = await page.context().newPage();
    await other.goto(page.url());
    await expect(other.locator("html")).toHaveAttribute("data-palette", "dune");
    await panel.getByRole("radiogroup", { name: "Light mode" }).getByText("Fjord").click();
    await expect(other.locator("html")).toHaveAttribute("data-palette", "fjord");
    await other.close();
    await expect(root).toHaveCSS("--cds-field-01", "#fcfeff");
    await page.screenshot({ path: test.info().outputPath("fjord-light.png") });
    await panel.getByRole("radiogroup", { name: "Light mode" }).getByText("Code60").click();
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(accent).toHaveValue("#525252");
    await mode.selectOption("dark");
    await panel.getByRole("radiogroup", { name: "Dark mode" }).getByText("Dune").click();
    await expect(root).toHaveCSS("--cds-chat-bubble-user", "#483123");
    await page.screenshot({ path: test.info().outputPath("dune-dark.png") });
    await page.emulateMedia({ forcedColors: "active" });
    await expect(root).toHaveCSS("--cds-link-primary", "LinkText");
    await page.emulateMedia({ forcedColors: "none" });
    await openChat(page);
    await expect(page.locator(".orchestration-chat-page:visible .chat-composer")).toHaveCSS(
      "background-color",
      "rgb(56, 46, 40)",
    );
  } finally {
    await fixture.close();
  }
});

test("browser: choosing themes below the fold keeps Appearance controls in view", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    await app(page, "Appearance");
    await page.setViewportSize({ width: 1220, height: 546 });
    const panel = page.locator("#panel-settings-appearance");
    const settings = page.locator("#panel-settings");
    const body = settings.locator(".settings-page");
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const group = panel.getByRole("radiogroup", {
        name: scheme === "light" ? "Light mode" : "Dark mode",
      });
      const label = group.getByText(/^Factory-esque /);
      await label.scrollIntoViewIfNeeded();
      const scroll = await body.evaluate((node) => node.scrollTop);
      expect(scroll).toBeGreaterThan(0);
      await label.click();
      await expect(group.getByRole("radio", { name: /^Factory-esque / })).toBeChecked();
      await expect(label).toBeInViewport({ ratio: 1 });
      await expect(settings).toHaveJSProperty("scrollTop", 0);
      await expect(body).toHaveJSProperty("scrollTop", scroll);
      // Arrow keys wrap from the last radio to the first and scroll its visible label into view.
      await page.keyboard.press("ArrowRight");
      await expect(group.getByRole("radio", { name: "Code60" })).toBeChecked();
      await expect(group.getByText("Code60")).toBeInViewport();
      await expect(settings).toHaveJSProperty("scrollTop", 0);
    }
    await panel.getByRole("switch", { name: "Signal colors" }).focus();
    await expect(panel.getByText("Signal colors", { exact: true })).toBeInViewport();
    await expect(settings).toHaveJSProperty("scrollTop", 0);
    await page.screenshot({ path: test.info().outputPath("appearance-scrolled.png") });
  } finally {
    await fixture.close();
  }
});

test("browser: each mode offers its own palettes and restores them after reload", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await page.setViewportSize({ width: 1600, height: 1380 });
    await start(page, fixture.directory);
    await app(page, "Appearance");
    const panel = page.locator("#panel-settings-appearance");
    const root = page.locator("html");
    const light = panel.getByRole("radiogroup", { name: "Light mode" });
    const dark = panel.getByRole("radiogroup", { name: "Dark mode" });
    await expect(light.getByRole("radio")).toHaveCount(16);
    await expect(dark.getByRole("radio")).toHaveCount(16);
    await expect(light.getByRole("radio", { name: "Midnight" })).toHaveCount(0);
    await expect(dark.getByRole("radio", { name: "Sunday Times" })).toHaveCount(0);
    for (const [scheme, label, id, background, bar] of [
      ["light", "Dune", "dune", "rgb(255, 250, 241)", "rgb(118, 62, 35)"],
      ["dark", "Dune", "dune", "rgb(33, 27, 24)", "rgb(66, 43, 32)"],
      ["light", "Fjord", "fjord", "rgb(245, 251, 252)", "rgb(22, 73, 89)"],
      ["dark", "Fjord", "fjord", "rgb(17, 30, 41)", "rgb(11, 51, 68)"],
      ["light", "Code60", "code60", "rgb(255, 255, 255)", "rgb(74, 4, 4)"],
      ["dark", "Code60", "code60", "rgb(22, 22, 22)", "rgb(74, 4, 4)"],
      ["light", "Sunday Times", "sunday-times", "rgb(248, 246, 237)", "rgb(37, 39, 33)"],
      ["dark", "Midnight", "midnight", "rgb(6, 13, 32)", "rgb(16, 36, 83)"],
      ["light", "Green Copper Light", "green-copper", "rgb(242, 250, 245)", "rgb(16, 83, 70)"],
      ["dark", "Green Copper Dark", "green-copper", "rgb(12, 33, 30)", "rgb(9, 61, 52)"],
      ["light", "Kiro-esque Light", "kiro", "rgb(242, 241, 244)", "rgb(80, 49, 135)"],
      ["dark", "Kiro-esque Dark", "kiro", "rgb(33, 29, 37)", "rgb(50, 32, 81)"],
      ["light", "Nord Light", "nord", "rgb(236, 239, 244)", "rgb(59, 66, 82)"],
      ["dark", "Nord Dark", "nord", "rgb(46, 52, 64)", "rgb(34, 41, 54)"],
      ["light", "Solarized Light", "solarized", "rgb(253, 246, 227)", "rgb(7, 54, 66)"],
      ["dark", "Solarized Dark", "solarized", "rgb(0, 43, 54)", "rgb(0, 32, 42)"],
      ["light", "Tokyo Night Light", "tokyo-night", "rgb(225, 226, 231)", "rgb(40, 52, 87)"],
      ["dark", "Tokyo Night Dark", "tokyo-night", "rgb(26, 27, 38)", "rgb(22, 27, 54)"],
      ["light", "Catppuccin Light", "catppuccin", "rgb(239, 241, 245)", "rgb(76, 55, 94)"],
      ["dark", "Catppuccin Dark", "catppuccin", "rgb(30, 30, 46)", "rgb(17, 17, 27)"],
      ["light", "Gruvbox Light", "gruvbox", "rgb(251, 241, 199)", "rgb(80, 52, 35)"],
      ["dark", "Gruvbox Dark", "gruvbox", "rgb(40, 40, 40)", "rgb(29, 32, 33)"],
      ["light", "Claude-esque Light", "claude", "rgb(250, 249, 245)", "rgb(120, 62, 46)"],
      ["dark", "Claude-esque Dark", "claude", "rgb(38, 38, 36)", "rgb(57, 39, 34)"],
      ["light", "Notion-esque Light", "notion", "rgb(255, 255, 255)", "rgb(55, 53, 47)"],
      ["dark", "Notion-esque Dark", "notion", "rgb(25, 25, 25)", "rgb(20, 20, 20)"],
      ["light", "ChatGPT-esque Light", "chatgpt", "rgb(255, 255, 255)", "rgb(19, 72, 62)"],
      ["dark", "ChatGPT-esque Dark", "chatgpt", "rgb(33, 33, 33)", "rgb(16, 44, 39)"],
      ["light", "OpenCode-esque Light", "opencode", "rgb(255, 255, 255)", "rgb(40, 54, 74)"],
      ["dark", "OpenCode-esque Dark", "opencode", "rgb(10, 10, 10)", "rgb(25, 21, 30)"],
      ["light", "Factory-esque Light", "factory", "rgb(250, 249, 248)", "rgb(36, 33, 31)"],
      ["dark", "Factory-esque Dark", "factory", "rgb(16, 15, 14)", "rgb(13, 12, 11)"],
    ] as const) {
      const group = scheme === "light" ? light : dark;
      const preview = group.locator(`.palette-preview[data-palette="${id}"]`);
      expect(await preview.evaluate((node) => getComputedStyle(node).backgroundImage)).toContain(
        bar,
      );
      await group.getByText(label, { exact: true }).click();
      await page.emulateMedia({ colorScheme: scheme });
      await expect(root).toHaveAttribute("data-color-scheme", scheme);
      await expect(root).toHaveAttribute("data-palette", id);
      await expect(page.locator("body")).toHaveCSS("background-color", background);
      await expect(page.locator("#activity-bar")).toHaveCSS("background-color", bar);
      await page.screenshot({ path: test.info().outputPath(`${id}-${scheme}.png`) });
    }
    // Reload with two different families, including the original stored Kiro id.
    await light.getByText("Kiro-esque Light", { exact: true }).click();
    await page.reload();
    await expect(light.getByRole("radio", { name: "Kiro-esque Light" })).toBeChecked();
    await expect(dark.getByRole("radio", { name: "Factory-esque Dark" })).toBeChecked();
    await page.setViewportSize({ width: 640, height: 900 });
    await closeNavigationOverlay(page);
    for (const options of [light, dark]) {
      await expect(options).toBeVisible();
      expect(await options.evaluate((group) => group.scrollWidth <= group.clientWidth)).toBe(true);
    }
    await page.screenshot({ path: test.info().outputPath("narrow.png") });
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
    // The Settings list shows in the Primary Sidebar; the chat stays the one page on show.
    await expect(page.locator(".page-panel:not([hidden])")).toHaveCount(1);
    await expect(page.locator("#panel-chat")).toBeVisible();
    const sidebar = page.locator("#navigation-sidebar");
    const history = sidebar.locator('nav[aria-label="Settings"]');
    await expect(history.locator(".navigation-list-row").first()).toBeVisible();
    await expect(history.locator("[data-slot='card']")).toHaveCount(0);
    // There is no navigation column: the Primary Sidebar sits beside every page, and only the
    // panel button beside Back and Forward hides it and shows it again.
    await expect(page.getByRole("navigation", { name: "Product navigation" })).toHaveCount(0);
    await expect(page.getByRole("tablist", { name: "Primary", exact: true })).toHaveCount(0);
    await expect(page.locator("#navigation-menu-button")).toHaveCount(0);
    const dock = page.locator("#navigation-dock-button");
    await expect(history).toBeVisible();
    await expect(dock).toHaveAccessibleName("Hide sidebar");
    await dock.click();
    await expect(sidebar).toBeHidden();
    await expect(dock).toHaveAccessibleName("Show sidebar");
    await expect(dock).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#panel-chat")).toBeVisible();
    await dock.click();
    await expect(history).toBeVisible();
    // Choosing a destination leaves the sidebar open.
    // The Inbox is a page of its own, opened from View all in the Alerts.
    await page.getByRole("button", { name: /^Alerts/ }).click();
    await page.getByRole("button", { name: "View all", exact: true }).click();
    await expect(page.locator("#panel-inbox")).toBeVisible();
    await expect(history).toBeVisible();
    await openSettingsPage(page, "Appearance");
    await page.screenshot({
      path: test.info().outputPath("carbon-system-light.png"),
      animations: "disabled",
    });
    // Measure visible content from the start of the page grid, beside the sidebar.
    async function expectPageAlignment(heading: string, content: string) {
      for (const [width, inset] of [
        [390, 16],
        [672, 32],
        [673, 96],
        [768, 96],
        [1600, 96],
      ] as const) {
        await page.setViewportSize({ width, height: 1000 });
        const grid = page.locator(".product-page-grid");
        const title = page.locator(heading).filter({ visible: true }).first();
        const body = page.locator(content).filter({ visible: true }).first();
        await expect
          .poll(async () => {
            const left = (element: Element) => element.getBoundingClientRect().left;
            const bounds = await grid.evaluate((el) => {
              const box = el.getBoundingClientRect();
              return { left: box.left, right: box.right };
            });
            const panelRight = await grid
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
    // The sidebar lies over the page in a very narrow window, so measure with it hidden there.
    await dock.click();
    await expect(sidebar).toBeHidden();
    await expectPageAlignment(
      "#panel-settings .content-page-title",
      "#panel-settings-appearance .settings-card",
    );
    await page.setViewportSize({ width: 390, height: 900 });
    await dock.click();
    await expect(history).toBeVisible();
    await expect(sidebar).toHaveCSS("position", "fixed");
    await dock.click();
    await expect(sidebar).toBeHidden();
    await expect(dock).toBeFocused();
    await page.setViewportSize({ width: 1600, height: 1000 });
    await dock.click();
    await expect(history).toBeVisible();
    await expect(sidebar).not.toHaveCSS("position", "fixed");
    const settingsIcon = page.locator("#tab-settings");
    await settingsIcon.click();
    await expect(settingsIcon).toHaveAttribute("aria-current", "page");
    await history.getByRole("button", { name: "Open MCP Servers", exact: true }).click();
    await expect(page.locator("#panel-mcp-servers")).toBeVisible();
    await expect(settingsIcon).toHaveAttribute("aria-current", "page");
    // The Settings list holds what the retired System page listed.
    await openSettings(page);
    const settingsPage = history;
    await expect(
      sidebar.getByRole("heading", { name: "Settings", level: 2, exact: true }),
    ).toBeVisible();
    await expect(settingsPage.locator(".navigation-destination")).toHaveText([
      "About",
      "Appearance",
      "Archive",
      "Auto-Approve",
      "Auto-Refresh",
      "Codebase Index",
      "Commands",
      "Container Preview",
      "Data Viewer",
      "Debugger",
      "GitHub",
      "Health Check",
      "Keyboard Shortcuts",
      "Maintenance",
      "MCP Servers",
      "Memory",
      "Mission Control",
      "Notifications",
      "Providers",
      "Remote Access (Beta)",
      "Rules",
      "Schedules",
      "Services",
      "System Prompts",
      "Table Defaults",
      "Text",
      "TokenVision",
      "Updates",
      "Usage",
    ]);
    // The list's title and rows share one left edge and one width, and the row labels line up
    // with the title's text, as the Settings page's own title and list once had to.
    const layout = await settingsPage.evaluate((nav) => {
      const textLeft = (element: Element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getBoundingClientRect().left;
      };
      const title = nav.querySelector(".settings-sidebar-title");
      const rows = [...nav.querySelectorAll(".navigation-destination")];
      if (!title || rows.length === 0) return null;
      const box = title.getBoundingClientRect();
      return {
        edges: rows.flatMap((row) => {
          const own = row.getBoundingClientRect();
          return [Math.round(own.left - box.left), Math.round(own.right - box.right)];
        }),
        text: Math.max(...rows.map((row) => Math.abs(textLeft(row) - textLeft(title)))),
        below: (rows[0]?.getBoundingClientRect().top ?? 0) >= box.bottom - 0.5,
      };
    });
    expect(layout).not.toBeNull();
    expect(new Set(layout?.edges)).toEqual(new Set([0]));
    expect(layout?.text).toBeLessThanOrEqual(1.5);
    expect(layout?.below).toBe(true);
    await settingsPage.getByRole("button", { name: "Open System Prompts", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "System Prompts", level: 1, exact: true }),
    ).toBeVisible();
    const promptPanel = page.locator("#panel-prompts");
    await expect(promptPanel.locator(".prompt-system-toggle span:first-of-type")).toHaveText([
      "Agent message",
      "Command",
      "Context",
      "Contract",
      "Handoff",
      "Mailbox",
      "Memory",
      "Review",
      "Task",
      "Utility",
      "Worker",
    ]);
    await expect(promptPanel.locator(".prompt-editor-id-badge code")).toHaveText(
      "contract.operating",
    );
    const promptFilter = promptPanel.getByRole("searchbox", { name: "Filter prompts" });
    await promptFilter.fill("worker.updates.project");
    await promptPanel.getByRole("button", { name: /worker\.updates\.project/ }).click();
    await expect(promptPanel.locator(".prompt-editor-id-badge code")).toHaveText(
      "worker.updates.project",
    );
    await promptPanel.getByLabel("Template", { exact: true }).fill("Workers reported: {{updates}}");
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
    const reset = appearance.getByRole("button", { name: "Reset", exact: true });
    await expect(picker).toHaveValue("#525252");
    await expect(reset).toBeDisabled();
    const otherTab = await page.context().newPage();
    await otherTab.goto(page.url());
    await expect(otherTab.locator("html")).toHaveCSS("--code60-accent", "#525252");
    await picker.fill("#813051");
    await expect(otherTab.locator("html")).toHaveCSS("--code60-accent", "#813051");
    await otherTab.close();
    // A dark accent is lifted to the ink floor, so its pressed fill stays inside the contrast cap.
    await expect(reset).toHaveCSS("color", "rgb(131, 57, 86)");
    await page.reload();
    await expect(picker).toHaveValue("#813051");
    await appearance.getByRole("combobox", { name: "Theme", exact: true }).selectOption("dark");
    await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "dark");
    await expect(reset).toHaveCSS("color", "rgb(194, 174, 180)");
    await openChat(page);
    const prompt = page.getByRole("textbox", { name: "Message", exact: true });
    await expect(prompt).toHaveCSS("--cds-link-primary", "#c2aeb4");
    await app(page, "Appearance");
    await page.emulateMedia({ forcedColors: "active" });
    await expect(page.locator("html")).toHaveCSS("--cds-link-primary", "LinkText");
    await page.emulateMedia({ forcedColors: "none" });
    await reset.click();
    await expect(picker).toHaveValue("#525252");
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
      .getByRole("textbox", { name: "Message", exact: true });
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
      ["About", "settings-about"],
      ["Auto-Approve", "settings-auto-approve"],
      ["Auto-Refresh", "settings-polling-settings"],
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
    // The preserved database reopens, so a fresh window starts on Chats.
    await expect(next.page.locator("#panel-chat")).toBeVisible();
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
    const composer = chat.getByRole("textbox", { name: "Message", exact: true });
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
    const search = page.locator("#search-view");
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
    // With a database, the wordmark and a saved Home both open Chats.
    await openHome(page);
    await expect(page.locator("#panel-chat")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Relay", exact: true })).toBeVisible();
    await expect(page.locator("#panel-home")).toBeHidden();
    // Search is a Primary Sidebar view, not a page, so the Inbox is the page saved here.
    const openInbox = async () => {
      await page.getByRole("button", { name: /^Alerts/ }).click();
      await page.getByRole("button", { name: "View all", exact: true }).click();
      await expect(page.locator("#panel-inbox")).toBeVisible();
    };
    await openInbox();
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), first))
      .toBe(JSON.stringify({ page: "inbox" }));
    await page.reload();
    await expect(page.locator("#panel-inbox")).toBeVisible();
    const launches = await readdir(fixture.processLog);
    await page.evaluate(
      (key) =>
        localStorage.setItem(key, JSON.stringify({ page: "chat", chat: "removed-conversation" })),
      first,
    );
    await page.reload();
    // A saved chat that no longer exists falls back to Relay.
    await expect(page.locator("#panel-chat")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Relay", exact: true })).toBeVisible();
    await page.evaluate(
      (key) => localStorage.setItem(key, JSON.stringify({ page: "home" })),
      first,
    );
    await page.reload();
    await expect(page.locator("#panel-chat")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Relay", exact: true })).toBeVisible();
    await openInbox();
    await page.getByRole("button", { name: "Workspace", exact: true }).click();
    await page.locator(".footer-database-create").click();
    const chooser = page.getByRole("dialog", { name: "Create database", exact: true });
    await pickerLabel(chooser, fixture.directory).click();
    await chooser.getByLabel("Database filename", { exact: true }).fill("second.sqlite");
    await chooser.getByRole("button", { name: "Create database", exact: true }).click();
    await expect(chooser).toHaveCount(0);
    await expect(page.locator("#panel-chat")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Relay", exact: true })).toBeVisible();
    const relay = (await page.evaluate(() => window.code60.snapshot())).chats.find(
      (chat) => chat.kind === "relay",
    );
    const relayId = relay?.kind === "relay" ? (relay.run?.id ?? relay.conversationId) : undefined;
    expect(relayId).toBeTruthy();
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), scope("second.sqlite")))
      .toBe(JSON.stringify({ page: "chat", chat: relayId }));
    expect(await page.evaluate((key) => localStorage.getItem(key), first)).toBe(
      JSON.stringify({ page: "inbox" }),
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
    await page
      .locator("#search-view")
      .getByRole("button", { name: "Select Project", exact: true })
      .click();
    const selector = page.getByRole("dialog", { name: "Projects", exact: true });
    await expect(selector.getByText("No projects yet", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(selector).toHaveCount(0);
    await openProject(page, fixture.directory, project);
    await openSearch(page);
    const panel = page.locator("#search-view");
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

test("browser: Search result types are one multi-select dropdown, by keyboard and pointer", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const project = "cedar-release";
    const path = join(fixture.directory, project);
    await mkdir(path);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: path });
    // Enough matching files for a list longer than the sidebar is tall.
    for (let index = 0; index < 24; index++)
      await writeFile(
        join(path, `note-${String(index).padStart(2, "0")}.md`),
        `# Cedar note ${index}\nReview the cedar release checklist.\n`,
      );
    execFileSync("git", ["add", "."], { cwd: path });
    commitFixture(path);
    // File matches are bounded per project (ten each), so more projects make more than one page of
    // 50 rows. Their names do not match the query, and their file names differ between projects.
    const others = ["birch-1", "birch-2", "birch-3", "birch-4", "birch-5"];
    for (const other of others) {
      const folder = join(fixture.directory, other);
      await mkdir(folder);
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: folder });
      for (let index = 0; index < 12; index++)
        await writeFile(
          join(folder, `${other}-note-${String(index).padStart(2, "0")}.md`),
          `# Note ${index}\nReview the cedar release checklist.\n`,
        );
      execFileSync("git", ["add", "."], { cwd: folder });
      commitFixture(folder);
    }
    const { page } = await fixture.open();
    await page.setViewportSize({ width: 1280, height: 640 });
    await start(page, fixture.directory);
    for (const other of others) await openProject(page, fixture.directory, other);
    await openProject(page, fixture.directory, project);
    await openSearch(page);
    const panel = page.locator("#search-view");
    const query = panel.getByRole("searchbox", { name: "Query", exact: true });
    const types = panel.getByRole("combobox", { name: /^Result type/ });
    // The Sort by select holds options of its own, so these are the dropdown's.
    const options = panel.locator(".search-types").getByRole("option");
    const names = () => options.evaluateAll((all) => all.map((one) => one.ariaLabel));
    const checked = () =>
      options.evaluateAll((all) =>
        all.filter((one) => one.ariaSelected === "true").map((one) => one.ariaLabel),
      );
    const active = async () => {
      const id = await types.getAttribute("aria-activedescendant");
      return id ? page.locator(`[id="${id}"]`).getAttribute("aria-label") : null;
    };
    const selectedCount = panel.locator(".search-types .cds--tag__label");
    const all = ["Conversations", "Memories", "Files", "Help", "Projects", "Thinking"];

    // One dropdown named Result type, no row of buttons or tabs, closed, five types selected.
    await expect(types).toHaveCount(1);
    await expect(panel.locator(".search-scope, [role=tab], [aria-pressed]")).toHaveCount(0);
    await expect(types).toHaveAttribute("aria-expanded", "false");
    await expect(types).toContainText("Result type");
    await expect(selectedCount).toHaveText("5");
    await expect(options).toHaveCount(0);

    // Tab reaches it after the query field; Enter, Space and Arrow Down each open it, and Escape
    // closes it with focus back on it.
    await expect(query).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(types).toBeFocused();
    for (const key of ["Enter", "Space", "ArrowDown"]) {
      await page.keyboard.press(key);
      await expect(types).toHaveAttribute("aria-expanded", "true");
      await expect(options).toHaveCount(6);
      await page.keyboard.press("Escape");
      await expect(types).toHaveAttribute("aria-expanded", "false");
      await expect(types).toBeFocused();
      await expect(selectedCount).toHaveText("5");
    }

    await page.screenshot({ path: test.info().outputPath("search-result-types-closed.png") });
    // Carbon's look: the count of selected types, then the label beside it.
    const gap = await panel.locator(".search-types").evaluate((control) => {
      const tag = control.querySelector(".cds--tag")?.getBoundingClientRect();
      const label = control.querySelector(".cds--list-box__label")?.getBoundingClientRect();
      return tag && label ? label.left - tag.right : null;
    });
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(32);
    // Open: six entries in order with a checkbox each, no All entry, and no counts before a search.
    await page.keyboard.press("Enter");
    expect(await names()).toEqual(all);
    // All six show at once: the menu does not scroll.
    expect(
      await panel
        .locator(".search-types [role=listbox]")
        .evaluate((menu) => menu.scrollHeight <= menu.clientHeight),
    ).toBe(true);
    await expect(options.locator("input[type=checkbox]")).toHaveCount(6);
    expect(await options.allInnerTexts()).toEqual(all);
    expect(await checked()).toEqual(all.slice(0, 5));
    // Arrow keys move between entries; Space and Enter check and uncheck the one they are on.
    expect(await active()).toBe("Conversations");
    await page.keyboard.press("ArrowDown");
    expect(await active()).toBe("Memories");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    expect(await active()).toBe("Memories");
    await page.keyboard.press("Space");
    await expect.poll(checked).toEqual(["Conversations", "Files", "Help", "Projects"]);
    await expect(selectedCount).toHaveText("4");
    await page.keyboard.press("Enter");
    await expect.poll(checked).toEqual(all.slice(0, 5));
    // Checking and unchecking leaves the menu open.
    await expect(types).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(types).toBeFocused();

    // A search: disabled while it runs, then every entry shows and names its count.
    const operations: string[] = [];
    page.on("request", (request) => {
      if (!request.url().endsWith("/api/operation") || request.method() !== "POST") return;
      const operation = request.postDataJSON()?.operation;
      if (typeof operation === "string" && operation.startsWith("project-search"))
        operations.push(operation);
    });
    const sent = (operation: string) => operations.filter((one) => one === operation).length;
    await query.fill("cedar");
    await query.press("Enter");
    const list = panel.getByRole("list", { name: "Search results" });
    const rows = list.getByRole("listitem");
    const total = panel.locator(".search-stats [role=status]");
    await expect(rows.first()).toBeVisible();
    await expect(types).toBeEnabled();
    await expect(selectedCount).toHaveText("5");
    await types.click();
    await expect(options).toHaveCount(6);
    const counted = await names();
    expect(counted.map((name) => name?.replace(/, \d+ results?$/, ""))).toEqual(all);
    for (const name of counted) expect(name).toMatch(/^[A-Z][a-z]+, \d+ results?$/);
    const count = (label: string) =>
      Number(counted.find((name) => name?.startsWith(`${label}, `))?.match(/, (\d+) /)?.[1]);
    // File matches are bounded per project: ten from each of the six, more than one page.
    expect(count("Files")).toBe(60);
    expect(count("Projects")).toBe(1);
    expect(count("Memories")).toBe(0);
    // The visible entry shows the same count after the label.
    await expect(options.nth(4)).toHaveText(/^Projects\s*1$/);
    // One list of the selected types together, each row naming its type; the count line is the
    // number of rows in them.
    const shown = count("Conversations") + count("Files") + count("Help") + count("Projects");
    await expect(total).toHaveText(`${shown} results`);
    await expect(panel.locator("#search-results")).toHaveCount(1);
    await expect(list.locator(".search-result-source").filter({ hasText: /^Project/ })).toHaveCount(
      1,
    );
    await expect(
      list.locator(".search-result-source").filter({ hasText: /^File/ }),
    ).not.toHaveCount(0);

    // More results continues the same selection and order, repeats no row and keeps the total.
    // Each row is read as its type line and its title.
    const more = panel.getByRole("button", { name: "More results", exact: true });
    const read = () =>
      rows.evaluateAll((all) =>
        all.map((row) => ({
          source: row.querySelector(".search-result-source")?.textContent ?? "",
          title: row.querySelector(".search-result-title")?.textContent ?? "",
        })),
      );
    const loadRest = async (expected: number, kinds: string[]) => {
      expect(expected).toBeGreaterThan(50);
      await expect(rows).toHaveCount(50);
      await expect(more).toBeVisible();
      const first = await read();
      const pagesSent = sent("project-search-page");
      await more.click();
      await expect(rows).toHaveCount(expected);
      const both = await read();
      // The first page stays as it was, in its order, and the next rows follow it.
      expect(both.slice(0, 50)).toEqual(first);
      const keys = both.map((row) => `${row.source}\n${row.title}`);
      expect(new Set(keys).size).toBe(keys.length);
      // Every row is of a selected type, and each of these types has rows.
      const kind = (row: { source: string }) => row.source.split(" › ")[0];
      expect([...new Set(both.map(kind))].sort()).toEqual([...kinds].sort());
      expect(new Set(both.slice(50).map(kind)).size).toBeGreaterThan(0);
      await expect(total).toHaveText(`${expected} results`);
      // One page was read and the search did not run again; nothing is left to load.
      expect(sent("project-search-page")).toBe(pagesSent + 1);
      expect(sent("project-search")).toBe(1);
      await expect(more).toHaveCount(0);
      return both;
    };
    // Projects and Files together: 61 rows of two types in one list, over two pages.
    await page.keyboard.press("Escape");
    await expect(types).toHaveAttribute("aria-expanded", "false");
    const together = await loadRest(shown, ["File", "Project"]);
    await types.click();
    await expect(options).toHaveCount(6);

    // Unchecking a type reads the submitted search again (it is not run again), leaves the menu
    // open and starts the list at the top.
    const content = panel.locator(".search-content");
    await content.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    expect(await content.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    const pagesBefore = sent("project-search-page");
    await options.nth(4).click();
    await expect(total).toHaveText(`${shown - 1} results`);
    await expect(types).toHaveAttribute("aria-expanded", "true");
    await expect(types).toBeEnabled();
    expect(await content.evaluate((element) => element.scrollTop)).toBe(0);
    expect(sent("project-search")).toBe(1);
    expect(sent("project-search-page")).toBe(pagesBefore + 1);
    await expect(list.locator(".search-result-source").filter({ hasText: /^Project/ })).toHaveCount(
      0,
    );
    await expect(selectedCount).toHaveText("4");

    // With Projects off, More results gives the same file rows in the same order, without the
    // project's row.
    await page.keyboard.press("Escape");
    await expect(types).toHaveAttribute("aria-expanded", "false");
    const filesOnly = await loadRest(shown - 1, ["File"]);
    expect(filesOnly).toEqual(together.filter((row) => !row.source.startsWith("Project")));

    // The count tag's clear button unchecks everything: no rows, one message, no error, and no
    // request for the empty selection.
    const pagesCleared = sent("project-search-page");
    await panel.getByRole("button", { name: "Clear selected items", exact: true }).click();
    await expect(
      panel.getByText("Select at least one result type.", { exact: true }),
    ).toBeVisible();
    await expect(list).toHaveCount(0);
    // Closed with nothing selected, the control still shows a count, 0, and says so in its name.
    await expect(types).toHaveAttribute("aria-expanded", "false");
    await expect(selectedCount).toHaveText("0");
    await expect(types).toContainText("Result type");
    await expect(types).toHaveAccessibleName("Result type Total items selected: 0");
    await expect(panel.getByRole("button", { name: /^Clear selected/ })).toHaveCount(0);
    await expect(panel.getByRole("alert")).toHaveCount(0);
    await expect(panel.locator(".transcript-errors")).toHaveCount(0);
    expect(sent("project-search-page")).toBe(pagesCleared);

    // Only a type with no matches, while other types have some.
    await types.click();
    await options.nth(1).click();
    await expect(
      panel.getByText("No matches in the selected types. Try another type.", { exact: true }),
    ).toBeVisible();
    await expect(selectedCount).toHaveText("1");
    // With Files as well, its rows are back without another search.
    await options.nth(2).click();
    await expect(total).toHaveText(`${count("Files")} results`);
    expect(sent("project-search")).toBe(1);
    expect(await checked()).toEqual([
      expect.stringMatching(/^Memories, /),
      expect.stringMatching(/^Files, /),
    ]);
    await page.screenshot({ path: test.info().outputPath("search-result-types-open.png") });
    await page.keyboard.press("Escape");

    // A new query keeps the selection and applies it to the new results.
    await query.fill("unmatched446247ceacd");
    await query.press("Enter");
    await expect(
      panel.getByText("Nothing matches “unmatched446247ceacd”. Try fewer or different words."),
    ).toBeVisible();
    await expect(selectedCount).toHaveText("2");
    expect(sent("project-search")).toBe(2);
    await types.click();
    expect(await checked()).toEqual(["Memories, 0 results", "Files, 0 results"]);
    await page.screenshot({ path: test.info().outputPath("search-result-types-empty.png") });
    await page.keyboard.press("Escape");

    // The count going to zero and back never resizes or moves the control or its trigger, at the
    // narrowest sidebar in the light theme and the widest in the dark one, with the menu closed or
    // open: the 0 stands where Carbon's count stands, and looks like it.
    const look = () =>
      panel.locator(".search-types").evaluate((column) => {
        const box = (element: Element | null) => {
          const rect = element?.getBoundingClientRect();
          return rect ? [rect.x, rect.y, rect.width, rect.height].map(Math.round).join(" ") : null;
        };
        const tag = column.querySelector(".cds--tag");
        return {
          column: box(column),
          control: box(column.querySelector(".cds--multi-select")),
          // The trigger itself, and inside the control the count, the label and the arrow.
          trigger: box(column.querySelector("[role=combobox]")),
          count: box(tag),
          label: box(column.querySelector(".cds--list-box__label")),
          arrow: box(column.querySelector(".cds--list-box__menu-icon")),
          // The count's look: its fill, its text color, its corners and its type size.
          paint: ["background-color", "color", "border-radius", "font-size"]
            .map((property) => (tag ? getComputedStyle(tag).getPropertyValue(property) : ""))
            .join(", "),
        };
      });
    const clear = panel.getByRole("button", { name: /^Clear selected/ });
    const handle = page.getByRole("separator", { name: "Resize sidebar", exact: true });
    const widths: string[] = [];
    const paints: string[] = [];
    for (const [key, colorScheme] of [
      ["Home", "light"],
      ["End", "dark"],
    ] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
      await handle.press(key);
      await expect(selectedCount).toHaveText("2");
      const some = await look();
      for (const [part, value] of Object.entries(some))
        if (part !== "paint") expect(value).toMatch(/^\d+ \d+ \d+ \d+$/);
      paints.push(some.paint);
      widths.push(some.trigger ?? "");
      // The same with focus on the trigger, as Escape leaves it.
      await types.focus();
      const focused = await look();
      // The count tag's clear button, menu closed.
      await clear.click();
      await expect(selectedCount).toHaveText("0");
      await expect(types).toHaveAttribute("aria-expanded", "false");
      await expect(clear).toHaveCount(0);
      expect(await look()).toEqual(some);
      await page.screenshot({
        path: test.info().outputPath(`search-result-types-none-${key.toLowerCase()}.png`),
      });
      // Back to one type, then unchecking that last one, menu open and then closed.
      await types.click();
      await options.nth(1).click();
      await expect(selectedCount).toHaveText("1");
      expect(await look()).toEqual(some);
      await options.nth(1).click();
      await expect(selectedCount).toHaveText("0");
      await expect(types).toHaveAttribute("aria-expanded", "true");
      expect(await look()).toEqual(some);
      await page.keyboard.press("Escape");
      await expect(types).toHaveAttribute("aria-expanded", "false");
      await expect(selectedCount).toHaveText("0");
      await expect(types).toHaveAccessibleName("Result type Total items selected: 0");
      await expect(types).toBeFocused();
      expect(await look()).toEqual(focused);
      // Tab stops on the trigger alone: the 0 is not a control.
      expect(
        await panel
          .locator(".search-types")
          .evaluate((column) =>
            Array.from(
              column.querySelectorAll("button, input, a[href], [role=button], [tabindex]"),
            ).map(
              (element) => `${element.getAttribute("role")} ${(element as HTMLElement).tabIndex}`,
            ),
          ),
      ).toEqual(["combobox 0"]);
      // Two types again for the next width.
      await types.click();
      await options.nth(1).click();
      await options.nth(2).click();
      await page.keyboard.press("Escape");
    }
    // The two widths and the two themes differ, so the checks above ran on two different looks.
    expect(new Set(widths).size).toBe(2);
    expect(new Set(paints).size).toBe(2);
  } finally {
    await fixture.close();
  }
});

test("browser: in a short window every Result type entry can be reached and seen, by keyboard and pointer", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const project = "cedar-short";
    const path = join(fixture.directory, project);
    await mkdir(path);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: path });
    await writeFile(join(path, "note.md"), "# Cedar\n");
    execFileSync("git", ["add", "."], { cwd: path });
    commitFixture(path);
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    await openProject(page, fixture.directory, project);
    // At 640px all six entries show. Without a cap the menu ends 400px down whatever the height,
    // and here the view ends at 328px: Projects is cut and Thinking hidden.
    await page.setViewportSize({ width: 1280, height: 360 });
    await openSearch(page);
    const panel = page.locator("#search-view");
    const types = panel.getByRole("combobox", { name: /^Result type/ });
    const menu = panel.locator(".search-types [role=listbox]");
    const options = panel.locator(".search-types").getByRole("option");
    const all = ["Conversations", "Memories", "Files", "Help", "Projects", "Thinking"];
    const control = panel.locator(".search-types");
    const closed = await control.boundingBox();
    /**
     * How much of the entry shows: the part of its box inside the window and inside every
     * ancestor that clips (the menu, the view and the sidebar). 1 is the whole entry.
     */
    const shown = (entry: Locator) =>
      entry.evaluate((element) => {
        const box = element.getBoundingClientRect();
        let top = Math.max(box.top, 0);
        let bottom = Math.min(box.bottom, window.innerHeight);
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
          if (getComputedStyle(parent).overflowY === "visible") continue;
          const clip = parent.getBoundingClientRect();
          top = Math.max(top, clip.top);
          bottom = Math.min(bottom, clip.bottom);
        }
        return Math.max(0, bottom - top) / box.height;
      });
    const checked = (name: string) =>
      options.filter({ hasText: name }).first().getAttribute("aria-selected");
    // Nothing but the menu may scroll to bring an entry into view.
    const stillScrolls = () =>
      panel.evaluate((view) => {
        const moved: string[] = [];
        for (let parent: Element | null = view; parent; parent = parent.parentElement)
          if (parent.scrollTop) moved.push(parent.className);
        return moved;
      });

    // Keyboard: Arrow Down brings each entry into view, and Space toggles it.
    await types.focus();
    await page.keyboard.press("ArrowDown");
    await expect(options).toHaveCount(6);
    for (const [index, name] of all.entries()) {
      if (index) await page.keyboard.press("ArrowDown");
      const entry = options.nth(index);
      await expect(entry).toHaveAttribute("aria-label", name);
      expect(await types.getAttribute("aria-activedescendant")).toBe(
        await entry.getAttribute("id"),
      );
      await expect.poll(() => shown(entry), { message: `${name} shows whole` }).toBe(1);
      const before = await checked(name);
      await page.keyboard.press("Space");
      await expect.poll(() => checked(name)).not.toBe(before);
      await page.keyboard.press("Space");
      await expect.poll(() => checked(name)).toBe(before);
    }
    expect(await stillScrolls()).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(types).toHaveAttribute("aria-expanded", "false");

    // Pointer: the menu scrolls under the wheel, and each entry is clicked where it shows.
    await types.click();
    await expect(options).toHaveCount(6);
    for (const name of all) {
      const entry = options.filter({ hasText: name }).first();
      while ((await shown(entry)) < 1) {
        const scrolled = await menu.evaluate((list) => list.scrollTop);
        const area = await menu.boundingBox();
        if (!area) throw new Error("The menu has no box");
        await page.mouse.move(area.x + area.width / 2, area.y + Math.min(area.height, 40) / 2);
        await page.mouse.wheel(0, 40);
        await expect
          .poll(() => menu.evaluate((list) => list.scrollTop), {
            message: `${name} is cut off and the menu does not scroll`,
          })
          .toBeGreaterThan(scrolled);
      }
      const box = await entry.boundingBox();
      if (!box) throw new Error(`${name} has no box`);
      const before = await checked(name);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect.poll(() => checked(name)).not.toBe(before);
    }
    await expect(types).toHaveAttribute("aria-expanded", "true");
    expect(await stillScrolls()).toEqual([]);
    await page.keyboard.press("Escape");
    // The closed control keeps its box.
    expect(await control.boundingBox()).toEqual(closed);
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
    const composer = chat.getByRole("textbox", { name: "Message" });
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

test("browser: live slash commands in project and worker chats", async ({ browser }) => {
  const fixture = await browserApp(browser, ["--relay", "--session-info", "--slash-commands"]);
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    const folder = "slash-example";
    const repo = join(fixture.directory, folder);
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    await writeFile(join(repo, "notes.txt"), "notes");
    execFileSync("git", ["add", "."], { cwd: repo });
    commitFixture(repo);
    await openProject(page, fixture.directory, folder);
    await newProjectSession(page, folder);
    const chat = page.locator(".orchestration-chat-page:visible");
    const composer = chat.getByRole("textbox", { name: "Message" });
    await composer.fill(
      "Relay target: " +
        JSON.stringify({
          label: "Example worker",
          prompt: JSON.stringify([{ message: "Ready for changes." }]),
        }),
    );
    await composer.press("Enter");
    await expect(chat.getByText(/^Dispatched /)).toBeVisible();
    const checkPicker = async (surface: Locator, name: string) => {
      const field = surface.getByRole("textbox", { name: "Message" });
      await field.fill("/");
      const options = surface.getByRole("listbox", { name: "Commands" }).getByRole("option");
      await expect(options).toHaveCount(2);
      await expect(options.first()).toHaveAccessibleName("/changes List local changes");
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
        await page.screenshot({ path: test.info().outputPath(name + "-" + colorScheme + ".png") });
      }
      await field.press("Tab");
      await expect(field).toHaveValue("/changes ");
      await expect(field).toHaveAccessibleDescription("file or folder");
      await field.pressSequentially("notes.txt");
      await field.press("Enter");
      await expect(surface.getByRole("article", { name: "Assistant" }).last()).toContainText(
        "Command received for notes.txt",
      );
    };
    await checkPicker(chat, "project");
    await openSubagentFromSidecar(page, "Example worker");
    const worker = page.locator(".worker-chat-page:visible");
    await expect(worker.getByRole("article", { name: "Assistant" }).last()).toContainText(
      "Ready for changes.",
    );
    await checkPicker(worker, "worker");
  } finally {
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
    const composer = chat.getByRole("textbox", { name: "Message" });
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
      await showExplorer(page);
      await expect(tree.getByRole("treeitem", { name: `${shown}-notes.txt` })).toBeVisible();
      await expect(tree.getByRole("treeitem", { name: `${hidden}-notes.txt` })).toHaveCount(0);
      // Back to the chat, whose composer the rest of the journey types into.
      await showChat(page);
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
    // Open alpha's worker from alpha's Sidecar Subagents tab.
    await select("alpha");
    await openSubagentFromSidecar(page, "Alpha worker");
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

test("browser: GitHub page offers only GitHub sign-in while not connected", async ({ browser }) => {
  // An empty in-memory keychain: nothing is signed in, and the real keychain is never read.
  const fixture = await browserApp(
    browser,
    undefined,
    undefined,
    undefined,
    undefined,
    {},
    {
      credentials: fakeKeychain().port,
    },
  );
  try {
    const { page } = await fixture.open();
    await onboard(page);
    await openSettingsPage(page, "GitHub");
    const github = page.getByRole("main", { name: "GitHub", exact: true });
    await expect(
      github.getByRole("button", { name: "Sign In with GitHub", exact: true }),
    ).toBeVisible();
    // No token is ever typed into the page.
    await expect(github.getByRole("form")).toHaveCount(0);
    await expect(github.locator('input[type="password"]')).toHaveCount(0);
    // Nothing to refresh or remove, and no repository data, before a sign-in is stored.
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
  // The sign-in is synthetic and sits in an in-memory keychain, so the real one is never touched;
  // the keychain and the GitHub network are the only replaced boundaries (TEST-1.1.1).
  const token = syntheticSecret("github", "app", "browser", "fixture");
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
    {},
    { githubFetch: github.network, credentials: signedInKeychain(token).port },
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
    await expect(main.getByText("Saved in the system keychain", { exact: true })).toBeVisible();
    await expect(page.getByText("Last checked:")).toBeVisible();
    // The sign-in can only be removed: no token is ever typed into the page.
    await expect(page.getByRole("button", { name: "Actions", exact: true })).toHaveCount(1);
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
    // Read-only requests to api.github.com, and the token only there.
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
    config.agents.kiro = config.agents.claude;
    await writeFile(configPath, JSON.stringify(config));
    await fixture.restart();
    const { page } = await fixture.open();
    await onboard(page);
    await openSettings(page);
    const list = page.locator('#navigation-sidebar nav[aria-label="Settings"]');
    for (const name of ["GitHub", "MCP Servers", "Providers"])
      await expect(list.getByRole("button", { name: `Open ${name}`, exact: true })).toBeVisible();
    await list.getByRole("button", { name: "Open Providers", exact: true }).click();
    const providers = page.getByRole("main", { name: "Providers", exact: true });
    const names = providers.getByRole("heading", { level: 2 });
    await expect(names).toHaveText(["Claude (Primary)"]);
    const wizard = page.locator(".agent-setup-dialog");
    for (const name of ["Droid", "Kiro"]) {
      await page
        .locator("#panel-providers")
        .getByRole("button", { name: "Add Provider", exact: true })
        .click();
      await wizard.getByRole("button", { name, exact: true }).click();
      await expect(wizard.getByRole("status")).toHaveText(`${name} connected`);
      await wizard.getByRole("button", { name: "Close provider setup" }).click();
    }
    await expect(names).toHaveText(["Claude (Primary)", "Droid", "Kiro"]);
    await expect(providers.locator(".provider-position")).toHaveText(["1.", "2.", "3."]);
    await expect(providers.getByRole("button", { name: "Move Claude up" })).toBeDisabled();
    await expect(providers.getByRole("button", { name: "Move Kiro down" })).toBeDisabled();
    // Move up keeps focus on the moved row's button and announces the new position.
    const kiroUp = providers.getByRole("button", { name: "Move Kiro up" });
    await kiroUp.click();
    await expect(names).toHaveText(["Claude (Primary)", "Kiro", "Droid"]);
    await expect(kiroUp).toBeFocused();
    await expect(providers.getByRole("status")).toHaveText("Kiro moved to position 2 of 3.");
    // Alt+ArrowUp on a focused row moves it; reaching position 1 makes it the primary.
    const droidHandle = providers.getByRole("button", { name: /^Reorder Droid/ });
    await droidHandle.focus();
    await page.keyboard.press("Alt+ArrowUp");
    await expect(names).toHaveText(["Claude (Primary)", "Droid", "Kiro"]);
    await expect(providers.getByRole("button", { name: /^Reorder Droid/ })).toBeFocused();
    // Dragging a row onto position 1 makes it the primary.
    await providers
      .getByRole("button", { name: /^Reorder Kiro/ })
      .dragTo(providers.locator('[data-provider="claude"]'));
    await expect(names).toHaveText(["Kiro (Primary)", "Claude", "Droid"]);
    await providers.getByRole("button", { name: "More actions for Droid" }).click();
    await page.getByRole("menuitem", { name: "Set as Primary" }).click();
    await expect(names).toHaveText(["Droid (Primary)", "Kiro", "Claude"]);
    await providers.getByRole("button", { name: "More actions for Claude" }).click();
    await page.getByRole("menuitem", { name: "Disconnect" }).click();
    const disconnectModal = page.getByRole("dialog", { name: "Disconnect Claude?" });
    await expect(disconnectModal).toBeVisible();
    await disconnectModal.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(names).toHaveText(["Droid (Primary)", "Kiro"]);
    const saved = JSON.parse(
      await readFile(join(fixture.directory, "state/code60/desktop.json"), "utf8"),
    );
    expect(saved.agentSetup).toMatchObject({ primary: "droid", enabled: ["droid", "kiro"] });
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

    // Open project opens the Project Selector, whose New Project opens the folder tree.
    await search("Open project");
    await palette.getByRole("option", { name: /^Open project(?!:)/ }).click();
    const selector = page.getByRole("dialog", { name: "Projects", exact: true });
    await selector.getByRole("button", { name: "New Project", exact: true }).click();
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

    // Forget asks first, as the New chat dialog does, and Cancel keeps the project.
    await search("Forget project");
    await palette.getByRole("option", { name: /^Forget project: second-project/ }).click();
    const forget = page.getByRole("dialog", { name: "Forget second-project?", exact: true });
    await forget.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(forget).toHaveCount(0);
    expect(await recentCount()).toBe(2);
    expect(await openPaths()).toContain(second);

    // Confirming forgets the loaded project: it unloads and leaves the list, its folder untouched.
    await search("Forget project");
    await palette.getByRole("option", { name: /^Forget project: second-project/ }).click();
    await forget.getByRole("button", { name: "Forget project", exact: true }).click();
    await expect(page.getByText("Forgot second-project.", { exact: true })).toBeVisible();
    await expect.poll(recentCount).toBe(1);
    await expect.poll(openPaths).not.toContain(second);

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
    const input = chat.getByRole("textbox", { name: "Message" });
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
    const promptFrame = chat.getByRole("region", { name: "Chat composer" });
    const restingShadow = await promptFrame.evaluate((el) => getComputedStyle(el).boxShadow);
    expect(restingShadow).not.toBe("none");
    await input.click();
    await expect(promptFrame).toHaveCSS("border-radius", "3px");
    await expect(promptFrame).toHaveCSS("outline-style", "none");
    await expect(promptFrame).toHaveCSS("box-shadow", restingShadow);
    await input.click();
    await input.pressSequentially("$review-fix");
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
      // A very narrow window lays the sidebar over the chat; put it away to reach the chat.
      await closeNavigationOverlay(page);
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
      const newTab = page.getByRole("button", { name: "New tab", exact: true });
      const assertChatEdges = () =>
        expect
          .poll(() =>
            surface.evaluate((element) => {
              const box = element.getBoundingClientRect();
              const column = document.querySelector(".app-workspace")!.getBoundingClientRect();
              const header = document.querySelector(".product-header")!.getBoundingClientRect();
              // The sidebar sits beside the chat; a very narrow window lays it over the page.
              const sidebar = document.getElementById("navigation-sidebar");
              const beside =
                sidebar && !sidebar.hidden && getComputedStyle(sidebar).position !== "fixed"
                  ? sidebar.getBoundingClientRect()
                  : undefined;
              // The chat body may scroll and keep its scrollbar's space free, so its contents
              // end where that space starts.
              const body = document.querySelector<HTMLElement>(".chat-workspace-body");
              const gutter = body ? body.offsetWidth - body.clientWidth : 0;
              const activityBar = document.getElementById("activity-bar")?.getBoundingClientRect();
              const left =
                beside && beside.width > 0
                  ? beside.right
                  : Math.max(column.left, activityBar?.right ?? 0);
              // The tab strip is the work area's first row and the chat's header the second;
              // the chat starts right under them, and ends at the Chat Sidecar when side-by-side.
              const strip = document
                .querySelector(".chat-conversations .chat-tab-strip")
                ?.getBoundingClientRect();
              const views = document.querySelector(".chat-view-header")?.getBoundingClientRect();
              const top = header.bottom + (strip?.height ?? 0) + (views?.height ?? 0);
              const sidecar = document.getElementById("chat-sidecar");
              const rightEdge =
                sidecar && !sidecar.hidden && getComputedStyle(sidecar).position !== "absolute"
                  ? sidecar.getBoundingClientRect().left
                  : window.innerWidth;
              const right = rightEdge - gutter;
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
        // A new tab takes the chat's place at every width, and closing it brings the chat back.
        await newTab.click();
        await expect(page.locator(".file-panel:visible")).toBeInViewport();
        await expect(input).toBeHidden();
        await page.screenshot({
          animations: "disabled",
          path: test.info().outputPath(`carbon-chat-${name}-document.png`),
        });
        await page.getByRole("button", { name: "Close New tab", exact: true }).click();
        await expect(input).toBeVisible();
        await assertChatEdges();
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
    const input = chat.getByRole("textbox", { name: "Message" });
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
    await input.pressSequentially("/review-fix");
    await expect(chat.getByRole("option").filter({ hasText: "review-fixture" })).toBeHidden();
    await input.press("Enter");
    await expect(chat.getByRole("alert")).toContainText("Fixture send recorded");
    expect(sends).toHaveLength(1);
    expect(sends[0]?.text).toBe("/review-fix");
    expect(sends[0]?.command).toBeUndefined();
    sends.length = 0;
    for (const pick of ["Enter", "Tab", "hover"] as const) {
      await input.click();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
      await input.pressSequentially("$review-fix");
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
    const parentInput = relay.getByRole("textbox", { name: "Message" });
    await parentInput.fill(request);
    await parentInput.press("Enter");
    await openSubagentFromSidecar(page, "Permission worker");
    const worker = page.locator(".worker-chat-page:visible");
    const allow = worker.getByRole("button", { name: "Allow once", exact: true });
    await expect(allow).toBeVisible();
    const waiting = worker.locator('.worker-chat-subtitle[data-status="waiting"]');
    await expect(waiting).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    // The worker shows the same single live status as every chat: last row, after approvals.
    const workerStatus = worker.locator(".chat-status");
    await expect(workerStatus).toHaveCount(1);
    await expect(workerStatus.locator(".wheel-spinner")).toHaveCount(0);
    await expect(workerStatus.locator(".chat-status-label")).toHaveAttribute(
      "data-spotlight",
      "own",
    );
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

test("browser: keyboard focus draws one thin line; Carbon rings and pointer focus borders stay off", async ({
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

    // Light body ink, Dark body ink, and the label color used on filled controls.
    const focusLineColors = ["rgb(57, 57, 57)", "rgb(208, 208, 208)", "rgb(244, 244, 244)"];
    const invisible = (outline: {
      outlineStyle: string;
      outlineWidth: string;
      outlineColor: string;
    }) =>
      outline.outlineStyle === "none" ||
      outline.outlineWidth === "0px" ||
      outline.outlineColor === "rgba(0, 0, 0, 0)";
    /**
     * Carbon's inset rings never show. Focus that came from the keyboard, or that sits in a field
     * that takes typing, settles on the 1px line; any other focus shows no outline at all.
     * `keyboard` states which of the two the control must be in.
     */
    const expectFocus = async (label: string, keyboard?: boolean) => {
      const samples = await page.evaluate(
        () =>
          new Promise<
            {
              frame: number;
              tag: string;
              className: string;
              focusVisible: boolean;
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
              focusVisible: boolean;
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
                  focusVisible: active.matches(":focus-visible"),
                  outlineStyle: style.outlineStyle,
                  outlineWidth: style.outlineWidth,
                  outlineColor: style.outlineColor,
                  boxShadow: style.boxShadow,
                });
              }
              frame += 1;
              if (frame < 12) requestAnimationFrame(capture);
              else resolve(results);
            };
            capture();
          }),
      );
      expect(samples.length, `${label}: expected an active element`).toBeGreaterThan(0);
      for (const state of samples) {
        expect(state.boxShadow, `${label} frame ${state.frame} box-shadow`).not.toMatch(
          /inset 0px 0px 0px [12]px/,
        );
      }
      // Carbon fades an outline in over 70ms, so the last frame is the settled one.
      const settled = samples[samples.length - 1];
      if (!settled) return;
      const detail = `${label}: ${JSON.stringify(settled)}`;
      if (keyboard !== undefined) expect(settled.focusVisible, detail).toBe(keyboard);
      if (settled.focusVisible) {
        expect(settled.outlineStyle, detail).toBe("solid");
        expect(settled.outlineWidth, detail).toBe("1px");
        expect(focusLineColors, detail).toContain(settled.outlineColor);
      } else {
        for (const state of samples) {
          expect(invisible(state), `${label} frame ${state.frame}: ${JSON.stringify(state)}`).toBe(
            true,
          );
        }
      }
    };

    const verifySurface = async (scheme: "light" | "dark") => {
      const projectsIcon = page.locator("#tab-projects");
      await projectsIcon.click();
      await expectFocus(`${scheme} header Projects icon (click)`, false);
      await projectsIcon.focus();
      await expectFocus(`${scheme} header Projects icon (focus)`);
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
      await expectFocus(`${scheme} Theme select`);

      const signalsSwitch = appearancePanel.getByRole("switch", { name: "Signal colors" });
      await signalsSwitch.focus();
      await signalsSwitch.press("Space");
      // A switch hides the button that takes focus, so its line is drawn around the visible track.
      await expect
        .poll(() =>
          signalsSwitch.evaluate((button) => {
            const track = button.parentElement?.querySelector(".cds--toggle__switch");
            if (!track) return "no track";
            const after = getComputedStyle(track, "::after");
            return `${after.outlineStyle} ${after.outlineWidth} ${after.outlineColor}`;
          }),
        )
        .toBe(`solid 1px ${scheme === "light" ? "rgb(57, 57, 57)" : "rgb(208, 208, 208)"}`);
      await signalsSwitch.press("Space");

      const headerBrand = page.getByRole("link", { name: "Code60", exact: true });
      await headerBrand.focus();
      await expectFocus(`${scheme} header brand link`, true);

      // A segmented option is built on a radio button, which hides its input. Keyboard focus
      // draws the one line around the whole option and none around the radio mark inside it.
      await openSettingsPage(page, "Table Defaults");
      const density = page.getByRole("radiogroup", { name: "Row density", exact: true });
      await density.locator("input:checked").focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      const focusColor = scheme === "light" ? "rgb(57, 57, 57)" : "rgb(208, 208, 208)";
      await expect
        .poll(() =>
          density.locator("input:checked").evaluate((input) => {
            const read = (el: Element | null | undefined) => {
              if (!el) return "missing";
              const style = getComputedStyle(el);
              return `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`;
            };
            return {
              keyboard: input.matches(":focus-visible"),
              option: read(input.closest(".segmented-option")),
              mark: getComputedStyle(
                input.nextElementSibling?.querySelector(".cds--radio-button__appearance") ?? input,
              ).outlineStyle,
            };
          }),
        )
        .toEqual({ keyboard: true, option: `solid 1px ${focusColor}`, mark: "none" });

      const commandsButton = page.getByRole("button", { name: "Commands", exact: true });
      await commandsButton.click();
      const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
      await expect(palette).toBeVisible();
      const paletteInput = palette.getByRole("combobox");
      await paletteInput.fill("Focus highlight");
      await expect(palette.getByRole("option", { name: /Focus highlight/i })).toHaveCount(0);
      await expectFocus(`${scheme} command palette input`, true);
      await page.keyboard.press("Escape");
      await expect(palette).toBeHidden();

      const workspaceButton = page.getByRole("button", { name: "Workspace", exact: true });
      await workspaceButton.click();
      const workspaceDialog = page.getByRole("dialog", { name: "Workspace", exact: true });
      await expect(workspaceDialog).toBeVisible();
      const closeModal = workspaceDialog.locator(".cds--modal-close");
      await closeModal.focus();
      await expectFocus(`${scheme} modal close button`);
      await page.keyboard.press("Escape");
      await expect(workspaceDialog).toBeHidden();

      await openChat(page);
      const chat = page.locator(".orchestration-chat-page:visible");
      const input = chat.getByRole("textbox", { name: "Message", exact: true });
      await input.click();
      await expectFocus(`${scheme} AI Chat composer input`, true);
      await input.fill("Focus check");
      const sendButton = chat.getByRole("button", { name: "Send", exact: true });
      await sendButton.focus();
      await expectFocus(`${scheme} AI Chat shadow Send button`);
      const modelButton = chat.getByRole("button", { name: "Model", exact: true });
      await modelButton.focus();
      await expectFocus(`${scheme} chat Model button`);
      const newTab = page.getByRole("button", { name: "New tab", exact: true });
      await newTab.focus();
      await expectFocus(`${scheme} New tab button`);
      await input.fill("");

      await page.keyboard.press("Tab");
      await expectFocus(`${scheme} keyboard Tab focus`, true);
    };

    await verifySurface("light");
    await verifySurface("dark");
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
    await expect(palette.getByText("No results")).toBeVisible();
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

    // Mod+K shows Ask: Relay's view in the Primary Sidebar beside the page, where only its
    // transcript scrolls. It moves focus there, opens no tab and sends nothing to Relay.
    const chatActions: string[] = [];
    const recordChatAction = (request: import("@playwright/test").Request) => {
      const body = request.postData() ?? "";
      if (request.url().includes("/api/operation") && body.includes("orchestration-chat"))
        chatActions.push(body);
    };
    page.on("request", recordChatAction);
    await commandsButton.focus();
    await page.keyboard.press("ControlOrMeta+KeyK");
    const ask = page.locator("#navigation-sidebar #relay-view");
    await expect(ask).toBeVisible();
    await expect(ask.locator(".relay-view-heading")).toHaveText("Relay");
    await expect(ask.getByRole("heading", { name: "Relay", exact: true })).toHaveCount(1);
    await expect(page.getByRole("complementary", { name: "Ask", exact: true })).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() =>
          document.getElementById("relay-view")?.contains(document.activeElement),
        ),
      )
      .toBe(true);
    // Escape inside the view is left to the page: the view stays, and so does focus.
    const focusedBefore = await page.evaluate(() =>
      document.activeElement?.getAttribute("aria-label"),
    );
    await page.keyboard.press("Escape");
    await expect(ask).toBeVisible();
    expect(
      await page.evaluate(() => ({
        inside: Boolean(document.getElementById("relay-view")?.contains(document.activeElement)),
        label: document.activeElement?.getAttribute("aria-label"),
      })),
    ).toEqual({ inside: true, label: focusedBefore });
    const sheet = await page.evaluate(() => {
      const view = document.getElementById("relay-view");
      const grid = document.querySelector<HTMLElement>(".product-page-grid");
      const transcript = view?.querySelector<HTMLElement>(".chat-transcript");
      return {
        viewOverflow: view ? getComputedStyle(view).overflowY : null,
        transcriptOverflow: transcript ? getComputedStyle(transcript).overflowY : null,
        viewRight: view?.getBoundingClientRect().right ?? Number.POSITIVE_INFINITY,
        gridLeft: grid?.getBoundingClientRect().left ?? 0,
      };
    });
    expect(sheet.viewOverflow).toBe("hidden");
    expect(sheet.transcriptOverflow).toBe("auto");
    expect(sheet.viewRight).toBeLessThanOrEqual(sheet.gridLeft + 1);
    // Another view replaces it; Escape is left to the page.
    await ask.getByRole("button", { name: "Open in Chats", exact: true }).click();
    await expect(ask).toBeHidden();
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

test("browser: top-level Chats button opens Relay with Carbon Chat History at the page's left edge, no Workflows row, and Custom Assistants in Chat History", async ({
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
    // There is no navigation column: the chat history is the left sidebar, with the backend and
    // service marks and the version at its foot. Projects shows its list from its Activity Bar icon.
    await expect(sidebar.locator("[role=tab]")).toHaveCount(0);
    await expect(sidebar.locator("[id^=nav-group-]")).toHaveCount(0);
    await expect(page.locator("#tab-chat, #tab-system")).toHaveCount(0);
    const projectsIcon = page.locator("#activity-bar #tab-projects");
    await expect(projectsIcon).toHaveAccessibleName("Projects");
    await expect(projectsIcon).toHaveAttribute("title", "Projects");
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

    // The removed Workflows and Factory pages have no row.
    await expect(sidebar.locator("#tab-workflows")).toHaveCount(0);
    await expect(sidebar.locator("#tab-factory")).toHaveCount(0);

    // The chat history footer offers only Select Project, with no "Projects" word beside it.
    const projectsBar = page.getByRole("region", { name: "Projects", exact: true });
    await expect(
      projectsBar.getByRole("button", { name: "Select Project", exact: true }),
    ).toBeVisible();
    await expect(projectsBar.getByText("Projects", { exact: true })).toHaveCount(0);
    // Custom Assistants has no row; its page id opens Chats at New Assistant in Chat History.
    await expect(sidebar.locator("#nav-group-Customize")).toHaveCount(0);
    await expect(sidebar.locator("#tab-custom-agents")).toHaveCount(0);
    await expect(sidebar.locator("#custom-agent-pages")).toHaveCount(0);
    // Hide sidebar puts the sidebar away.
    await page.locator("#navigation-dock-button").click();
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

    // Navigate away to the Inbox with the Projects list in the sidebar, then click Chats to open
    // Relay + Carbon Chat History.
    await openNavigation(page);
    await projectsIcon.click();
    await expect(page.locator('#navigation-sidebar [aria-label="Projects list"]')).toBeVisible();
    await page.getByRole("button", { name: /^Alerts/ }).click();
    await page.getByRole("button", { name: "View all", exact: true }).click();
    await expect(page.locator("#panel-inbox")).toBeVisible();

    await openChat(page);
    await expect(page.locator("#panel-chat")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Relay", exact: true })).toBeVisible();

    // The app header places the backend and service status dots to the right of the upper-left
    // icons (auto-approve lives in Settings now), and the provider logo sits to the left of Model
    // inside the chat box.
    await openNavigation(page);
    await expect(
      page.locator(".product-header .product-navigation-status .backend-status"),
    ).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "auto-approve", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Code60 auto-approval" })).toHaveCount(0);
    const composerLayout = await page.evaluate(() => {
      const header = document.querySelector(".product-header")?.getBoundingClientRect();
      const history = document
        .querySelector(".product-header .sidebar-history")
        ?.getBoundingClientRect();
      const status = document
        .querySelector(".product-header .product-navigation-status")
        ?.getBoundingClientRect();
      const counts = document
        .querySelector(".product-header .header-counts")
        ?.getBoundingClientRect();
      const controls = document.querySelector(
        ".orchestration-chat-page:not([hidden]) .chat-prompt-controls",
      );
      const logo = controls?.querySelector(".composer-harness")?.getBoundingClientRect();
      const model = controls?.querySelector(".composer-model")?.getBoundingClientRect();
      return header && history && status && counts && logo && model
        ? {
            statusInUpperLeftHeader:
              status.top >= header.top - 1 &&
              status.bottom <= header.bottom + 1 &&
              status.left >= history.right - 1 &&
              status.right <= counts.left + 1,
            logoLeftOfModel: logo.right <= model.left + 2,
          }
        : null;
    });
    expect(composerLayout?.statusInUpperLeftHeader).toBe(true);
    expect(composerLayout?.logoLeftOfModel).toBe(true);

    // The activity bar starts at the window's left edge, followed by the sidebar and conversation.
    await expect(sidebar).toBeVisible();
    const layout = await page.evaluate(() => {
      const activityBar = document.getElementById("activity-bar")?.getBoundingClientRect();
      const history = document.querySelector("cds-aichat-history-shell")?.getBoundingClientRect();
      const conv = document.querySelector(".chat-conversations")?.getBoundingClientRect();
      return activityBar && history && conv
        ? {
            activityBarAtWindowStart: activityBar.left <= 2,
            historyBesideActivityBar: Math.abs(history.left - activityBar.right) <= 2,
            convRightOfHistory: conv.left >= history.right - 2,
            historyWidth: history.width,
          }
        : null;
    });
    expect(layout?.activityBarAtWindowStart).toBe(true);
    expect(layout?.historyBesideActivityBar).toBe(true);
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
    // The chat's origami handle icon replaces the provider mark before its label, with the handle as a tooltip.
    await expect(projectChatItem).toHaveAttribute("data-handle-icon", "");
    await expect(projectChatItem).toHaveAttribute("data-tooltip", /^[a-z]+-[a-z-]+(?:-\d+)?$/);
    await expect(projectChatItem).not.toHaveAttribute("data-agent", /\S/);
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
      name: "Message",
      exact: true,
    });
    await expect(promptInput).toBeEditable();
    const replyGate = join(fixture.directory, "history-working-gate");
    await promptInput.fill(
      JSON.stringify([{ waitForFile: replyGate }, { message: "Hello from assistant" }]),
    );
    await promptInput.press("Enter");
    // While Chat 1 takes its turn, its history row's name carries the spotlight. Nothing is
    // drawn beside it, and neither the mark nor the name moves when it starts or ends.
    const workingRow = page.locator("cds-aichat-history-shell [data-spotlight-host]");
    await expect(workingRow).toHaveCount(1);
    await expect(workingRow).toHaveAttribute("data-spotlight-host", "own");
    const workingMetrics = await workingRow.evaluate((item) => {
      const name = item.shadowRoot?.querySelector('[part="name"]');
      if (!name) return null;
      const nameStyle = getComputedStyle(name);
      return {
        animation: nameStyle.animationName,
        clip: nameStyle.backgroundClip,
        after: getComputedStyle(name, "::after").content,
        beforeLeft: Number.parseFloat(getComputedStyle(name, "::before").left),
        paddingLeft: Number.parseFloat(nameStyle.paddingLeft),
      };
    });
    expect(workingMetrics).toMatchObject({
      animation: "label-spotlight",
      clip: "text",
      after: "none",
      beforeLeft: 0,
      paddingLeft: 22,
    });
    if (!workingMetrics) throw new Error("Expected working metrics on history row");
    // Its tab's title carries the spotlight too, though it is the tab on show, and says so.
    const shownTab = page.locator(
      ".chat-tab-strip:not(.chat-sidecar-tab-strip) .chat-tab[data-selected]",
    );
    await expect(shownTab.locator(".chat-tab-label")).toHaveAttribute("data-spotlight", "own");
    await expect(shownTab.locator(".chat-tab-label")).toHaveCSS(
      "animation-name",
      "label-spotlight",
    );
    await expect(shownTab.getByRole("tab")).toHaveAttribute("aria-description", "Working");
    // On the row and on the tab, the band crosses the text itself, not spare room beside it.
    expect(await shownTab.locator(".chat-tab-label").evaluate(spotlightSpare)).toBeLessThanOrEqual(
      1,
    );
    expect(await workingRow.evaluate(spotlightSpare, "name")).toBeLessThanOrEqual(1);
    await expect(page.locator(".agent-working-slot")).toHaveCount(0);
    // Out of the search, its group is open: the row shows the work and the group's title does not.
    // Sets every spotlight, in the page and in shadow roots, to one moment of its sweep.
    const sweepTo = (time: number | null) =>
      page.evaluate((at) => {
        const roots: (Document | ShadowRoot)[] = [document];
        for (const host of document.querySelectorAll("[data-spotlight-host]"))
          if (host.shadowRoot) roots.push(host.shadowRoot);
        for (const root of roots)
          for (const animation of root.getAnimations()) {
            if (!(animation as CSSAnimation).animationName?.startsWith("label-spotlight")) continue;
            if (at === null) animation.play();
            else {
              animation.pause();
              animation.currentTime = at;
            }
          }
      }, time);
    const spotlightShots = async (name: string) => {
      await page.mouse.move(0, 0);
      // Mid-sweep, so a still picture shows the band.
      await sweepTo(650);
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
        await page.screenshot({
          path: test.info().outputPath(`spotlight-${name}-${colorScheme}.png`),
        });
      }
      await page.emulateMedia({ colorScheme: "light" });
      await sweepTo(null);
    };
    await searchInput.fill("");
    await expect(projectMenu).toBeVisible();
    await expect(
      projectMenu.locator("cds-aichat-history-panel-item[data-spotlight-host]"),
    ).toHaveCount(1);
    await expect(projectMenu).not.toHaveAttribute("data-spotlight-host", /./);
    const workingHistoryRow = projectMenu.locator(
      "cds-aichat-history-panel-item[data-spotlight-host]",
    );
    expect(await workingHistoryRow.evaluate(spotlightSpare, "name")).toBeLessThanOrEqual(1);
    // The chat's row is followed by its id: its first reply retitles it, so its name changes.
    const workingChatId = await workingHistoryRow.getAttribute("data-conversation-id");
    expect(workingChatId).toBeTruthy();
    const gutter = (item: Element) => {
      const name = item.shadowRoot?.querySelector('[part="name"]');
      if (!name?.isConnected) return null;
      return {
        beforeLeft: Number.parseFloat(getComputedStyle(name, "::before").left),
        paddingLeft: Number.parseFloat(getComputedStyle(name).paddingLeft),
      };
    };
    const workingRowGutter = await workingHistoryRow.evaluate(gutter);
    expect(workingRowGutter).toEqual({
      beforeLeft: workingMetrics.beforeLeft,
      paddingLeft: workingMetrics.paddingLeft,
    });
    await spotlightShots("history-and-tabs-open");
    // The person collapses the group: its title takes the spotlight and its toggle says why.
    const expando = projectMenu.locator('button[part="expando"]');
    await expando.click();
    await expect(projectMenu).toHaveAttribute("data-spotlight-host", "inherited");
    await expect(expando).toHaveAttribute("aria-description", "An agent inside is working");
    await expect
      .poll(() =>
        projectMenu.evaluate((menu) => {
          const title = menu.shadowRoot?.querySelector('[part="title"]');
          return title ? getComputedStyle(title).animationName : "";
        }),
      )
      .toBe("label-spotlight");
    expect(await projectMenu.evaluate(spotlightSpare, "title")).toBeLessThanOrEqual(1);
    await spotlightShots("history-group-collapsed");
    // Opened again, the title stops and the row shows it.
    await expando.click();
    await expect(projectMenu).not.toHaveAttribute("data-spotlight-host", /./);
    await expect(expando).not.toHaveAttribute("aria-description", /./);
    await searchInput.fill("Chat 1");
    await expect(searchResult).toBeVisible();
    await writeFile(replyGate, "release");
    await expect(chatMain.getByRole("article", { name: "Assistant" })).toHaveText(
      /Hello from assistant/,
    );
    await expect(workingRow).toHaveCount(0);
    await expect(shownTab.locator(".chat-tab-label")).not.toHaveAttribute("data-spotlight", /./);
    await expect(shownTab.getByRole("tab")).not.toHaveAttribute("aria-description", /./);
    // At rest, the same chat's row keeps the same gutter. Its first reply retitles it, so a
    // search for "Chat 1" would drop it; the search is cleared and the row found by its id. The
    // row may be redrawn as the title lands, so the read waits for a drawn name.
    await searchInput.fill("");
    const idleHistoryRow = projectMenu.locator(
      `cds-aichat-history-panel-item[data-conversation-id="${workingChatId}"]`,
    );
    await expect(idleHistoryRow).toHaveCount(1);
    await expect(idleHistoryRow).not.toHaveAttribute("data-spotlight-host", /./);
    await expect
      .poll(() => idleHistoryRow.evaluate(gutter))
      .toEqual({
        beforeLeft: workingMetrics.beforeLeft,
        paddingLeft: workingMetrics.paddingLeft,
      });
    // Messages carry no repeated speaker heading: the user's bubble sits at the trailing
    // edge and the reply starts at the leading edge of the same reading column.
    await expect(chatMain.locator(".chat-row").first()).toHaveAttribute("data-kind", "prompt");
    const messageAlignment = await chatMain.evaluate((rootEl) => {
      const list = rootEl.querySelector(".chat-transcript-list");
      const style = list ? getComputedStyle(list) : null;
      const bounds = list?.getBoundingClientRect();
      const agentAvatar = rootEl.querySelector(".chat-agent-avatar");
      const agentIcon = agentAvatar?.querySelector(".chat-agent-icon");
      const agentText = rootEl.querySelector(".agent-message-bubble .chat-markdown");
      const userBubble = rootEl.querySelector('.transcript-content[data-variant="human"]');
      const userStyle = userBubble ? getComputedStyle(userBubble) : null;
      return {
        columnLeft: bounds && style ? bounds.left + Number.parseFloat(style.paddingLeft) : null,
        columnRight: bounds && style ? bounds.right - Number.parseFloat(style.paddingRight) : null,
        avatarLeft: agentAvatar ? agentAvatar.getBoundingClientRect().left : null,
        avatarMark: agentIcon?.getAttribute("data-agent-mark") ?? null,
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
    expect(messageAlignment.avatarLeft).not.toBeNull();
    expect(messageAlignment.avatarMark).toBe("handle");
    expect(
      Math.abs((messageAlignment.columnLeft ?? 0) - (messageAlignment.avatarLeft ?? -99)),
    ).toBeLessThanOrEqual(2);
    expect(messageAlignment.agentLeft).not.toBeNull();
    expect(
      Math.abs((messageAlignment.columnLeft ?? 0) - (messageAlignment.agentLeft ?? -99)),
    ).toBeLessThanOrEqual(2);
    expect(
      Math.abs((messageAlignment.columnRight ?? 0) - (messageAlignment.userRight ?? -99)),
    ).toBeLessThanOrEqual(2);
    expect(Number.parseFloat(messageAlignment.userRadius)).toBeGreaterThan(0);
    expect(messageAlignment.userBg).not.toBe("rgba(0, 0, 0, 0)");

    // Chats keeps history open, with search directly at the top, across page and size changes.
    const historyRail = page.getByRole("complementary", { name: "Chat history" });
    await expect(historyRail.locator("cds-aichat-history-header")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^(open|close) chat history$/i })).toHaveCount(0);
    await expect(historyRail.locator("cds-aichat-history-toolbar")).toBeVisible();
    await expect
      .poll(() =>
        historyRail.evaluate((rail) => {
          const toolbar = rail.querySelector("cds-aichat-history-toolbar");
          return toolbar && toolbar.getBoundingClientRect().top - rail.getBoundingClientRect().top;
        }),
      )
      .toBe(0);
    await searchInput.fill("");
    await openSystem(page);
    await expect(page.locator('#navigation-sidebar nav[aria-label="Settings"]')).toBeVisible();
    await openChat(page);
    await expect(historyRail).toBeVisible();
    const desktopSize = page.viewportSize();
    await page.setViewportSize({ width: 600, height: 900 });
    await expect(searchInput).toBeVisible();
    await expect(projectMenu).toBeVisible();
    if (desktopSize) await page.setViewportSize(desktopSize);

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
    const removeDialog = page.getByRole("dialog", { name: `Forget ${projectName}?` });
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

test("browser: slow image sends leave Stop and Send now available without reusing screenshots", async ({
  browser,
}) => {
  const fixture = await browserApp(browser, ["--session-info", "--images"], false);
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    const chat = page.locator(".orchestration-chat-page:visible");
    const composer = chat.getByRole("textbox", { name: "Message", exact: true });
    const { default: sharp } = await import("sharp");
    const buffer = await sharp({ create: { width: 8, height: 8, channels: 3, background: "blue" } })
      .png()
      .toBuffer();
    const preview = chat.getByRole("img", { name: "Preview of screen.png" });
    const stop = chat.getByRole("button", { name: "Stop", exact: true });
    const sendNow = chat.getByRole("button", { name: "Send now", exact: true });
    const sendImage = async (text: string) => {
      await chat
        .locator('input[type="file"]')
        .setInputFiles({ name: "screen.png", mimeType: "image/png", buffer });
      await expect(preview).toBeVisible();
      await composer.fill(text);
      await composer.press("Enter");
      await expect(stop).toBeEnabled();
      await expect(preview).toHaveCount(0);
    };
    const exercise = async (name: string) => {
      const gate = join(fixture.directory, name);
      await sendImage(`hold image until ${gate}`);
      const follow = JSON.stringify([{ message: "Text only follow-up" }]);
      await composer.fill(follow);
      await expect(sendNow).toBeEnabled();
      await writeFile(gate, "");
      await expect(chat).toContainText("Received 1 image(s)");
      await expect(composer).toHaveValue(follow);
      await expect(preview).toHaveCount(0);
      await composer.press("Enter");
      await expect(chat.locator(".chat-row[data-kind=reply]")).toContainText([
        "Text only follow-up",
      ]);
      await expect(stop).toHaveCount(0);
      await sendImage("silent image");
      await stop.click();
      await expect(preview).toBeVisible();
      await expect(composer).toHaveValue("silent image");
      await composer.press("Enter");
      await expect(stop).toBeEnabled();
      await composer.fill(JSON.stringify([{ message: "Interrupt delivered" }]));
      await sendNow.click();
      await expect(chat.locator(".chat-row[data-kind=reply]")).toContainText([
        "Interrupt delivered",
      ]);
      await expect(preview).toHaveCount(0);
      await expect(chat.getByRole("button", { name: "Restore draft" })).toBeEnabled();
      await chat.getByRole("button", { name: "Restore draft" }).click();
      await expect(preview).toBeVisible();
      await expect(composer).toHaveValue("silent image");
    };
    await exercise("relay-release");
    const repo = join(fixture.directory, "project");
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    await writeFile(join(repo, "notes.txt"), "sample");
    execFileSync("git", ["add", "."], { cwd: repo });
    commitFixture(repo);
    await openProject(page, fixture.directory, "project");
    await expect(preview).toHaveCount(0);
    await exercise("project-release");
  } finally {
    await fixture.close();
  }
});

test("browser: chat images reach Relay and project agents once, survive refusal and Undo", async ({
  browser,
}) => {
  const fixture = await browserApp(browser, ["--session-info", "--images"], false);
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    const chat = page.locator(".orchestration-chat-page:visible");
    const composer = chat.getByRole("textbox", { name: "Message", exact: true });
    const picker = chat.locator('input[type="file"]');
    const { default: sharp } = await import("sharp");
    const sample = sharp({ create: { width: 25, height: 16, channels: 3, background: "#237baa" } });
    const png = await sample.png().toBuffer();
    const jpeg = await sample.jpeg().toBuffer();
    const file = { name: "screen.png", mimeType: "image/png", buffer: png };
    const preview = chat.getByRole("img", { name: "Preview of screen.png" });
    await picker.setInputFiles({ ...file, buffer: Buffer.from("invalid") });
    await expect(chat).toContainText("Could not attach screen.png");
    await picker.setInputFiles(file);
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute("src", /^blob:/);
    await chat.getByRole("button", { name: "Remove screen.png" }).click();
    await expect(preview).toHaveCount(0);
    await composer.fill("refuse this image");
    const paste = async (data: string | null) =>
      composer.evaluate((el, content) => {
        const transfer = new DataTransfer();
        if (content)
          transfer.items.add(
            new File([Uint8Array.from(atob(content), (c) => c.charCodeAt(0))], "screen.png", {
              type: "image/png",
            }),
          );
        else transfer.setData("text/plain", "ordinary text");
        return el.dispatchEvent(
          new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }),
        );
      }, data);
    expect(await paste(null)).toBe(true);
    expect(await paste(png.toString("base64"))).toBe(false);
    await expect(preview).toBeVisible();
    await composer.press("Enter");
    await expect(chat).toContainText("Could not send images.");
    await expect(composer).toHaveValue("refuse this image");
    await expect(preview).toBeVisible();
    await expect(chat.locator(".event.prompt")).toHaveCount(0);
    await composer.fill("");
    await composer.press("Enter");
    await expect(chat).toContainText(`Received 1 image(s): image/png ${png.length} bytes.`);
    await expect(preview).toHaveCount(0);
    await expect(chat.locator(".event.prompt")).toHaveCount(1);
    await chat.locator(".event.prompt").getByRole("button", { name: "Undo", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Undo this request?" })).toContainText(
      "screen.png",
    );
    await page
      .getByRole("dialog", { name: "Undo this request?" })
      .getByRole("button", { name: "Undo request" })
      .click();
    await expect(preview).toBeVisible();
    await expect(composer).toHaveValue("");
    const repo = join(fixture.directory, "sample");
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    await writeFile(join(repo, "notes.txt"), "sample");
    execFileSync("git", ["add", "."], { cwd: repo });
    commitFixture(repo);
    await openProject(page, fixture.directory, "sample");
    await expect(preview).toHaveCount(0);
    await picker.setInputFiles([
      { name: "layout.jpg", mimeType: "image/jpeg", buffer: jpeg },
      { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("sample file body") },
    ]);
    await expect(chat.getByRole("img", { name: "Preview of layout.jpg" })).toBeVisible();
    await composer.fill("Check layout");
    await composer.press("Enter");
    await expect(chat).toContainText(
      `Received 1 image(s): image/jpeg ${jpeg.length} bytes. Mixed input.`,
    );
    await expect(chat.locator(".event.prompt")).toHaveCount(1);
    await composer.fill(
      JSON.stringify([{ message: "Ready for the queue" }, { hang: "cancellable" }]),
    );
    await composer.press("Enter");
    await expect(chat).toContainText("Ready for the queue");
    await expect(chat.getByRole("button", { name: "Attach files", exact: true })).toBeEnabled();
    await picker.setInputFiles(file);
    await expect(preview).toBeVisible();
    await chat.getByRole("button", { name: "Queue", exact: true }).click();
    await expect(chat.locator(".queued-message")).toContainText("screen.png");
    await expect(preview).toHaveCount(0);
    const snapshot = await page.evaluate(async () =>
      JSON.stringify(await window.code60.snapshot()),
    );
    expect(snapshot).not.toContain(jpeg.toString("base64"));
    expect(snapshot).not.toContain(png.toString("base64"));
    await chat.getByRole("button", { name: "Edit queued message 1" }).click();
    await expect(preview).toBeVisible();
    await expect(chat.locator(".queued-message")).toHaveCount(0);
    await chat.getByRole("button", { name: "Queue", exact: true }).click();
    await chat.getByRole("button", { name: "Send queued message 1 now" }).click();
    await expect(chat).toContainText(`Received 1 image(s): image/png ${png.length} bytes.`);
    await expect(chat.locator(".queued-message")).toHaveCount(0);
    await expect(chat.locator(".event.prompt")).toHaveCount(3);
    // The rewound project starts a new physical session. Only a fresh Send may deliver the image.
    await chat
      .locator(".event.prompt")
      .last()
      .getByRole("button", { name: "Undo", exact: true })
      .click();
    await expect(page.getByRole("dialog", { name: "Undo this request?" })).toContainText(
      "screen.png",
    );
    await page
      .getByRole("dialog", { name: "Undo this request?" })
      .getByRole("button", { name: "Undo request" })
      .click();
    await expect(preview).toBeVisible();
    await expect(chat.locator(".event.prompt")).toHaveCount(2);
    await composer.press("Enter");
    await expect(chat).toContainText(`Received 1 image(s): image/png ${png.length} bytes.`);
    await expect(chat.locator(".event.prompt")).toHaveCount(3);
    await expect(preview).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});

test("browser: unsupported agents keep image drafts and oversized screenshots disclose resizing", async ({
  browser,
}) => {
  const fixture = await browserApp(browser, ["--session-info"], false);
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    const chat = page.locator(".orchestration-chat-page:visible");
    const composer = chat.getByRole("textbox", { name: "Message", exact: true });
    const { default: sharp } = await import("sharp");
    const buffer = await sharp({
      create: {
        width: 1600,
        height: 1000,
        channels: 3,
        background: "#000000",
        noise: { type: "gaussian", mean: 100, sigma: 50 },
      },
    })
      .png()
      .toBuffer();
    expect(buffer.length).toBeGreaterThan(480 * 1024);
    await chat
      .locator('input[type="file"]')
      .setInputFiles({ name: "large.png", mimeType: "image/png", buffer });
    await expect(chat).toContainText("Resized: large.png");
    await composer.fill("Keep this draft");
    await composer.press("Enter");
    await expect(chat).toContainText("Choose a provider and model that accept images.");
    await expect(composer).toHaveValue("Keep this draft");
    await expect(chat.locator(".event.prompt")).toHaveCount(0);
    await page.reload();
    await openChat(page);
    await expect(chat).toContainText("Resized: large.png");
    await expect(composer).toHaveValue("Keep this draft");
    await expect(chat.getByRole("img", { name: "Preview of large.png" })).toBeVisible();
    await expect(chat.locator(".event.prompt")).toHaveCount(0);
    await chat.getByRole("button", { name: "Remove large.png" }).click();
    await chat.locator('input[type="file"]').setInputFiles({
      name: "diagram.svg",
      mimeType: "image/svg+xml",
      buffer: Buffer.from("<svg><text>café</text></svg>"),
    });
    await expect(chat.getByRole("button", { name: "Remove diagram.svg" })).toBeVisible();
    await expect(chat.getByRole("img", { name: "Preview of diagram.svg" })).toHaveCount(0);
    await composer.press("Enter");
    await expect(chat.locator(".event.prompt")).toHaveCount(1);
    await expect(chat.locator(".event.prompt")).toContainText("Attached files: diagram.svg");
  } finally {
    await fixture.close();
  }
});

async function samplePng() {
  const { default: sharp } = await import("sharp");
  return sharp({ create: { width: 8, height: 8, channels: 3, background: "blue" } })
    .png()
    .toBuffer();
}

/** Holds every image decode until `window.releaseDecode()` runs. */
async function holdImageDecoding(page: Page) {
  await page.evaluate(() => {
    const decode = window.createImageBitmap.bind(window);
    const held: (() => void)[] = [];
    const scope = window as unknown as { releaseDecode(): void };
    scope.releaseDecode = () => {
      for (const release of held.splice(0)) release();
    };
    window.createImageBitmap = ((...args: Parameters<typeof createImageBitmap>) =>
      new Promise<void>((resolve) => held.push(resolve)).then(() =>
        decode(...args),
      )) as typeof createImageBitmap;
  });
}

/** Lets the backend run matching chat actions, then drops their responses. */
async function dropChatReplies(page: Page, matches: (body: string) => boolean) {
  let dropped = 0;
  await page.route("**/api/operation", async (route) => {
    const body = route.request().postData() ?? "";
    if (!body.includes('"orchestration-chat"') || !matches(body)) return route.continue();
    await route.fetch();
    dropped++;
    await route.abort("connectionreset");
  });
  return () => dropped;
}

test("browser: a screenshot pasted in Ask and still decoding never joins a message sent from Chats", async ({
  browser,
}) => {
  const fixture = await browserApp(browser, ["--session-info", "--images"], false);
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    const png = await samplePng();
    await holdImageDecoding(page);
    await openRelayView(page);
    const ask = page.locator("#navigation-sidebar #relay-view");
    const askComposer = ask.getByRole("textbox", { name: "Message", exact: true });
    await askComposer.fill("Caption for the screenshot");
    expect(
      await askComposer.evaluate((el, content) => {
        const transfer = new DataTransfer();
        transfer.items.add(
          new File([Uint8Array.from(atob(content), (c) => c.charCodeAt(0))], "screen.png", {
            type: "image/png",
          }),
        );
        return el.dispatchEvent(
          new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }),
        );
      }, png.toString("base64")),
    ).toBe(false);
    await ask.getByRole("button", { name: "Open in Chats", exact: true }).click();
    await expect(ask).toBeHidden();
    const chat = page.locator(".orchestration-chat-page:visible");
    const composer = chat.getByRole("textbox", { name: "Message", exact: true });
    await expect(composer).toHaveValue("Caption for the screenshot");
    // The shared draft is still reading the screenshot, so Chats cannot send the caption alone.
    await expect(chat.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    await composer.press("Enter");
    await page.evaluate(() => (window as unknown as { releaseDecode(): void }).releaseDecode());
    const preview = chat.getByRole("img", { name: "Preview of screen.png" });
    await expect(preview).toBeVisible();
    await expect(chat.locator(".event.prompt")).toHaveCount(0);
    await expect(composer).toHaveValue("Caption for the screenshot");
    await composer.press("Enter");
    await expect(chat).toContainText(`Received 1 image(s): image/png ${png.length} bytes.`);
    await expect(chat.locator(".event.prompt")).toHaveCount(1);
    await expect(preview).toHaveCount(0);
    await expect(composer).toHaveValue("");
  } finally {
    await fixture.close();
  }
});

test("browser: a lost reply to a queue edit still returns the queued screenshot to the draft", async ({
  browser,
}) => {
  const fixture = await browserApp(browser, ["--session-info", "--images"], false);
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    const chat = page.locator(".orchestration-chat-page:visible");
    const composer = chat.getByRole("textbox", { name: "Message", exact: true });
    const png = await samplePng();
    const repo = join(fixture.directory, "sample");
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    await writeFile(join(repo, "notes.txt"), "sample");
    execFileSync("git", ["add", "."], { cwd: repo });
    commitFixture(repo);
    await openProject(page, fixture.directory, "sample");
    // The opening message starts the session; only later sends return while their turn runs.
    await composer.fill(JSON.stringify([{ message: "Session open" }]));
    await composer.press("Enter");
    await expect(chat.locator(".chat-row[data-kind=reply]")).toContainText(["Session open"]);
    await composer.fill(
      JSON.stringify([{ message: "Ready for the queue" }, { hang: "cancellable" }]),
    );
    await composer.press("Enter");
    await expect(chat).toContainText("Ready for the queue");
    await expect(chat.getByRole("button", { name: "Attach files", exact: true })).toBeEnabled();
    await chat
      .locator('input[type="file"]')
      .setInputFiles({ name: "screen.png", mimeType: "image/png", buffer: png });
    const preview = chat.getByRole("img", { name: "Preview of screen.png" });
    await expect(preview).toBeVisible();
    await composer.fill("Queued caption");
    await chat.getByRole("button", { name: "Queue", exact: true }).click();
    await expect(chat.locator(".queued-message")).toContainText("Queued caption");
    await expect(preview).toHaveCount(0);
    const dropped = await dropChatReplies(page, (body) => body.includes('"edit-queued"'));
    await chat.getByRole("button", { name: "Edit queued message 1" }).click();
    await expect.poll(dropped).toBe(1);
    await expect(preview).toBeVisible();
    await expect(composer).toHaveValue("Queued caption");
    await expect(chat.locator(".queued-message")).toHaveCount(0);
    await expect(chat).not.toContainText("Connection lost");
  } finally {
    await fixture.close();
  }
});

test("browser: an image send whose reply is lost is never restored for an easy resend", async ({
  browser,
}) => {
  const fixture = await browserApp(browser, ["--session-info", "--images"], false);
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    const chat = page.locator(".orchestration-chat-page:visible");
    const composer = chat.getByRole("textbox", { name: "Message", exact: true });
    const png = await samplePng();
    const preview = chat.getByRole("img", { name: "Preview of screen.png" });
    const received = chat.getByText(`Received 1 image(s): image/png ${png.length} bytes.`);
    const sendImage = async (caption: string) => {
      await chat
        .locator('input[type="file"]')
        .setInputFiles({ name: "screen.png", mimeType: "image/png", buffer: png });
      await expect(preview).toBeVisible();
      await composer.fill(caption);
      await composer.press("Enter");
    };
    const dropped = await dropChatReplies(
      page,
      (body) => body.includes('"type":"send"') && body.includes('"images"'),
    );
    // The backend still holds the receipt, so the accepted send is reconciled as delivered.
    await sendImage("First screenshot");
    await expect(received).toHaveCount(1);
    await expect.poll(dropped).toBe(1);
    await expect(chat.locator(".event.prompt")).toHaveCount(1);
    await expect(preview).toHaveCount(0);
    await expect(composer).toHaveValue("");
    await expect(chat.getByRole("button", { name: "Restore draft" })).toHaveCount(0);
    await expect(chat).not.toContainText("Connection lost");
    // With the backend unreachable for the lookup too, the outcome stays unknown: the screenshot
    // is offered for a checked recovery, never put back in the draft as if refused.
    await page.route("**/api/operation-receipt", (route) => route.abort("connectionreset"));
    await sendImage("Second screenshot");
    await expect.poll(dropped).toBe(2);
    await expect(received).toHaveCount(2);
    await expect(chat).toContainText("Connection lost before Code60 confirmed this action.", {
      timeout: CHAT_RECONCILE_BUDGET_MS,
    });
    await expect(chat).toContainText("Check delivery before retrying screen.png");
    await expect(preview).toHaveCount(0);
    await expect(composer).toHaveValue("");
    await expect(chat.locator(".event.prompt")).toHaveCount(2);
    await chat.getByRole("button", { name: "Restore draft" }).click();
    await expect(preview).toBeVisible();
    await expect(composer).toHaveValue("Second screenshot");
  } finally {
    await fixture.close();
  }
});

/** A small fake web page to show as an agent's screenshot. */
const shownImageSvg = (title: string, accent: string) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#f4f4f4"/><text x="40" y="80" font-size="32">${title}</text><rect x="40" y="200" width="200" height="48" fill="${accent}"/></svg>`,
  );

test("browser: read-only tool changes and confined file links", async ({ browser }) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    const name = "tool-edits";
    const repo = join(fixture.directory, name);
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    await writeFile(join(repo, "notes.txt"), "Line one\nLine two\n");
    execFileSync("git", ["add", "."], { cwd: repo });
    commitFixture(repo);
    await openProject(page, fixture.directory, name);
    await newProjectSession(page, name);
    const composer = page
      .locator(".orchestration-chat-page:visible")
      .getByRole("textbox", { name: "Message" });
    const tool = {
      id: "edit",
      kind: "edit",
      title: "Update example",
      status: "completed",
      locations: [{ path: "notes.txt", line: 2 }, { path: "../outside" }],
      content: [
        { type: "diff", path: "notes.txt", oldText: "Line one\n", newText: "Line one\nLine two\n" },
        { type: "content", content: { type: "text", text: "<b>Written</b>" } },
      ],
    };
    await composer.fill(
      "Relay target: " +
        JSON.stringify({
          label: "Editor",
          prompt: JSON.stringify([{ tool }, { message: "Done editing." }]),
        }),
    );
    await composer.press("Enter");
    await openSubagentFromSidecar(page, "Editor");
    const worker = page.locator(".worker-chat-page:visible");
    await expect(worker.getByRole("article", { name: "Assistant" }).last()).toContainText(
      "Done editing.",
    );
    await worker.locator(".chat-steps-toggle").first().click();
    const toggle = worker.getByRole("button", { name: "Update example" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(worker.locator(".tool-step pre")).toHaveText("<b>Written</b>");
    await expect(worker.getByText("../outside", { exact: true })).toBeVisible();
    await expect(worker.getByRole("link", { name: "../outside" })).toHaveCount(0);
    await expect(worker.locator(".tool-step .monaco-diff-editor")).toBeVisible();
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
      await page.screenshot({ path: test.info().outputPath("edit-" + colorScheme + ".png") });
    }
    await toggle.press("Space");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.press("Enter");
    await worker.getByRole("link", { name: "notes.txt:2" }).first().click();
    await expect(page.locator(".file-preview-editor:visible .view-lines")).toContainText(
      "Line two",
    );
  } finally {
    await fixture.close();
  }
});

test("browser: agents show images inline in project and worker chats, enlarged by keyboard and kept across reload", async ({
  browser,
}) => {
  const fixture = await browserApp(browser, ["--relay", "--session-info"], false);
  try {
    const { page } = await fixture.open();
    await start(page, fixture.directory);
    const { default: sharp } = await import("sharp");
    const repo = join(fixture.directory, "store");
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    await writeFile(join(repo, "README.md"), "store");
    execFileSync("git", ["add", "."], { cwd: repo });
    commitFixture(repo);
    const login = join(repo, "login.png");
    await writeFile(login, await sharp(shownImageSvg("Sign in", "#0f62fe")).png().toBuffer());
    await openProject(page, fixture.directory, "store");
    const chat = page.locator(".orchestration-chat-page:visible");
    const composer = chat.getByRole("textbox", { name: "Message", exact: true });
    const call = (args: Record<string, unknown>) => ({
      connectorCall: { server: "code60-images", name: "code60_show_image", arguments: args },
    });
    await composer.fill(
      JSON.stringify([
        { message: "I opened the login page after the fix and took a screenshot." },
        call({ path: login, caption: "Login page after the fix: Sign in aligned with the fields" }),
        call({ path: "/etc/hosts" }),
      ]),
    );
    await composer.press("Enter");
    const figure = chat.locator(".chat-shown-image");
    await expect(figure.locator("img")).toBeVisible();
    await expect(figure.locator("figcaption")).toHaveText(
      "Login page after the fix: Sign in aligned with the fields",
    );
    await expect(chat).toContainText("Tool result: Shown in the chat.");
    await expect(chat).toContainText(
      "Tool result: Could not show the image. The file must be inside your working folder.",
    );
    await figure.getByRole("button").focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog.locator("img")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    // Saved with the chat: a reload reads it again.
    await page.reload();
    await expect(
      page.locator(".orchestration-chat-page:visible .chat-shown-image img"),
    ).toBeVisible();

    await page.getByRole("button", { name: "Relay", exact: true }).click();
    const relay = page.locator(".orchestration-chat-page:visible");
    const relayInput = relay.getByRole("textbox", { name: "Message", exact: true });
    const target = join(fixture.directory, "worker-target");
    await mkdir(target);
    await writeFile(
      join(target, "checkout.png"),
      await sharp(shownImageSvg("Checkout", "#198038")).png().toBuffer(),
    );
    await relayInput.fill(
      `Relay target: ${JSON.stringify({
        cwd: target,
        workspaceMode: "direct",
        label: "Checkout worker",
        prompt: JSON.stringify([
          { message: "Here is the checkout page after my change." },
          call({ path: "checkout.png", caption: "Checkout with the new green Continue button" }),
        ]),
      })}`,
    );
    await relayInput.press("Enter");
    await openSubagentFromSidecar(page, "Checkout worker");
    const worker = page.locator(".worker-chat-page:visible");
    await expect(worker.locator(".chat-shown-image figcaption")).toHaveText(
      "Checkout with the new green Continue button",
    );
    await expect(worker.locator(".chat-shown-image img")).toBeVisible();
  } finally {
    await fixture.close();
  }
});

test("browser: a cold start paints the saved theme before the app's script runs (#1084)", async ({
  browser,
}) => {
  const fixture = await browserApp(browser, ["--relay", "--session-info"], false);
  try {
    const setup = await fixture.open();
    await start(setup.page, fixture.directory);
    await setup.context.close();
    const background = (page: Page) =>
      page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
    for (const [saved, system, scheme, color] of [
      ["dark", "light", "dark", "rgb(22, 22, 22)"],
      ["light", "dark", "light", "rgb(255, 255, 255)"],
      ["system", "dark", "dark", "rgb(22, 22, 22)"],
    ] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        colorScheme: system,
      });
      try {
        await context.addInitScript((theme) => localStorage.setItem("code60.theme", theme), saved);
        // Hold the application's module, so the page shows only what its head painted.
        let release = () => {};
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        await context.route(/\/assets\/index-[^/]+\.js$/, async (route) => {
          await held;
          await route.continue();
        });
        const page = await context.newPage();
        const loaded = page.goto(fixture.gateway.origin);
        await page.waitForURL((url) => url.origin === fixture.gateway.origin, {
          waitUntil: "commit",
        });
        await expect.poll(() => page.evaluate(() => document.readyState)).toBe("interactive");
        await expect.poll(() => background(page)).toBe(color);
        expect(await page.evaluate(() => document.documentElement.dataset.colorScheme)).toBe(
          scheme,
        );
        expect(await page.locator("#root").evaluate((root) => root.childElementCount)).toBe(0);
        if (saved === "dark")
          await page.screenshot({ path: test.info().outputPath("first-frame-dark.png") });
        release();
        await loaded;
        // The previous window kept control of the backend; this one takes it over.
        const relay = page.getByRole("heading", { level: 1, name: "Relay" });
        const takeOver = page.getByRole("button", { name: "Take control", exact: true });
        await expect(relay.or(takeOver)).toBeVisible();
        if (await takeOver.isVisible()) await takeOver.click();
        await expect(relay).toBeVisible();
        expect(await background(page)).toBe(color);
        expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe(saved);
        if (saved === "dark")
          await page.screenshot({ path: test.info().outputPath("loaded-dark.png") });
      } finally {
        await context.close();
      }
    }
  } finally {
    await fixture.close();
  }
});
