import { execFileSync } from "node:child_process";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, type Route, test } from "@playwright/test";
import {
  openChat,
  openProjectPage,
  openSettings,
  openSettingsPage,
  showExplorer,
} from "./fixtures/browser-actions.js";
import { browserApp, createDatabase, onboard, openProject } from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";

// UX-4.1.2 and UX-4.1.5. Measure rendered boxes independently of the production sizing classes.
// End at desktop width so navigation and dialog actions stay available outside overflow menus.
async function checkLayout(
  page: Page,
  root: Locator,
  screen: string,
  fields: string[] = [],
  switches = 0,
) {
  await expect(root).toBeVisible();
  for (const width of [640, 1440, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    const result = await root.evaluate(async (panel) => {
      await document.fonts.ready;
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      const failures: string[] = [];
      const names: string[] = [];
      const visible = (selector: string) =>
        Array.from(panel.querySelectorAll<HTMLElement>(selector)).filter((e) => e.offsetWidth);
      const bounds = (e: Element) => e.getBoundingClientRect();
      const short = [
        "Theme",
        "Interface text size",
        "Transport",
        "Authentication",
        "Client ID type",
        "Merge method",
        "Sign-in method",
      ];
      for (const field of visible("input[type=text], input[type=number], select")) {
        const input = field as HTMLInputElement | HTMLSelectElement;
        const name =
          input.getAttribute("aria-label") || input.labels?.[0]?.textContent?.trim() || input.id;
        names.push(name);
        // Long-form values and identifiers that may contain full URLs need the available line.
        if (
          input.hasAttribute("readonly") ||
          [
            "Description (optional)",
            "Address",
            "URL",
            "Client ID",
            "Client secret reference",
            "Command",
            "More protected paths",
          ].includes(name)
        )
          continue;
        const cap =
          input.type === "number"
            ? 12
            : short.includes(name)
              ? 16
              : name === "Check command" || name === "Setup command"
                ? 36
                : 24;
        const box = bounds(input);
        const label = input.labels?.[0];
        if (label?.offsetWidth && !label.matches(".cds--visually-hidden, .sr-only")) {
          const a = bounds(label);
          const gap = box.top >= a.bottom ? box.top - a.bottom : box.left - a.right;
          if (gap > rem + 1) failures.push(`${name} has a ${gap}px label gap`);
        }
        const available = bounds(panel).width;
        if (box.width > Math.min(cap * rem, available) + 1)
          failures.push(`${name} spans ${box.width}px (limit ${cap}rem or panel width)`);
      }
      const toggles = visible(".code60-switch");
      for (const row of [...toggles, ...visible(".settings-row")]) {
        const isToggle = row.matches(".code60-switch");
        const label = row.firstElementChild;
        const control = isToggle ? row.querySelector(".cds--toggle__switch") : row.lastElementChild;
        if (
          !label ||
          !control ||
          label === control ||
          label.matches(".sr-only") ||
          row.closest(".version-list")
        )
          continue;
        // Exclude visually hidden accessibility descriptions from the label bounds.
        const text = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
        let node = text.nextNode();
        while (node && !node.textContent?.trim()) node = text.nextNode();
        if (!node) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const a = isToggle ? range.getBoundingClientRect() : bounds(label);
        const b = bounds(control);
        const gap = b.top >= a.bottom ? b.top - a.bottom : b.left - a.right;
        if (gap > rem + 1) failures.push(`${node.textContent} has a ${gap}px gap`);
      }
      return { failures, names, count: toggles.length };
    });
    const context = `${screen} at ${width}px`;
    expect.soft(result.failures, context).toEqual([]);
    expect.soft(result.names, context).toEqual(expect.arrayContaining(fields));
    expect.soft(result.count, context).toBeGreaterThanOrEqual(switches);
  }
}

test("Carbon form widths and label spacing across pages and dialogs", async ({ browser }) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await onboard(page);
    await createDatabase(page, fixture.directory);
    const repo = join(fixture.directory, "layout");
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    commitFixture(repo);
    await openProject(page, fixture.directory, "layout");
    const panel = page.locator(".page-panel:not([hidden])");
    const dialog = page.getByRole("dialog");
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
    const counts: Record<string, number> = {
      Appearance: 1,
      "Auto-Approve": 2,
      "Keyboard Shortcuts": 1,
      Notifications: 3,
      "Remote Access (Beta)": 1,
      "Table Defaults": 5,
      TokenVision: 1,
      Debugger: 6,
      Memory: 1,
    };
    const required: Record<string, string[]> = {
      Appearance: ["Theme"],
      Text: ["Interface text size"],
      Commands: ["Name", "Title"],
    };
    const visited = new Set<string>();
    // Settings lists every destination, including the pages the retired System page listed.
    await openSettings(page);
    const destinations = page.locator(
      '#navigation-sidebar nav[aria-label="Settings"] .navigation-destination',
    );
    await expect(destinations.first()).toBeVisible();
    for (const name of await destinations.allTextContents()) {
      await openSettingsPage(page, name);
      visited.add(name);
      await checkLayout(page, panel, name, required[name], counts[name]);
      if (name === "MCP Servers") {
        await click("Add server");
        await page.getByLabel("Transport", { exact: true }).selectOption("http");
        await page.getByLabel("Authentication", { exact: true }).selectOption("oauth");
        await checkLayout(page, dialog, name, [
          "Starting definition",
          "Server ID",
          "Label",
          "Transport",
          "Authentication",
          "Client ID type",
        ]);
        await page.keyboard.press("Escape");
      }
    }
    for (const name of [...Object.keys(counts), ...Object.keys(required), "MCP Servers"]) {
      expect(visited.has(name), `Missing destination: ${name}`).toBe(true);
    }
    for (const name of ["Inbox", "Search", "Chats"]) {
      if (name === "Search") await page.locator("#tab-search").click();
      else if (name === "Inbox") {
        await page.getByRole("button", { name: /^Alerts/ }).click();
        await page.getByRole("button", { name: "View all", exact: true }).click();
      } else await openChat(page);
      // Search is a Primary Sidebar view, beside the page on show.
      await checkLayout(page, name === "Search" ? page.locator("#search-view") : panel, name);
    }
    await click("New Assistant");
    await checkLayout(page, dialog, "Assistant", ["Name", "Provider", "Model"]);
    await page.keyboard.press("Escape");
    await openProjectPage(page, "layout");
    await checkLayout(page, panel, "Projects");
  } finally {
    await fixture.close();
  }
});

