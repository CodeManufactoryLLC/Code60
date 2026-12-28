import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { KeyEntryForm, ReadOnlyKeyRow } from "../src/renderer/openrouter-key.js";
import { openChat, openSettingsPage } from "./fixtures/browser-actions.js";
import { browserApp, createDatabase, onboard, openProject } from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";

// Issue #1087, group 2: overlays open and update in their final layout. Each test records what
// every animation frame paints, from before the surface opens until it has settled.

/** The recorder: one entry per frame, read by `measure`. */
const RECORDER = (measure: () => unknown) => {
  const w = window as unknown as { __frames: unknown[]; __recording: boolean };
  w.__frames = [];
  w.__recording = true;
  const tick = () => {
    if (!w.__recording) return;
    w.__frames.push(measure());
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};
// Source text runs through the debugging protocol, which the page's content security policy
// does not govern, so no page code has to evaluate strings.
const recorderSource = (measure: () => unknown) => `(${RECORDER})(${measure})`;
async function record(page: Page, measure: () => unknown) {
  await page.evaluate(recorderSource(measure));
}
async function frames<T>(page: Page): Promise<T[]> {
  return page.evaluate(() => {
    const w = window as unknown as { __frames: unknown[]; __recording: boolean };
    w.__recording = false;
    return w.__frames as T[];
  });
}
/** Waits until `settled` has held for `count` frames in a row. */
async function settle(page: Page, settled: () => boolean, count = 30) {
  // Polling evaluates a function; a source string would need eval, which the page refuses.
  await page.evaluate(`window.__settled = 0; window.__holds = ${settled}`);
  await page.waitForFunction(
    (count) => {
      const w = window as unknown as { __settled: number; __holds: () => boolean };
      w.__settled = w.__holds() ? w.__settled + 1 : 0;
      return w.__settled >= count;
    },
    count,
    { polling: "raf" },
  );
}

/** What the provider setup dialog paints: its choice list, its box and where focus is. */
const setupFrame = () => {
  const dialog = document.querySelector(".agent-setup-dialog");
  if (!dialog?.closest("dialog")?.matches(":modal")) return null;
  const box = dialog.closest(".cds--modal-container")?.getBoundingClientRect();
  return {
    list: [...dialog.querySelectorAll(".agent-choice-group-title, .agent-choice")]
      .map((item) => item.textContent)
      .join(", "),
    box: box && [box.x, box.y, box.width, box.height].map(Math.round).join(" "),
    focus: document.activeElement?.closest(".agent-choice")?.textContent ?? null,
  };
};

test("provider setup opens on its final choice list with focus on the first provider", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open({
      prepare: async (context) => {
        await context.addInitScript({ content: recorderSource(setupFrame) });
      },
    });
    await expect(page.locator(".agent-setup-dialog")).toBeVisible();
    // The install scan regroups the list into installed and installable providers.
    await expect(page.locator(".agent-choice-group-title").first()).toHaveText(
      "Installed on this machine",
    );
    await settle(page, () => true);
    const firstRun = (await frames<ReturnType<typeof setupFrame>>(page)).filter(Boolean);
    expect(firstRun.length).toBeGreaterThan(10);
    expect(firstRun[0]?.focus).toBeTruthy();
    expect(new Set(firstRun.map((frame) => JSON.stringify(frame)))).toEqual(
      new Set([JSON.stringify(firstRun.at(-1))]),
    );

    await onboard(page);
    await openSettingsPage(page, "Providers");
    await record(page, setupFrame);
    await page
      .locator("#panel-providers")
      .getByRole("button", { name: "Add Provider", exact: true })
      .click();
    await expect(page.locator(".agent-setup-dialog")).toBeVisible();
    await settle(page, () => true);
    const adding = (await frames<ReturnType<typeof setupFrame>>(page)).filter(Boolean);
    // Claude is connected, so the list never shows it, not even before the session arrives.
    expect(adding[0]?.list).not.toContain("Claude");
    expect(adding[0]?.focus).toBeTruthy();
    expect(new Set(adding.map((frame) => JSON.stringify(frame)))).toEqual(
      new Set([JSON.stringify(adding.at(-1))]),
    );
  } finally {
    await fixture.close();
  }
});

