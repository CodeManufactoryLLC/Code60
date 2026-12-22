import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  openFactory,
  openNavigation,
  openSettingsPage,
  openSystemPage,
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
        // Grouped Factory counts share responsive 11rem grid tracks with longer labels.
        const cap = input.closest(".factory-numbers")
          ? 18
          : input.type === "number"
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
          row.closest(".version-list, .factory-appearance-setting")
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
    const navigate = async (name: string) =>
      (await openNavigation(page)).getByRole("tab", { name, exact: true }).click();
    const counts: Record<string, number> = {
      Appearance: 1,
      "Auto-Approve": 2,
      "Keyboard Shortcuts": 1,
      Notifications: 3,
      "Remote Access (Beta)": 1,
      "Table Defaults": 5,
      TokenVision: 1,
      Debugger: 7,
      Memory: 1,
    };
    const required: Record<string, string[]> = {
      Appearance: ["Theme"],
      Text: ["Interface text size"],
      Commands: ["Name", "Title"],
    };
    const visited = new Set<string>();
    for (const hub of ["Settings", "System"]) {
      await navigate(hub);
      const destinations = panel.locator(".navigation-destination");
      await expect(destinations.first()).toBeVisible();
      for (const name of await destinations.allTextContents()) {
        const open = hub === "Settings" ? openSettingsPage : openSystemPage;
        await open(page, name);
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
    }
    for (const name of [...Object.keys(counts), ...Object.keys(required), "MCP Servers"]) {
      expect(visited.has(name), `Missing destination: ${name}`).toBe(true);
    }
    for (const name of ["Inbox", "Search", "Chats"]) {
      await navigate(name);
      await checkLayout(page, panel, name);
    }
    await click("New Assistant");
    await checkLayout(page, dialog, "Assistant", ["Name"]);
    await page.keyboard.press("Escape");
    await navigate("Projects");
    await checkLayout(page, panel, "Projects");
    await click("New spec");
    await click("Add link");
    await checkLayout(page, dialog, "Spec", ["Name", "Label (optional)"]);
    await page.keyboard.press("Escape");
    await panel.getByRole("tab", { name: "Settings", exact: true }).click();
    await click("New Factory");
    for (const [step, fields] of [
      [],
      ["Base branch", "Check command"],
      ["Verify with"],
      ["Merge method"],
    ].entries()) {
      await checkLayout(page, dialog, `Factory wizard ${step}`, fields);
      if (step === 2) {
        await dialog.getByText("Skip independent verification", { exact: true }).click();
        await expect(dialog.locator("#factory-new-verifier")).toHaveCount(0);
        await expect(dialog.getByLabel("Verify with", { exact: true })).toHaveCount(0);
        await checkLayout(page, dialog, "Factory without independent verification", [
          "Reviews per spec (optional)",
        ]);
      }
      await dialog
        .getByRole("button", { name: step === 3 ? "Create" : "Next", exact: true })
        .click();
    }
    await expect(page.locator("#factory-enabled")).toBeAttached();
    await expect(panel.locator("#factory-skip-independent-verification")).toBeChecked();
    await panel.getByText("Skip independent verification", { exact: true }).click();
    await expect(panel.locator("#factory-new-verifier")).toBeChecked();
    await checkLayout(
      page,
      panel,
      "Factory",
      ["Base branch", "Build with", "Check command", "Verify with", "Merge method"],
      1,
    );
    await openFactory(page);
    const gates = page.locator(".factory-line-gate");
    await expect(gates).toHaveCount(7);
    await checkLayout(page, panel, "Factory board");
    for (const gate of await gates.all()) {
      await gate.click();
      if (!(await dialog.getByRole("switch").isChecked()))
        await dialog.locator(".cds--toggle__switch").click();
      await checkLayout(
        page,
        dialog,
        (await gate.getAttribute("aria-label")) ?? "Factory gate",
        ["Limit (specs)"],
        1,
      );
      await page.keyboard.press("Escape");
    }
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
    // Database setup navigates to Factory. Wait for it to finish before opening Settings.
    await expect(page.getByRole("main", { name: "Factory", exact: true })).toBeVisible();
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