test("Mission Control outlines each group across its tab strip and panel", async ({ browser }) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await onboard(page);
    await createDatabase(page, fixture.directory);
    // Database setup navigates to Chats. Wait for it to finish before opening Settings.
    await expect(page.locator("#panel-chat")).toBeVisible();
    await openSettingsPage(page, "Mission Control");
    const workbench = page.locator(".mission-control-workbench");
    const header = workbench.locator(".mission-control-group-header").first();
    const panel = workbench.locator(".mission-control-panel:visible").first();
    await expect(header).toBeVisible();
    await expect(panel).toBeVisible();
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
      await expect(header).toHaveCSS("border-width", "1px 1px 0px");
      await expect(panel).toHaveCSS("border-width", "0px 1px 1px");
      for (const part of [header, panel]) {
        const contrast = await part.evaluate((element) => {
          const style = getComputedStyle(element);
          // Resolve both rgb() and color-mix() results to sRGB pixels.
          const ctx = new OffscreenCanvas(1, 1).getContext("2d");
          if (!ctx) throw new Error("Cannot measure border contrast without a canvas");
          const luminance = (color: string) => {
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 1, 1);
            const [r = 0, g = 0, b = 0] = Array.from(
              ctx.getImageData(0, 0, 1, 1).data,
              (channel) => {
                const v = channel / 255;
                return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
              },
            );
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          const surface = luminance(style.backgroundColor);
          const edge = luminance(style.borderLeftColor);
          return (Math.max(surface, edge) + 0.05) / (Math.min(surface, edge) + 0.05);
        });
        expect(contrast, `${colorScheme} border contrast for ${part}`).toBeGreaterThanOrEqual(3);
      }
      await workbench.screenshot({ path: test.info().outputPath(`mission-${colorScheme}.png`) });
    }
  } finally {
    await fixture.close();
  }
});

/** The rendered box and the disabled-state properties that #1082 saw change. */
async function looks(targets: Locator) {
  return targets.evaluateAll((elements) =>
    elements.map((element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        name: element.getAttribute("aria-label") || element.textContent?.trim() || element.id,
        at: [box.x, box.y].map(Math.round).join(" "),
        size: [box.width, box.height].map(Math.round).join(" "),
        border: style.borderWidth,
        opacity: style.opacity,
        background: style.backgroundColor,
      };
    }),
  );
}