test("a dialog step's new focus target takes focus in the frame that step first paints", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    const wizard = page.locator(".agent-setup-dialog");
    await expect(wizard.getByRole("button", { name: "Claude", exact: true })).toBeVisible();
    await record(page, () => {
      const dialog = document.querySelector(".agent-setup-dialog");
      return {
        connected: dialog?.querySelector('[role="status"]')?.textContent === "Claude connected",
        focus: document.activeElement?.textContent ?? null,
      };
    });
    await wizard.getByRole("button", { name: "Claude", exact: true }).click();
    await expect(wizard.getByRole("status")).toHaveText("Claude connected");
    await settle(page, () => document.activeElement?.textContent === "Start using Code60");
    const steps = await frames<{ connected: boolean; focus: string | null }>(page);
    const shown = steps.filter((frame) => frame.connected);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.map((frame) => frame.focus)).toEqual(shown.map(() => "Start using Code60"));
  } finally {
    await fixture.close();
  }
});

test("Ask takes focus in the Relay view in its first painted frame without scrolling anything", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openChat(page);
    await expect(page.getByRole("heading", { level: 1, name: "Relay", exact: true })).toBeVisible();
    await record(page, () => {
      const view = document.querySelector("#relay-view");
      return {
        open: Boolean(view),
        inDrawer: Boolean(view?.contains(document.activeElement)),
        message: document.activeElement?.getAttribute("aria-label") ?? null,
        scrolled: [...document.querySelectorAll("*")].some(
          (element) => element.scrollTop > 0 && !element.closest(".orchestration-chat-page"),
        ),
      };
    });
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    const ask = page.locator("#navigation-sidebar #relay-view");
    await expect(ask.getByRole("textbox", { name: "Message", exact: true })).toBeFocused();
    await settle(page, () => true, 10);
    const open = (
      await frames<{ open: boolean; inDrawer: boolean; message: string; scrolled: boolean }>(page)
    ).filter((frame) => frame.open);
    expect(open.length).toBeGreaterThan(0);
    for (const frame of open)
      expect(frame).toEqual({ open: true, inDrawer: true, message: "Message", scrolled: false });
  } finally {
    await fixture.close();
  }
});

/** Opens Search on a project whose one file makes a long overview, with "cedar" typed in. */
async function searchWithLongOverview(fixture: Awaited<ReturnType<typeof browserApp>>) {
  const project = "cedar";
  const path = join(fixture.directory, project);
  await mkdir(path);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: path });
  // The fake overview quotes the file's match, so a long match gives an overview long enough
  // to start clamped behind Show more.
  const sentence = "The cedar release checklist covers every signed build and its notes.";
  await writeFile(join(path, "README.md"), `# Cedar\n\n${Array(16).fill(sentence).join(" ")}\n`);
  execFileSync("git", ["add", "README.md"], { cwd: path });
  commitFixture(path);
  const { page } = await fixture.open();
  await onboard(page);
  await createDatabase(page, fixture.directory);
  await openChat(page);
  await openProject(page, fixture.directory, project);
  await page.locator("#activity-bar").getByRole("button", { name: "Search", exact: true }).click();
  const panel = page.locator("#search-view");
  const query = panel.getByRole("searchbox", { name: "Query", exact: true });
  await query.fill("cedar");
  const toggle = panel
    .locator(".search-overview")
    .getByRole("button", { name: "Show more", exact: true });
  return { page, query, toggle };
}

