import { expect, type Page, test } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EntityMetadataCard } from "../src/renderer/entity-metadata-card.js";
import { MessageCopy } from "../src/renderer/message-controls.js";
import { RefreshAction } from "../src/renderer/refresh-action.js";
import { browserApp, createDatabase, onboard } from "./fixtures/browser-app.js";

// Issue #1087, group 4: small pieces that moved what sat beside or below them as their text or
// state changed. Each piece is rendered as the app renders it, placed in the running app so the
// built style sheets apply, and measured in each of its states.

/** Places each markup in a fresh holder inside `wrapper`, and returns what `measure` reads. */
async function measureEach<T>(
  page: Page,
  wrapper: string,
  markups: string[],
  measure: (holder: HTMLElement) => T,
): Promise<T[]> {
  const values: T[] = [];
  for (const markup of markups) {
    await page.evaluate(
      ({ wrapper, markup }) => {
        const app = document.querySelector(".app[data-product-screen]") ?? document.body;
        const outer = document.createElement("div");
        outer.id = "measure-holder";
        outer.innerHTML = wrapper;
        const holder = outer.querySelector<HTMLElement>("[data-holder]") ?? outer;
        holder.innerHTML = markup;
        holder.setAttribute("data-measured", "");
        // Set through the style object: the page's policy refuses inline style attributes.
        const width = holder.getAttribute("data-width");
        if (width) holder.style.inlineSize = width;
        app.append(outer);
      },
      { wrapper, markup },
    );
    // A passed function runs through the debugging protocol, which the page's content security
    // policy does not govern.
    values.push(await page.locator("#measure-holder [data-measured]").evaluate(measure));
    await page.evaluate(() => document.getElementById("measure-holder")?.remove());
  }
  return values;
}

const minutes = (count: number) => Date.now() - count * 60_000;

test.describe("small layout pieces hold their size as they change", () => {
  let page: Page;
  let close: () => Promise<void>;
  test.beforeAll(async ({ browser }) => {
    const fixture = await browserApp(browser);
    close = () => fixture.close();
    page = (await fixture.open()).page;
    await onboard(page);
    await page.evaluate(() => document.fonts.ready);
  });
  test.afterAll(async () => {
    await close?.();
  });

  test("Refresh stays put while Last checked ages", async () => {
    const markups = [Date.now(), Date.now() - 30_000, minutes(5), minutes(45)].map((at) =>
      renderToStaticMarkup(
        createElement(RefreshAction, { lastCheckedAt: at, onRefresh: () => {} }),
      ),
    );
    const offsets = await measureEach(page, "<div data-holder></div>", markups, (holder) => {
      const button = holder.querySelector("button")?.getBoundingClientRect();
      const action = holder.querySelector(".refresh-action")?.getBoundingClientRect();
      return button && action ? Math.round(button.left - action.left) : null;
    });
    expect(offsets[0]).toBeGreaterThan(0);
    expect(new Set(offsets)).toEqual(new Set([offsets[0]]));
  });

  test("an assistant message's Copy stays put while its time ages", async () => {
    const markups = [Date.now(), Date.now() - 30_000, minutes(5), minutes(45)].map((at) =>
      renderToStaticMarkup(
        createElement(MessageCopy, { text: "Reply", at: new Date(at).toISOString() }),
      ),
    );
    const offsets = await measureEach(
      page,
      '<article class="event message" data-holder></article>',
      markups,
      (holder) => {
        const copy = holder.querySelector(".message-copy")?.getBoundingClientRect();
        const button = holder.querySelector(".message-copy button")?.getBoundingClientRect();
        return copy && button ? Math.round(button.left - copy.left) : null;
      },
    );
    expect(offsets[0]).toBeGreaterThan(0);
    expect(new Set(offsets)).toEqual(new Set([offsets[0]]));
  });

  test("Maintenance and GitHub fact cards keep their width as values change", async () => {
    const card = (className: string, value: string) =>
      renderToStaticMarkup(
        createElement(EntityMetadataCard, {
          label: "Facts",
          className,
          fields: [
            { label: "Last run", value },
            { label: "Next run", value },
          ],
        }),
      );
    const long = "December 24th, 2026, 9:56 PM";
    for (const [page_, className] of [
      ["heartbeat-page", "heartbeat-timing-strip"],
      ["github-page", "github-connection"],
    ] as const) {
      const widths = await measureEach(
        page,
        `<section class="${page_}" data-holder data-width="60rem"></section>`,
        [card(className, "Never"), card(className, long)],
        (holder) =>
          Math.round(holder.querySelector(".cds--tile")?.getBoundingClientRect().width ?? 0),
      );
      expect(widths[0], className).toBeGreaterThan(0);
      expect(widths[1], className).toBe(widths[0]);
    }
  });

  test("the open file in Changes keeps its highlight under the pointer", async () => {
    await page.evaluate(() => {
      const app = document.querySelector(".app[data-product-screen]") ?? document.body;
      const holder = document.createElement("nav");
      holder.id = "review-holder";
      holder.className = "review-files";
      holder.innerHTML =
        '<button type="button" aria-current="true">open.ts</button><button type="button">other.ts</button>';
      app.append(holder);
    });
    const open = page.locator('#review-holder button[aria-current="true"]');
    const background = () => open.evaluate((element) => getComputedStyle(element).backgroundColor);
    await page.mouse.move(0, 0);
    const resting = await background();
    await open.hover();
    expect(await background()).toBe(resting);
    await page.evaluate(() => document.getElementById("review-holder")?.remove());
  });
});

test("Workspace dialog keeps theme choices and actions aligned on small screens", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await onboard(page);
    await createDatabase(page, fixture.directory);
    const launcher = page.getByRole("button", { name: "Workspace", exact: true });
    await launcher.click();
    const dialog = page.getByRole("dialog", { name: "Workspace", exact: true });
    const theme = dialog.getByRole("group", { name: "Color theme" });
    await expect(theme.getByRole("radio", { checked: true })).toBeFocused();
    await page.evaluate(() => document.fonts.ready);
    for (const [width, choice] of [
      [1280, "Light"],
      [846, "Dark"],
      [320, "System"],
    ] as const) {
      await page.setViewportSize({ width, height: 600 });
      await theme.getByText(choice, { exact: true }).click();
      await expect(theme.getByRole("radio", { name: choice })).toBeChecked();
      await dialog.screenshot({ path: info.outputPath(`${choice}.png`) });
      const rows = await dialog.locator(".footer-sidebar button").evaluateAll((buttons) =>
        buttons.map((button) => {
          const { x, width } = button.getBoundingClientRect();
          return { x, width };
        }),
      );
      expect(rows).toHaveLength(4);
      for (const row of rows) expect(row).toEqual(rows[0]);
      expect(
        await dialog
          .locator(".cds--modal-content")
          .evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBe(0);
    }
    await theme.getByRole("radio", { name: "System" }).press("ArrowRight");
    await expect(theme.getByRole("radio", { name: "Light" })).toBeChecked();
    const openPolling = dialog.getByRole("button", { name: "Open polling controls" });
    const polling = page.getByRole("dialog", { name: "Polling controls" });
    await openPolling.click();
    await polling.getByRole("button", { name: "Close Polling controls" }).click();
    await expect(openPolling).toBeFocused();
    await openPolling.click();
    await expect(polling).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(launcher).toBeFocused();
  } finally {
    await fixture.close();
  }
});