// The rule utilities.css carried before #1082, injected into the same layer to show the checks
// below catch it.
const UNSCOPED_DISABLED_RULE = `@layer utilities {
  .app :is(button, input, select, textarea):is(:disabled, [aria-disabled="true"]):not(.icon-button),
  .app [aria-disabled="true"]:not(.icon-button) {
    background-color: var(--disabled-fill);
    background-image: none;
    color: var(--muted);
    border-style: solid;
    border-color: var(--border);
    box-shadow: none;
    cursor: default;
    opacity: 0.6;
  }
}`;

test("disabling composer, chat link, tree row and search controls moves and dims nothing (#1082)", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const project = join(fixture.directory, "cedar");
    await mkdir(project);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: project });
    await writeFile(join(project, "README.md"), "# Cedar release\nReview the cedar checklist.\n");
    execFileSync("git", ["add", "README.md"], { cwd: project });
    commitFixture(project);
    // The Files explorer lists a symbolic link as a disabled tree row.
    await symlink("README.md", join(project, "outside"));
    const { page, context } = await fixture.open();
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await expect(page.locator("#panel-chat")).toBeVisible();
    const shot = async (locator: Locator, name: string, scheme: string) => {
      await locator.screenshot({ path: test.info().outputPath(`gh1082-${name}-${scheme}.png`) });
    };
    const schemes = ["light", "dark"] as const;
    const unscoped = async (run: () => Promise<void>) => {
      // A constructed sheet joins the page's named layers without an inline style tag, which the
      // page's content security policy refuses.
      await page.evaluate((rule) => {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(rule);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      }, UNSCOPED_DISABLED_RULE);
      try {
        await run();
      } finally {
        await page.evaluate(() => {
          document.adoptedStyleSheets = document.adoptedStyleSheets.slice(0, -1);
        });
      }
    };

    // Composer: Send's neighbours turn aria-disabled for the whole agent turn. Send widens into
    // the turn's actions, so the row slides over; each control keeps its own box and look.
    const surface = page.locator("#panel-chat .chat-surface:visible");
    const triggers = surface.locator(".mode-trigger");
    await expect(triggers.first()).toBeVisible();
    const idle = await looks(triggers);
    const disabledTriggers = surface.locator('.mode-trigger[aria-disabled="true"]');
    const idleDisabled = await disabledTriggers.count();
    const release = join(fixture.directory, "release-turn");
    const url = "https://example.test/fixture";
    await context.route(url, (route) => route.fulfill({ contentType: "text/html", body: "ok" }));
    const message = surface.getByRole("textbox", { name: "Message", exact: true });
    await message.fill(
      JSON.stringify([{ message: `[Fixture destination](${url})` }, { waitForFile: release }]),
    );
    await message.press("Enter");
    await expect.poll(() => disabledTriggers.count()).toBeGreaterThan(idleDisabled);
    const unplaced = (list: Awaited<ReturnType<typeof looks>>) =>
      list.map(({ at: _at, ...look }) => look);
    expect(unplaced(await looks(triggers))).toEqual(unplaced(idle));

    // Chat link: aria-disabled while its confirmation is open.
    const link = surface.getByRole("link", { name: /Fixture destination: https/ });
    await expect(link).toBeVisible();
    const [closed] = await looks(link);
    await link.click();
    const dialog = page.getByRole("dialog", { name: "Open web link?", exact: true });
    await expect(dialog).toBeVisible();
    await expect(link).toHaveAttribute("aria-disabled", "true");
    expect((await looks(link))[0]).toEqual(closed);
    await unscoped(async () => {
      expect((await looks(link))[0]?.size).not.toEqual(closed?.size);
      const [dimmed] = await looks(disabledTriggers);
      expect(dimmed?.opacity).toBe("0.6");
    });
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const composer = surface.locator(".chat-composer");
    for (const colorScheme of schemes) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
      await shot(composer, "composer-turn-after", colorScheme);
      await unscoped(() => shot(composer, "composer-turn-before", colorScheme));
    }
    await page.emulateMedia({ colorScheme: "light" });
    await writeFile(release, "");
    await expect(disabledTriggers).toHaveCount(idleDisabled);

    await openProject(page, fixture.directory, "cedar");

    // Tree row: a disabled Carbon TreeNode keeps an enabled row's height and gains no border.
    await showExplorer(page);
    const tree = page.locator("#panel-chat").getByRole("tree").first();
    await expect(tree).toBeVisible();
    const disabledRow = tree.getByRole("treeitem", { name: /^outside/ });
    await expect(disabledRow).toHaveAttribute("aria-disabled", "true");
    const enabledRow = tree.getByRole("treeitem", { name: /^README\.md/ });
    const [off] = await looks(disabledRow);
    const [on] = await looks(enabledRow);
    expect(off?.border).toBe("0px");
    expect(off?.opacity).toBe("1");
    expect(off?.size).toBe(on?.size);
    await unscoped(async () => {
      expect((await looks(disabledRow))[0]?.border).not.toBe("0px");
    });
    for (const colorScheme of schemes) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
      await shot(tree, "tree-row-after", colorScheme);
      await unscoped(() => shot(tree, "tree-row-before", colorScheme));
    }
    await page.emulateMedia({ colorScheme: "light" });

    // Search: the Result type dropdown is disabled while a search runs, and keeps its box.
    await page
      .locator("#activity-bar")
      .getByRole("button", { name: "Search", exact: true })
      .click();
    const panel = page.locator("#search-view");
    const types = panel.getByRole("combobox", { name: /^Result type/ });
    await expect(types).toHaveCount(1);
    await expect(types).toBeVisible();
    await expect(types).toBeEnabled();
    await expect(panel.locator(".search-scope, [role=tab]")).toHaveCount(0);
    // The control's own box and the entry column around it.
    const boxes = panel.locator(".search-types, .search-types .cds--list-box__field");
    const ready = await looks(boxes);
    expect(ready).toHaveLength(2);
    let answer: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    // Holds only a JSON project-search request. Any other request on the route, including one
    // with no body or a body that is not JSON, passes straight through.
    const holdSearch = async (route: Route) => {
      let operation: unknown;
      try {
        if (route.request().method() === "POST")
          operation = route.request().postDataJSON()?.operation;
      } catch {
        operation = undefined;
      }
      try {
        if (operation === "project-search") await held;
      } finally {
        await route.continue();
      }
    };
    await page.route("**/api/operation", holdSearch);
    const query = panel.getByRole("searchbox", { name: "Query", exact: true });
    await query.fill("cedar");
    await query.press("Enter");
    await expect(types).toBeDisabled();
    expect(await looks(boxes)).toEqual(ready);
    await unscoped(async () => {
      expect((await looks(boxes))[1]?.opacity).toBe("0.6");
    });
    const header = panel.locator(".search-entry");
    for (const colorScheme of schemes) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme);
      await shot(header, "search-running-after", colorScheme);
      await unscoped(() => shot(header, "search-running-before", colorScheme));
    }
    answer?.();
    await expect(types).toBeEnabled();
    expect(await looks(boxes)).toEqual(ready);
    await page.unroute("**/api/operation", holdSearch);

    // A legacy native button reserves its own border width, so disabling it keeps a visible,
    // solid border and its box, even though the shared rule sets no border style.
    const legacy = await page.evaluateHandle(() => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Legacy action";
      button.dataset.gh1082 = "legacy";
      const app = document.querySelector(".app");
      if (!app) throw new Error("The app root is missing");
      app.append(button);
      return button;
    });
    const legacyButton = page.locator('.app > button[data-gh1082="legacy"]');
    const border = () =>
      legacyButton.evaluate((element) => {
        const style = getComputedStyle(element);
        return { style: style.borderTopStyle, width: style.borderTopWidth };
      });
    const enabledBorder = await border();
    const [enabledLook] = await looks(legacyButton);
    expect(enabledBorder.style).toBe("solid");
    expect(parseFloat(enabledBorder.width)).toBeGreaterThan(0);
    await legacyButton.evaluate((element) => {
      (element as HTMLButtonElement).disabled = true;
    });
    await expect(legacyButton).toBeDisabled();
    expect(await border()).toEqual(enabledBorder);
    const [disabledLook] = await looks(legacyButton);
    expect(disabledLook?.size).toBe(enabledLook?.size);
    expect(disabledLook?.opacity).toBe("0.6");
    await legacy.evaluate((element) => element.remove());
  } finally {
    await fixture.close();
  }
});