test("search counts, results and a long overview arrive without moving or fading", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page, query, toggle } = await searchWithLongOverview(fixture);
    await record(page, () => {
      const box = (element: Element | null | undefined) => {
        const rect = element?.getBoundingClientRect();
        return rect ? [rect.x, rect.y, rect.width, rect.height].map(Math.round).join(" ") : null;
      };
      return {
        // The Result type dropdown: its column, its trigger and its count of selected types.
        types: [".search-types", ".search-types .cds--list-box__field", ".search-types .cds--tag"]
          .map((selector) => box(document.querySelector(`#search-view ${selector}`)))
          .join(", "),
        sort: box(document.querySelector("#search-view .search-sort")),
        overview: box(document.querySelector("#search-view .search-overview")),
        pending: Boolean(document.querySelector("#search-view .search-overview-pending")),
        firstResult: box(document.querySelector("#search-view .search-results > li")),
        // A result or the overview fading in; the loading spinner's turn is not a fade.
        fading: document.getAnimations().some((animation) => {
          const effect = animation.effect as KeyframeEffect | null;
          return (
            effect?.target?.closest?.(".search-results > li, .search-overview") &&
            effect.getKeyframes().some((frame) => "opacity" in frame)
          );
        }),
      };
    });
    await query.press("Enter");
    await expect(toggle).toBeVisible();
    await settle(page, () => true, 10);
    type Frame = {
      types: string;
      sort: string | null;
      overview: string | null;
      pending: boolean;
      firstResult: string | null;
      fading: boolean;
    };
    const all = await frames<Frame>(page);
    const last = all.at(-1);
    expect(last?.pending).toBe(false);
    expect(all.some((frame) => frame.pending)).toBe(true);
    // The Result type dropdown holds its box from before the search to after it: counts and
    // results arriving neither resize it nor move it.
    expect(last?.types).toMatch(/^\d+ \d+ \d+ \d+, \d+ \d+ \d+ \d+, \d+ \d+ \d+ \d+$/);
    expect(new Set(all.map((frame) => frame.types))).toEqual(new Set([last?.types]));
    // The Sort by control appears with the results, in its final place.
    expect(last?.sort).not.toBeNull();
    for (const frame of all.filter((frame) => frame.sort)) expect(frame.sort).toBe(last?.sort);
    // Nothing in Search fades in.
    expect(all.filter((frame) => frame.fading)).toEqual([]);
    // From its first frame, the first result sits where it ends, and the overview's box while it
    // is written is the box of the clamped overview.
    for (const frame of all.filter((frame) => frame.firstResult)) {
      expect(frame.firstResult).toBe(last?.firstResult);
      expect(frame.overview).toBe(last?.overview);
    }
  } finally {
    await fixture.close();
  }
});

// At the narrowest sidebar the wait's label wraps to three lines; the wait must still keep the
// clamped overview's height, so Sort by and the results stay put when the overview arrives.
test("in the narrowest sidebar, Sort by and the results stay put when the overview arrives", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page, query, toggle } = await searchWithLongOverview(fixture);
    await page.getByRole("separator", { name: "Resize sidebar", exact: true }).press("Home");
    await record(page, () => {
      const top = (selector: string) =>
        document.querySelector(`#search-view ${selector}`)?.getBoundingClientRect().top ?? null;
      const edges = (selector: string) => {
        const rect = document.querySelector(`#search-view ${selector}`)?.getBoundingClientRect();
        return rect
          ? {
              top: rect.top,
              bottom: rect.bottom,
              left: rect.left,
              right: rect.right,
              height: rect.height,
            }
          : null;
      };
      return {
        width: document.querySelector("#search-view .search-overview")?.getBoundingClientRect()
          .width,
        pending: Boolean(document.querySelector("#search-view .search-overview-pending")),
        sort: top(".search-sort"),
        firstResult: top(".search-results > li .search-result-title"),
        box: edges(".search-overview-pending"),
        label: edges(".search-overview-pending .piston-loading > span"),
        artwork: edges(".search-overview-pending .piston-loader"),
      };
    });
    await query.press("Enter");
    await expect(toggle).toBeVisible();
    await settle(page, () => true, 10);
    type Edges = { top: number; bottom: number; left: number; right: number; height: number };
    type Frame = {
      width: number | undefined;
      pending: boolean;
      sort: number | null;
      firstResult: number | null;
      box: Edges | null;
      label: Edges | null;
      artwork: Edges | null;
    };
    const all = await frames<Frame>(page);
    const last = all.at(-1);
    expect(last?.pending).toBe(false);
    // The overview spans the narrowest sidebar's 146px of content.
    expect(last?.width).toBeCloseTo(146, 0);
    expect(last?.sort).not.toBeNull();
    expect(last?.firstResult).not.toBeNull();
    // The results were shown while the overview was still being written.
    const placed = all.filter((frame) => frame.sort !== null);
    expect(placed.some((frame) => frame.pending)).toBe(true);
    for (const frame of placed) {
      expect(Math.abs((frame.sort ?? 0) - (last?.sort ?? 0))).toBeLessThan(0.5);
      expect(Math.abs((frame.firstResult ?? 0) - (last?.firstResult ?? 0))).toBeLessThan(0.5);
    }
    // While loading at 146px, the wrapped label fits inside the wait and the artwork stays visible.
    const waiting = all.filter((frame) => frame.pending && frame.box && frame.label);
    expect(waiting.length).toBeGreaterThan(0);
    for (const { width, box, label, artwork } of waiting) {
      expect(width).toBeCloseTo(146, 0);
      if (!box || !label) continue;
      expect(label.top).toBeGreaterThanOrEqual(box.top - 0.5);
      expect(label.bottom).toBeLessThanOrEqual(box.bottom + 0.5);
      expect(label.left).toBeGreaterThanOrEqual(box.left - 0.5);
      expect(label.right).toBeLessThanOrEqual(box.right + 0.5);
      expect(artwork?.height ?? 0).toBeGreaterThanOrEqual(24);
      expect(artwork?.bottom ?? Infinity).toBeLessThanOrEqual(label.top + 0.5);
    }
  } finally {
    await fixture.close();
  }
});

