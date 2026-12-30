import { appendFile, mkdir, readdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { TabDragGroup } from "../../src/renderer/tab-drag.js";
import { PROCESS_CONDITION_WAIT_MS } from "../support/budgets.js";
import { openCampaigns, openSettingsPage, showView } from "./browser-actions.js";

async function openTasks(page: Page, directory: string) {
  const campaigns = await openCampaigns(page);
  await page.getByRole("button", { name: "Create Campaign", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create Campaign" });
  await dialog.getByLabel("What do you want to do?").fill("Export orders as CSV");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(
    campaigns.getByRole("button", { name: /^Orders export, Open Campaign Manager/ }),
  ).toBeVisible();
  const roots = (await readdir(directory, { recursive: true })).filter(
    (path) => basename(path) === "tasks" && path.includes("Campaigns"),
  );
  expect(roots).toHaveLength(1);
  const root = roots[0];
  if (!root) throw new Error("Missing task directory");
  const ids = ["a", "b", "c", "d"];
  for (const id of ids) {
    const folder = join(directory, root, id);
    await mkdir(folder);
    const title = `Export ${id}`;
    await writeFile(
      join(folder, "task.json"),
      JSON.stringify({ format: 1, id, title, status: "open" }),
    );
  }
  for (const id of ids) {
    const title = `Export ${id}`;
    const row = campaigns.getByRole("button", { name: new RegExp(`^${title}`) });
    await row.click({ timeout: PROCESS_CONDITION_WAIT_MS });
    await expect(page.getByRole("tab", { name: title, exact: true })).toBeVisible();
  }
}

async function openGroup(page: Page, directory: string, group: TabDragGroup) {
  if (group === "document") return openTasks(page, directory);
  if (group === "sidecar") {
    for (const name of ["Files", "Changes", "Memory Recall", "Subagents"] as const)
      await showView(page, name);
    return;
  }
  await page.locator("[data-chat-tab]").dblclick();
  for (const name of ["Appearance", "Archive", "Commands"]) {
    await openSettingsPage(page, name);
    await page.getByRole("tab", { name, exact: true }).dblclick();
  }
}

function frames(page: Page) {
  return page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

function record(data: unknown) {
  return appendFile(test.info().outputPath("stops.jsonl"), `${JSON.stringify(data)}\n`);
}

// Decode both screenshots in Chromium. A computed color cannot reveal clipping or a
// stroke that blends into its background. The selected destination includes both
// endpoints of the stroke, including the entire intersection with its top bar.
async function pixels(
  page: Page,
  painted: Buffer,
  suppressed: Buffer,
  offset: number,
  barHeight: number,
) {
  return page.evaluate(
    async ([first, second, left, bar]) => {
      const decode = async (png: string) => {
        const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
        const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const { width, height } = image;
        const ctx = new OffscreenCanvas(width, height).getContext("2d");
        if (!ctx) throw new Error("Missing 2D canvas context");
        ctx.drawImage(image, 0, 0);
        image.close();
        return ctx.getImageData(0, 0, width, height);
      };
      const a = await decode(first);
      const b = await decode(second);
      const luminance = (data: Uint8ClampedArray, i: number) => {
        const linear = (value: number) => {
          const v = value / 255;
          return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        };
        return (
          0.2126 * linear(Number(data[i])) +
          0.7152 * linear(Number(data[i + 1])) +
          0.0722 * linear(Number(data[i + 2]))
        );
      };
      let changed = 0;
      let minContrast = Infinity;
      let bodyContrast = Infinity;
      let barContrast = Infinity;
      const paint = new Set<string>();
      const barPixels = new Set<string>();
      const bodyPixels = new Set<string>();
      let outside = 0;
      const scale = devicePixelRatio;
      const margin = bar ? 0 : scale;
      for (let y = margin; y < a.height - margin; y++) {
        for (let x = 0; x < a.width; x++) {
          const i = 4 * (y * a.width + x);
          const l = luminance(a.data, i);
          const r = luminance(b.data, i);
          if (x >= left * scale && x < (left + 2) * scale) {
            if (l !== r) changed++;
            const contrast = (Math.max(l, r) + 0.05) / (Math.min(l, r) + 0.05);
            minContrast = Math.min(minContrast, contrast);
            const onBar = y < bar * scale;
            if (onBar) barContrast = Math.min(barContrast, contrast);
            else bodyContrast = Math.min(bodyContrast, contrast);
            if (bar) {
              paint.add(a.data.subarray(i, i + 4).join(","));
              (onBar ? barPixels : bodyPixels).add(b.data.subarray(i, i + 4).join(","));
            }
          } else if (l !== r) outside++;
        }
      }
      return {
        changed,
        outside,
        minContrast,
        scale,
        expected: 2 * scale * (a.height - 2 * margin),
        bodyContrast,
        intersection: bar
          ? {
              barContrast,
              paint: [...paint],
              barPixels: [...barPixels],
              bodyPixels: [...bodyPixels],
            }
          : null,
      };
    },
    [painted.toString("base64"), suppressed.toString("base64"), offset, barHeight] as const,
  );
}

async function checkLine(
  page: Page,
  target: Locator,
  edge: "before" | "after",
  stop: string,
  previous: number | undefined,
  selected: boolean,
) {
  await expect(page.locator(".chat-tab[data-drop]")).toHaveCount(1);
  await expect(target).toHaveAttribute("data-drop", edge);
  const box = await target.evaluate((tab) => {
    const style = getComputedStyle(tab, "::after");
    const rect = tab.getBoundingClientRect();
    const bar = getComputedStyle(tab, "::before");
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      height: rect.height,
      lineHeight: style.height,
      width: style.width,
      color: style.backgroundColor,
      selection: tab.hasAttribute("data-selected")
        ? {
            height: bar.height,
            top: bar.top,
            left: bar.left,
            right: bar.right,
            color: bar.backgroundColor,
          }
        : null,
    };
  });
  expect(box.width).toBe("2px");
  expect(box.lineHeight).toBe(`${box.height}px`);
  if (selected) {
    expect(box.selection, stop).toMatchObject({
      height: "3px",
      top: "0px",
      left: "0px",
      right: "0px",
    });
    expect(box.height).toBe(40);
  }
  const x = Math.round(edge === "before" ? box.left : box.right - 2);
  // Include the previous edge on a sweep. Only the two new columns may change.
  const start = Math.min(x, previous ?? x) - 12;
  const clip = {
    x: start,
    y: Math.round(box.top),
    width: Math.max(x, previous ?? x) + 14 - start,
    height: box.height,
  };
  const capture = (suffix: string) =>
    page.screenshot({
      clip,
      scale: "device",
      path: test.info().outputPath(`${stop}-${suffix}.png`),
    });
  const painted = await capture("painted");
  const sheet = await page.evaluateHandle(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(".chat-tab[data-drop]::after { background: transparent !important }");
    document.adoptedStyleSheets.push(sheet);
    return sheet;
  });
  let suppressed: Buffer;
  try {
    await frames(page);
    suppressed = await capture("suppressed");
  } finally {
    await sheet.evaluate((s) => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((item) => item !== s);
    });
    await sheet.dispose();
    await frames(page);
  }
  const metrics = await pixels(page, painted, suppressed, x - start, selected ? 3 : 0);
  await record({ stop, edge, box, clip, x, previous, ...metrics });
  expect(metrics.changed, stop).toBe(metrics.expected);
  expect(metrics.outside, stop).toBe(0);
  if (selected) {
    expect(metrics.expected).toBe(80 * metrics.scale ** 2);
    expect(metrics.bodyContrast, stop).toBeGreaterThanOrEqual(3);
  } else {
    expect(metrics.minContrast, stop).toBeGreaterThanOrEqual(3);
  }
  expect(box.color).not.toBe("rgba(0, 0, 0, 0)");
  return { x, intersection: metrics.intersection };
}

export async function checkTabInsertion(
  page: Page,
  directory: string,
  group: TabDragGroup,
  theme: string,
) {
  await page.getByRole("button", { name: "Commands", exact: true }).click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByRole("combobox").fill(theme);
  await palette.getByRole("option", { name: new RegExp(`Theme: ${theme}`) }).click();
  await expect(page.locator(":root")).toHaveAttribute("data-color-scheme", theme.toLowerCase());
  await openGroup(page, directory, group);
  const tabs = page.locator(`.chat-tab[data-tab-group="${group}"]`);
  await expect(tabs).toHaveCount(4);
  for (const tab of await tabs.all()) await expect(tab).toBeInViewport({ ratio: 1 });
  await tabs.first().getByRole("tab").press("ArrowRight");
  const focus = tabs.nth(1).getByRole("tab");
  await expect(focus).toBeFocused();
  await frames(page);
  await focus.screenshot({ path: test.info().outputPath("focus.png") });
  const trace = await observeStrip(page);
  const initial = await trace.evaluate((t) => t.orders());
  const ids = initial[group];
  expect(new Set(ids).size).toBe(4);
  const focusStyle = await focus.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      label: el.textContent,
      visible: el.matches(":focus-visible"),
      outline: style.outline,
      offset: style.outlineOffset,
    };
  });
  await record({ group, theme, ids, focus: focusStyle, initial });
  expect(focusStyle.visible).toBe(true);
  type Finish = "selected" | "cancel" | "sweep" | "self" | "exit" | "return" | "drop";
  async function gesture(
    name: string,
    from: 0 | 3,
    path: number[],
    finish: Finish,
    result = "ABCD",
  ) {
    const right = from === 0;
    const source = tabs.nth(from);
    // A1 and the selected-destination sweep retain D from setup. Neither selects A.
    const destination = tabs.nth(3);
    if (finish === "selected") {
      await expect(destination).toHaveAttribute("data-selected", "true");
    } else if (name !== "A1") {
      await source.getByRole("tab").click();
      await expect(source).toHaveAttribute("data-selected", "true");
      await source.evaluate(async (el) => {
        await Promise.all(el.getAnimations().map((animation) => animation.finished));
      });
      await frames(page);
    }
    for (const tab of await tabs.all()) await expect(tab).toBeInViewport({ ratio: 1 });
    const baseline = await trace.evaluate((t) => t.reset());
    expect(baseline[group], name).toEqual(ids);
    await record({ name, baseline, from });
    const order = (letters: string) => ({
      ...baseline,
      [group]: [...letters].map((letter) => ids["ABCD".indexOf(letter)]),
    });
    const boxes = await tabs.evaluateAll((nodes) =>
      nodes.map((node) => {
        const { x, width, y, height, bottom } = node.getBoundingClientRect();
        return { x, width, y: y + height / 2, bottom };
      }),
    );
    const move = async (index: number, fraction: number, below = 0) => {
      const box = boxes[index];
      if (!box) throw new Error("Missing target tab");
      await page.mouse.move(box.x + box.width * fraction, below ? box.bottom + below : box.y, {
        steps: 6,
      });
      await frames(page);
    };

    const opacity = await source.evaluate((el) => getComputedStyle(el).opacity);
    const start = boxes[from];
    if (!start) throw new Error("Missing source tab");
    const x = start.x + start.width * 0.35;
    await page.mouse.move(x, start.y);
    await page.mouse.down();
    await page.mouse.move(x + (right ? 16 : -16), start.y);
    await frames(page);
    await expect(source).toHaveCSS("opacity", "0.5");
    await expect(source).toHaveAttribute("data-dragging", "true");
    const intersections: NonNullable<Awaited<ReturnType<typeof checkLine>>["intersection"]>[] = [];
    let previous: number | undefined;
    const preview = async (index: number, step: string) => {
      const after = right && index === 3;
      const target = right && !after ? index + 1 : index;
      if (finish === "selected") await expect(destination).toHaveAttribute("data-selected", "true");
      const line = await checkLine(
        page,
        tabs.nth(target),
        after ? "after" : "before",
        step,
        previous,
        finish === "selected" && target === 3,
      );
      previous = line.x;
      if (line.intersection) intersections.push(line.intersection);
      const state = await trace.evaluate((t) => t.snapshot());
      await record({
        step,
        orders: state.orders,
        changes: state.changes,
        opacity: await source.evaluate((el) => getComputedStyle(el).opacity),
      });
      expect(state.orders, step).toEqual(baseline);
      expect(state.changes, step).toEqual([]);
      await expect(source).toHaveCSS("opacity", "0.5");
    };
    const noLine = async (step: string) => {
      await expect(page.locator(".chat-tab[data-drop]")).toHaveCount(0);
      await expect(source).toHaveAttribute("data-dragging", "true");
      const orders = await trace.evaluate((t) => t.orders());
      await record({ step, orders, marker: null });
      expect(orders, step).toEqual(baseline);
      previous = undefined;
    };
    for (const index of path) {
      await move(index, right ? 0.77 : 0.23);
      const step = name === "A1" ? name : `${name}-${"ABCD"[index]}`;
      await preview(index, step);
      if (finish === "sweep" && index === path[0]) {
        // The adjacent tab's main button and Close button share one destination.
        const eventCount = await trace.evaluate((t) => t.events.length);
        const close = await tabs.nth(index).locator(".chat-tab-close").boundingBox();
        if (!close) throw new Error("Missing close button");
        await page.mouse.move(close.x + close.width / 2, start.y, { steps: 4 });
        await frames(page);
        await preview(index, `${step}-close`);
        expect(
          await trace.evaluate(
            (t, offset) => t.events.slice(offset).some((e) => e.type === "dragenter" && e.close),
            eventCount,
          ),
        ).toBe(true);
      }
    }
    if (finish === "self") {
      await move(0, 0.35);
      await noLine("A4-source");
    }
    if (finish === "exit" || finish === "return") {
      await move(3, 0.77, 155);
      await noLine(`${name}-outside`);
      if (finish === "return") {
        // Chromium sends dragenter on re-entry. Move again inside B to get dragover.
        await move(1, 0.7);
        await move(1, 0.77);
        await preview(1, `${name}-reentry`);
        await move(1, 0.77, 155);
        await noLine(`${name}-outside-again`);
      }
    }
    const cancel = finish === "cancel" || finish === "sweep" || finish === "selected";
    const cleanup = async (stage: string) => {
      await expect(page.locator(".chat-tab:is([data-drop],[data-dragging])")).toHaveCount(0);
      const expected = order(result);
      const moved = tabs.nth(result.indexOf(right ? "A" : "D"));
      for (const frame of [0, 1]) {
        const state = await trace.evaluate((t) => t.snapshot());
        const restored = await moved.evaluate((el) => getComputedStyle(el).opacity);
        await record({ name, stage, frame, opacity, restored, ...state });
        expect(state.flags).toBe(0);
        expect(restored).toBe(opacity);
        expect(state.orders).toEqual(expected);
        expect(state.changes).toEqual(result === "ABCD" ? [] : [expected]);
        const events = state.events.map((e) => e.type).filter((type) => type !== "dragenter");
        expect(events).toEqual(
          cancel || finish === "exit" || finish === "return"
            ? ["dragstart", "dragend"]
            : ["dragstart", "drop", "dragend"],
        );
        await frames(page);
      }
    };
    if (cancel) {
      await page.keyboard.press("Escape");
      await cleanup("escape");
    }
    await page.mouse.up();
    await cleanup("released");
    if (finish === "selected") {
      await expect(destination).toHaveAttribute("data-selected", "true");
      // Verify both edges against the actual uncovered bar and body. The single
      // solid color per theme must reach the black/white endpoint on every pixel.
      const dark = theme === "Dark";
      const bar = dark ? 168 : 89;
      const body = group === "sidecar" ? (dark ? 33 : 247) : dark ? 22 : 255;
      const gray = (value: number) => [`${value},${value},${value},255`];
      const luminance = ((bar / 255 + 0.055) / 1.055) ** 2.4;
      const best = dark ? 1.05 / (luminance + 0.05) : (luminance + 0.05) / 0.05;
      expect(intersections).toHaveLength(2);
      for (const sample of intersections) {
        expect(sample.barPixels).toEqual(gray(bar));
        expect(sample.bodyPixels).toEqual(gray(body));
        expect(sample.barContrast).toBeCloseTo(best, 12);
        expect(sample.paint).toEqual(gray(dark ? 255 : 0));
      }
    }
    // Reset through the existing keyboard path, outside the measured drag.
    for (let i = result.indexOf(right ? "A" : "D"); i !== from; i += right ? -1 : 1) {
      await tabs
        .nth(i)
        .getByRole("tab")
        .press(right ? "Alt+ArrowLeft" : "Alt+ArrowRight");
    }
    await frames(page);
    expect(await trace.evaluate((t) => t.orders())).toEqual(baseline);
  }

  await gesture("A1", 0, [1], "cancel");
  await gesture("A2-selected-D", 0, [1, 2, 3], "selected");
  await gesture("A2-right", 0, [1, 2, 3], "sweep");
  await gesture("A2-left", 3, [2, 1, 0], "sweep");
  await gesture("A3-before-D", 0, [1, 2], "drop", "BCAD");
  await gesture("A3-after-D", 0, [1, 2, 3], "drop", "BCDA");
  await gesture("A3-before-B", 3, [2, 1], "drop", "ADBC");
  await gesture("A3-before-A", 3, [2, 1, 0], "drop", "DABC");
  await gesture("A4", 0, [1], "self");
  await gesture("A5-cancel", 0, [1, 2, 3], "cancel");
  await gesture("A5-retry", 0, [1, 2], "drop", "BCAD");
  await gesture("A6-return", 0, [1, 2, 3], "return");
  await gesture("A6-exit", 0, [1, 2, 3], "exit");
}

