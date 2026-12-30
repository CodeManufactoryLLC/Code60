import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { build } from "vite";
import { fixturePage } from "./fixtures/static-page.js";

/** Waits for the browser to render, so layout, observers and frame callbacks have all run. */
const frames = (page: Page, count = 2) =>
  page.evaluate(async (count) => {
    for (let frame = 0; frame < count; frame++)
      await new Promise((done) => requestAnimationFrame(() => done(undefined)));
  }, count);

// Supporting renderer integration: a synthetic 400-turn chat, no backend.
test("browser: a long chat skips off-screen rows yet follows, jumps and scrolls back without moving", async ({
  browser,
}) => {
  const directory = await mkdtemp(join(tmpdir(), "code60-long-chat-"));
  let app: Awaited<ReturnType<typeof fixturePage>> | undefined;
  try {
    await build({
      configFile: false,
      define: { "process.env.NODE_ENV": JSON.stringify("development") },
      logLevel: "error",
      build: {
        outDir: directory,
        lib: {
          entry: resolve("test/fixtures/long-chat.tsx"),
          formats: ["es"],
          fileName: () => "fixture.js",
          cssFileName: "fixture",
        },
      },
    });
    await writeFile(
      join(directory, "index.html"),
      '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="./fixture.css"><div id="root" class="carbon-app" data-color-scheme="light"></div><script type="module" src="./fixture.js"></script>',
    );
    app = await fixturePage(browser, directory);
    const page = app.page;
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const transcript = page.getByRole("log", { name: "Long chat" });
    const rows = transcript.locator(".chat-row");
    const fromBottom = () =>
      transcript.evaluate(
        (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
      );
    const height = () => transcript.evaluate((element) => element.scrollHeight);
    await expect(rows.first()).toBeAttached();

    // Every finished row settles once it was laid out, and settling changes no size: the
    // conversation is exactly as tall, and the reader is still at the bottom.
    await frames(page);
    const laidOut = await height();
    await expect
      .poll(() => transcript.locator(".chat-row[data-settled]").count())
      .toBeGreaterThan(1000);
    await frames(page, 4);
    expect(await height()).toBe(laidOut);
    expect(await fromBottom()).toBeLessThanOrEqual(2);
    // The content of off-screen rows is skipped; visible settled rows and the newest rows stay
    // uncontained so hovering or focusing a message never swaps containment or shifts pixels.
    const skipped = (row: Element) =>
      row.firstElementChild?.checkVisibility({ contentVisibilityAuto: true }) === false;
    await expect(rows.nth(10)).toHaveAttribute("data-offscreen", "");
    expect(await rows.nth(10).evaluate(skipped)).toBe(true);
    const visibleSettled = transcript.locator(".chat-row[data-settled]:not([data-offscreen])");
    expect(await visibleSettled.count()).toBeGreaterThan(3);
    expect(await rows.last().evaluate(skipped)).toBe(false);
    await expect(rows.last()).not.toHaveAttribute("data-settled");

    await page.mouse.move(1, 1);
    await frames(page);
    await page.evaluate(() => {
      const tracker = window as Window & { hoverLayoutShifts?: number };
      tracker.hoverLayoutShifts = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          tracker.hoverLayoutShifts =
            (tracker.hoverLayoutShifts ?? 0) +
            ((entry as PerformanceEntry & { value?: number }).value ?? 0);
        }
      }).observe({ type: "layout-shift", buffered: false });
    });
    const visibleCount = await visibleSettled.count();
    for (let index = Math.max(0, visibleCount - 4); index < visibleCount; index++) {
      const row = visibleSettled.nth(index);
      await expect(row).toHaveCSS("content-visibility", "visible");
      await row.hover();
      await frames(page);
      await expect(row).toHaveCSS("content-visibility", "visible");
    }
    expect(
      await page.evaluate(
        () => (window as Window & { hoverLayoutShifts?: number }).hoverLayoutShifts,
      ),
    ).toBe(0);

    // A reply streams: the reader stays at the bottom, the rows above it do not move, and the
    // final text shows once the stream ends.
    const live = transcript.locator('.chat-row[data-kind="prompt"]').last();
    const liveTop = () => live.evaluate((row) => (row as HTMLElement).offsetTop);
    const before = await liveTop();
    for (let chunk = 0; chunk < 60; chunk++) {
      await page.evaluate(
        (chunk) =>
          window.longChat.stream(chunk % 12 === 11 ? `word ${chunk}.\n\n` : `word ${chunk} `),
        chunk,
      );
      if (chunk % 3 === 0) {
        await frames(page);
        expect(await fromBottom()).toBeLessThanOrEqual(2);
      }
    }
    // Several chunks arrive within one frame.
    await page.evaluate(() => {
      for (let chunk = 0; chunk < 10; chunk++) window.longChat.stream(` tail ${chunk}`);
    });
    await frames(page);
    const reply = transcript.getByRole("article", { name: "Assistant" }).last();
    await expect(reply).toContainText("word 59");
    await expect(reply).toContainText("tail 9");
    const shown = await reply.locator(".chat-markdown").innerText();
    const streamed = await page.evaluate(() => window.longChat.streamed());
    expect(shown.replace(/\s+/g, " ").trim()).toBe(streamed.replace(/\s+/g, " ").trim());
    expect(await liveTop()).toBe(before);
    expect(await fromBottom()).toBeLessThanOrEqual(2);

    // Jump to a message far above: it is shown and focused, and following stops.
    const target = await page.evaluate(() => window.longChat.promptIndex(60));
    await page.evaluate((index) => window.longChat.jump(index), target);
    const message = transcript.locator(`[data-event-index="${target}"]`);
    await expect(message).toBeInViewport();
    await expect(message).toBeFocused();
    await expect(message).toContainText("Question 60");
    const jump = page.getByRole("button", { name: "Jump to latest" });
    await expect(jump).toBeVisible();

    // The prompt meets the header without moving its text or resizing the conversation.
    const bubble = message.locator(".user-prompt-text");
    const approach = async (distance: number) => {
      await bubble.evaluate((element, distance) => {
        const viewport = element.closest(".chat-transcript");
        const turn = element.closest(".chat-turn");
        if (!viewport || !turn) throw new Error("Missing chat turn");
        viewport.scrollTop +=
          turn.getBoundingClientRect().top - viewport.getBoundingClientRect().top - distance;
      }, distance);
      await frames(page);
      return bubble.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const text = document.createRange();
        text.selectNodeContents(element);
        return {
          width: box.width,
          textLeft: text.getBoundingClientRect().left,
          top: [style.borderTopLeftRadius, style.borderTopRightRadius],
          bottom: [style.borderBottomLeftRadius, style.borderBottomRightRadius],
        };
      });
    };
    const beforePin = await height();
    const resting = await approach(32);
    expect(resting.top).toEqual(["3px", "3px"]);
    expect(await approach(12)).toEqual({
      ...resting,
      width: resting.width + 24,
      top: ["1.5px", "1.5px"],
    });
    const pinned = { ...resting, width: resting.width + 48, top: ["0px", "0px"] };
    expect(await approach(-4)).toEqual(pinned);
    expect(await approach(-32)).toEqual(pinned);
    expect(await approach(32)).toEqual(resting);
    expect(await height()).toBe(beforePin);

    // Scrolling up through skipped rows moves the content by exactly the scrolled distance.
    for (let step = 0; step < 8; step++) {
      const moved = await transcript.evaluate(async (element) => {
        const view = element.getBoundingClientRect();
        // The first row whose top is in view, so it is rendered, not skipped.
        const anchor = [...element.querySelectorAll(".chat-row")].find(
          (row) => row.getBoundingClientRect().top >= view.top + 100,
        );
        if (!anchor) return { found: false, delta: 0, scrolled: 0 };
        const top = anchor.getBoundingClientRect().top;
        const start = element.scrollTop;
        element.scrollTop = start - 400;
        for (let frame = 0; frame < 3; frame++)
          await new Promise((done) => requestAnimationFrame(() => done(undefined)));
        return {
          found: true,
          delta: anchor.getBoundingClientRect().top - top,
          scrolled: start - element.scrollTop,
        };
      });
      expect(moved.found).toBe(true);
      expect(Math.abs(moved.delta - moved.scrolled)).toBeLessThanOrEqual(1);
    }

    // Reaching the top loads older history above, and the reader stays on the row they read.
    const first = rows.first();
    const firstId = await first.getAttribute("data-row");
    await transcript.evaluate((element) => element.scrollTo(0, 0));
    await expect.poll(() => page.evaluate(() => window.longChat.loadedEarlier())).toBe(true);
    await frames(page);
    const kept = transcript.locator(`[data-row="${firstId}"]`);
    await expect(kept).toBeInViewport();
    expect(
      await kept.evaluate(
        (row, view) => row.getBoundingClientRect().top - (view?.getBoundingClientRect().top ?? 0),
        await transcript.elementHandle(),
      ),
    ).toBeLessThan(200);
    // A message that moved with the older history is still found by its new event index.
    const moved = await page.evaluate(() => window.longChat.promptIndex(60));
    expect(moved).toBeGreaterThan(target);
    await page.evaluate((index) => window.longChat.jump(index), moved);
    await expect(transcript.locator(`[data-event-index="${moved}"]`)).toBeInViewport();

    // One control returns to the newest row and following resumes.
    await jump.click();
    await expect(jump).toHaveCount(0);
    await frames(page);
    expect(await fromBottom()).toBeLessThanOrEqual(2);
    await page.evaluate(() => window.longChat.stream(" after"));
    await frames(page);
    expect(await fromBottom()).toBeLessThanOrEqual(2);
    // One page scroll: the transcript is the only scroll area.
    const scrollers = await page.evaluate(
      () =>
        [...document.querySelectorAll("*")].filter((node) => {
          const style = getComputedStyle(node);
          return /(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight;
        }).length,
    );
    expect(scrollers).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await app?.close().catch(() => {});
    await rm(directory, { recursive: true, force: true });
  }
});