test("the Code60 Agent's key row keeps its height from Checking to key entry", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await onboard(page);
    await openSettingsPage(page, "Providers");
    const row = page.locator("#panel-providers .provider-row").first();
    await expect(row).toBeVisible();
    // The rows as the Providers page renders them, styled by the built app's sheets.
    const loading = renderToStaticMarkup(createElement(ReadOnlyKeyRow, { state: "loading" }));
    const entry = renderToStaticMarkup(
      createElement(KeyEntryForm, {
        status: "missing",
        pending: false,
        error: "",
        onSet: () => {},
        onClear: () => {},
      }),
    );
    const heights = await row.evaluate(
      (element, markup) =>
        markup.map((html) => {
          const holder = document.createElement("div");
          holder.innerHTML = html;
          element.append(holder);
          const height = holder.getBoundingClientRect().height;
          holder.remove();
          return height;
        }),
      [loading, entry],
    );
    expect(heights[0]).toBeGreaterThan(0);
    expect(heights[0]).toBe(heights[1]);
  } finally {
    await fixture.close();
  }
});

test("a dialog opens in its final place, fully shown, with focus already inside", async ({
  browser,
}) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    await onboard(page);
    await record(page, () => {
      const dialog = document.querySelector<HTMLDialogElement>(".code60-modal dialog");
      if (!dialog?.matches(":modal")) return null;
      const box = dialog.getBoundingClientRect();
      return {
        box: [box.x, box.y, box.width, box.height].map(Math.round).join(" "),
        opacity: getComputedStyle(dialog).opacity,
        backdrop: getComputedStyle(dialog, "::backdrop").opacity,
        focus: dialog.contains(document.activeElement)
          ? (document.activeElement?.getAttribute("role") ?? document.activeElement?.tagName)
          : null,
      };
    });
    await page.getByRole("button", { name: "Commands", exact: true }).click();
    const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
    await expect(palette.getByRole("combobox")).toBeFocused();
    await settle(page, () => true, 30);
    const shown = (await frames<{ box: string; opacity: string; backdrop: string }>(page)).filter(
      Boolean,
    );
    expect(shown.length).toBeGreaterThan(10);
    // Every painted frame is the settled one: no slide, no fade of the dialog or its backdrop.
    expect(new Set(shown.map((frame) => JSON.stringify(frame)))).toEqual(
      new Set([JSON.stringify({ ...shown.at(-1), opacity: "1", backdrop: "1" })]),
    );
  } finally {
    await fixture.close();
  }
});

test("the connection status stays put from connecting to connected", async ({ browser }) => {
  const fixture = await browserApp(browser);
  try {
    const { page } = await fixture.open();
    const wizard = page.locator(".agent-setup-dialog");
    await expect(wizard.getByRole("button", { name: "Claude", exact: true })).toBeVisible();
    await record(page, () => {
      const status = document.querySelector(".agent-setup-dialog .agent-connection-status");
      const text = status?.textContent ?? "";
      return text ? { text, top: Math.round(status?.getBoundingClientRect().top ?? 0) } : null;
    });
    await wizard.getByRole("button", { name: "Claude", exact: true }).click();
    await expect(wizard.getByRole("status")).toHaveText("Claude connected");
    await settle(page, () => true, 10);
    const shown = (await frames<{ text: string; top: number }>(page)).filter(Boolean);
    expect(shown.at(-1)?.text).toBe("Claude connected");
    expect(shown.some((frame) => frame.text !== "Claude connected")).toBe(true);
    expect(new Set(shown.map((frame) => frame.top))).toEqual(new Set([shown.at(-1)?.top]));
  } finally {
    await fixture.close();
  }
});