// Observe real DOM transitions, including any reorder before release or in a neighboring strip.
function observeStrip(page: Page) {
  return page.evaluateHandle(() => {
    const orders = () => {
      const groups: Record<TabDragGroup, string[]> = { tab: [], document: [], sidecar: [] };
      for (const tab of document.querySelectorAll<HTMLElement>(".chat-tab[data-tab-group]")) {
        const d = tab.querySelector<HTMLElement>('[role="tab"]')?.dataset;
        if (!d) throw new Error("Missing tab button");
        const id = d.chatTab ?? d.pageTab ?? d.documentTab ?? d.sidecarTab;
        if (!id) throw new Error("Missing tab ID");
        groups[tab.dataset.tabGroup as TabDragGroup].push(id);
      }
      return groups;
    };
    let before = orders();
    const changes: (typeof before)[] = [];
    const events: { type: string; close: boolean; x: number; y: number }[] = [];
    for (const type of ["dragstart", "dragenter", "drop", "dragend"]) {
      document.addEventListener(
        type,
        (event) => {
          const { clientX: x, clientY: y } = event as DragEvent;
          events.push({
            type,
            x,
            y,
            close: !!(event.target as Element).closest(".chat-tab-close"),
          });
        },
        true,
      );
    }
    new MutationObserver(() => {
      const next = orders();
      if (JSON.stringify(next) !== JSON.stringify(before)) changes.push(next);
      before = next;
    }).observe(document.body, { subtree: true, childList: true });
    return {
      orders,
      events,
      reset() {
        changes.length = events.length = 0;
        before = orders();
        return before;
      },
      snapshot: () => ({
        orders: orders(),
        events,
        changes,
        flags: document.querySelectorAll(".chat-tab:is([data-drop],[data-dragging])").length,
      }),
    };
  });
}
