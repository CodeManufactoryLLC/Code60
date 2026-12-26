import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { loadedProjects } from "../src/bridge/index.js";
import { openNavigation, openProjectsView, openSystem } from "./fixtures/browser-actions.js";
import { browserApp, createDatabase, onboard, openProject } from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";
import { NAVIGATION_JOURNEY_BUDGET_MS, NAVIGATION_SETTLE_BUDGET_MS } from "./support/budgets.js";

/**
 * Navigation performance ratchet.
 *
 * A project with a large saved history is opened in the real gateway and renderer, then a fixed
 * sidebar journey is measured step by step. The assertions use counts that do not depend on
 * machine speed: saved transcripts read, bytes received and React components rendered inside
 * pages that stay hidden. Timings are reported for diagnosis only.
 *
 * The chat history sidebar shows beside every page, so its renders are visible work, counted on
 * their own and held to a budget just above what it needs.
 *
 * Every metric is compared with test/navigation-performance.baseline.json. A step that gets worse
 * fails. A step that gets much better also fails until the baseline is lowered, so an improvement
 * cannot be lost again later. To record new values, run this test with
 * CODE60_UPDATE_NAVIGATION_BASELINE=1 and commit the updated file.
 */

const SEEDED_RUNS = 24;
const MESSAGES_PER_RUN = 160;
const MESSAGE_TEXT = "Seeded transcript line for navigation performance. ".repeat(20);
/** React commits and requests must both be quiet this long before a step counts as settled. */
const QUIET_MS = 1_500;
const BASELINE = resolve("test/navigation-performance.baseline.json");
/** The render key of the chat history sidebar, which shows beside every page. */
const SIDEBAR = "sidebar";
/** Components one render of the sidebar's whole chat history takes in this journey. */
const SIDEBAR_HISTORY_RENDER = 45;

interface StepMetrics {
  /** `events` reads of saved run transcripts started by the step. */
  transcriptReads: number;
  /** Response bytes from every application operation the step started, in KiB. */
  responseKiB: number;
  /** React components rendered inside pages that were hidden both before and after the step. */
  hiddenRenders: number;
  /** React components rendered inside the chat history sidebar. */
  sidebarRenders: number;
}
interface StepReport extends StepMetrics {
  step: string;
  operations: Record<string, number>;
  renders: Record<string, number>;
  commits: number;
  /** Diagnostic only: click handler time from the Event Timing API. */
  clickProcessingMs: number | null;
  /** Diagnostic only: from the click until the destination panel stopped being hidden. */
  panelVisibleMs: number | null;
}
/**
 * Commit counts are recorded but not compared: backend responses that land inside a step may be
 * batched into one React commit or split across two, depending on timing.
 */
type Baseline = Record<string, StepMetrics & { commits: number }>;

/**
 * Destinations in journey order. `again` re-clicks the page that is already open; `hub` opens a
 * page from the Settings page that lists it; `header` opens one from its icon in the header;
 * `project` opens a project's page from the Primary Sidebar's Projects view, shown outside the
 * timed span; and `history` opens a conversation from the chat history sidebar (Relay, as the
 * Chats row did).
 *
 * Since the Projects view (sidebar task 5), the `projects` and `projects-return` steps time a
 * click on the project's row in that view, not the header Projects icon they timed before (the
 * icon now only changes the sidebar). Their numbers before and after that change measure
 * different clicks and are not to be compared with each other. The baseline file is JSON, so
 * this note lives here and not in it.
 */
const journey = [
  { step: "projects", tab: "heavy", panel: "panel-projects", project: true },
  // Search is a Primary Sidebar view, so its step shows the view, not a page.
  { step: "search", tab: "Search", panel: "search-view", header: true },
  { step: "search-again", tab: "Search", panel: "search-view", header: true },
  { step: "usage", tab: "Usage", panel: "panel-usage", hub: true },
  { step: "chat", tab: "Relay", panel: "panel-chat", history: true },
  { step: "projects-return", tab: "heavy", panel: "panel-projects", project: true },
] as const;

/**
 * Installed before the renderer loads. A React DevTools hook observes every commit, including in
 * production builds, and a fetch wrapper attributes requests to application operations.
 */
function installProbe(quietMs: number) {
  type Fiber = {
    tag: number;
    flags: number;
    child: Fiber | null;
    sibling: Fiber | null;
    alternate: Fiber | null;
    stateNode: unknown;
  };
  const components = new Set([0, 1, 11, 14, 15]);
  const PERFORMED_WORK = 1;
  const HOST_COMPONENT = 5;
  // Serialized into the page, so it cannot read SIDEBAR from this module.
  const SIDEBAR_KEY = "sidebar";
  const probe = {
    recording: false,
    inflight: 0,
    lastActivity: performance.now(),
    commits: 0,
    renders: {} as Record<string, number>,
    operations: [] as { operation: string; action?: string; bytes: number }[],
    clickStart: null as number | null,
    clickProcessing: null as number | null,
    panelVisible: null as number | null,
    target: "",
    before: "",
    quietMs,
    begin(target: string) {
      probe.recording = true;
      probe.commits = 0;
      probe.renders = {};
      probe.operations = [];
      probe.clickStart = null;
      probe.clickProcessing = null;
      probe.panelVisible = null;
      probe.target = target;
      probe.before =
        document.querySelector<HTMLElement>(".page-panel:not([hidden])")?.id ?? "unknown";
    },
    settled() {
      return probe.inflight === 0 && performance.now() - probe.lastActivity >= probe.quietMs;
    },
    end() {
      probe.recording = false;
      return {
        before: probe.before,
        commits: probe.commits,
        renders: probe.renders,
        operations: probe.operations,
        clickProcessing: probe.clickProcessing,
        panelVisible:
          probe.clickStart !== null && probe.panelVisible !== null
            ? probe.panelVisible - probe.clickStart
            : null,
      };
    },
  };
  const count = (root: { current: Fiber }) => {
    const stack: [Fiber | null, string | null][] = [[root.current.child, null]];
    while (stack.length > 0) {
      const [fiber, panel] = stack.pop() as [Fiber | null, string | null];
      if (!fiber) continue;
      if (fiber.sibling) stack.push([fiber.sibling, panel]);
      const node = fiber.stateNode as { id?: unknown } | null;
      // The chat history sidebar shows beside every page, so its renders are visible work.
      const here =
        fiber.tag === HOST_COMPONENT &&
        typeof node?.id === "string" &&
        (node.id.startsWith("panel-") || node.id === "navigation-sidebar")
          ? node.id === "navigation-sidebar"
            ? SIDEBAR_KEY
            : node.id
          : panel;
      const previous = fiber.alternate;
      if (
        components.has(fiber.tag) &&
        (previous === null || (fiber.flags & PERFORMED_WORK) === PERFORMED_WORK)
      ) {
        const key = here ?? "shell";
        probe.renders[key] = (probe.renders[key] ?? 0) + 1;
      }
      // A child list shared with the previous tree was reused without rendering.
      if (fiber.child && !(previous && previous.child === fiber.child))
        stack.push([fiber.child, here]);
    }
  };
  const renderers = new Map<number, unknown>();
  Object.defineProperty(window, "__REACT_DEVTOOLS_GLOBAL_HOOK__", {
    configurable: true,
    value: {
      renderers,
      supportsFiber: true,
      isDisabled: false,
      checkDCE() {},
      inject(renderer: unknown) {
        renderers.set(renderers.size + 1, renderer);
        return renderers.size;
      },
      onScheduleFiberRoot() {},
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      onCommitFiberRoot(_id: number, root: { current: Fiber }) {
        probe.lastActivity = performance.now();
        if (!probe.recording) return;
        probe.commits++;
        count(root);
      },
    },
  });
  const fetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    probe.inflight++;
    probe.lastActivity = performance.now();
    let operation = "other";
    let action: string | undefined;
    try {
      const body = JSON.parse(String(init?.body)) as {
        operation?: string;
        value?: { type?: unknown };
      };
      operation = body.operation ?? "other";
      if (operation === "action" && typeof body.value?.type === "string") action = body.value.type;
    } catch {
      // Requests without a JSON body are counted as "other".
    }
    const recording = probe.recording;
    try {
      const response = await fetch(input, init);
      const bytes = recording ? (await response.clone().text()).length : 0;
      if (recording) probe.operations.push({ operation, ...(action ? { action } : {}), bytes });
      return response;
    } finally {
      probe.inflight--;
      probe.lastActivity = performance.now();
    }
  };
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as PerformanceEventTiming[]) {
      const tab = (entry.target as Element | null)?.closest?.(
        '[role="tab"], .product-utilities button',
      );
      if (!probe.recording || entry.name !== "click" || tab?.id !== probe.target) continue;
      probe.clickStart = entry.startTime;
      probe.clickProcessing = entry.processingEnd - entry.processingStart;
    }
  }).observe({ type: "event", durationThreshold: 16 } as PerformanceObserverInit);
  new MutationObserver((records) => {
    for (const record of records) {
      const panel = record.target as HTMLElement;
      if (probe.recording && probe.panelVisible === null && !panel.hidden)
        if (panel.classList.contains("page-panel")) probe.panelVisible = performance.now();
    }
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
  Object.defineProperty(window, "__navigationPerformance", { value: probe });
}

type Probe = {
  begin(target: string): void;
  settled(): boolean;
  end(): {
    before: string;
    commits: number;
    renders: Record<string, number>;
    operations: { operation: string; action?: string; bytes: number }[];
    clickProcessing: number | null;
    panelVisible: number | null;
  };
};
// These are evaluated in the page, so each call names the probe itself.

/**
 * Checks on every frame, inside the page. Header metrics are read every two seconds, so a page is
 * quiet for only the last half second between two reads. A check once a second, as `expect.poll`
 * makes, can miss that half second many times over; the step then runs on until unrelated
 * background work, such as the health probe each minute, lands inside it and is counted.
 */
const waitUntilSettled = (page: Page) =>
  page.waitForFunction(
    () =>
      (window as unknown as { __navigationPerformance: Probe }).__navigationPerformance.settled(),
    undefined,
    { polling: "raf", timeout: NAVIGATION_SETTLE_BUDGET_MS },
  );
const begin = (page: Page, target: string) =>
  page.evaluate(
    (id) =>
      (window as unknown as { __navigationPerformance: Probe }).__navigationPerformance.begin(id),
    target,
  );
const end = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __navigationPerformance: Probe }).__navigationPerformance.end(),
  );

/** Writes finished runs with long transcripts straight into the project's record store. */
async function seedHistory(repository: string) {
  const runs = join(repository, ".git", "code60", "runs");
  for (let index = 0; index < SEEDED_RUNS; index++) {
    const id = `seed-${String(index).padStart(3, "0")}`;
    const started = new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString();
    const ended = new Date(Date.UTC(2026, 0, 1, 0, index, 30)).toISOString();
    const directory = join(runs, id);
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "run.json"),
      `${JSON.stringify(
        {
          id,
          agent: "claude",
          status: "finished",
          firstPrompt: `Seeded task ${index}`,
          turns: 1,
          base: null,
          branch: null,
          worktree: repository,
          ownerPid: 999_999,
          startedAt: started,
          endedAt: ended,
          format: 1,
        },
        null,
        2,
      )}\n`,
    );
    const events = [
      { type: "prompt", turn: 1, text: `Seeded task ${index}` },
      ...Array.from({ length: MESSAGES_PER_RUN }, (_, line) => ({
        type: "message",
        text: `${line}: ${MESSAGE_TEXT}`,
      })),
      { type: "turnEnd", turn: 1, stopReason: "end_turn", outcome: "finished" },
      { type: "status", status: "finished" },
    ];
    await writeFile(
      join(directory, "events.jsonl"),
      events.map((event) => `${JSON.stringify({ runId: id, at: ended, ...event })}\n`).join(""),
    );
  }
}

function metrics(report: ReturnType<Probe["end"]>, after: string): StepMetrics {
  const hidden = Object.entries(report.renders)
    // A page's own sections (Settings' `panel-settings-*`) belong to that page.
    .filter(
      ([panel]) =>
        panel !== "shell" &&
        panel !== SIDEBAR &&
        ![report.before, after].some((page) => panel === page || panel.startsWith(`${page}-`)),
    )
    .reduce((total, [, renders]) => total + renders, 0);
  return {
    transcriptReads: report.operations.filter((item) => item.action === "events").length,
    responseKiB: Math.round(
      report.operations.reduce((total, item) => total + item.bytes, 0) / 1024,
    ),
    hiddenRenders: hidden,
    sidebarRenders: report.renders[SIDEBAR] ?? 0,
  };
}

/**
 * Worse than the baseline fails. Much better also fails, so the ratchet only moves down. Byte and
 * render counts allow a little slack for background polling that lands inside a step. Render
 * counts also allow two extra commits of the step's average size, because the same responses can
 * arrive in one commit or several. The sidebar renders again only when what it shows changes, but
 * two responses that change it can land in one commit or two, so its budget allows one more
 * history render (about 45 components) or a tenth over its baseline, whichever is more.
 */
function compare(step: string, actual: StepMetrics, expected: Baseline[string] | undefined) {
  if (!expected) return [`${step}: no baseline recorded`];
  const failures: string[] = [];
  const perCommit = Math.ceil(expected.hiddenRenders / Math.max(1, expected.commits));
  const limits: [keyof StepMetrics, number, number][] = [
    ["transcriptReads", 0, 0],
    ["responseKiB", 0.15, 64],
    ["hiddenRenders", 0.15, Math.max(40, 2 * perCommit)],
    ["sidebarRenders", 0.1, SIDEBAR_HISTORY_RENDER],
  ];
  for (const [metric, ratio, absolute] of limits) {
    if (typeof expected[metric] !== "number") {
      failures.push(`${step}: no ${metric} baseline recorded`);
      continue;
    }
    const slack = Math.max(absolute, Math.ceil(expected[metric] * ratio));
    if (actual[metric] > expected[metric] + slack)
      failures.push(`${step}: ${metric} rose to ${actual[metric]} (baseline ${expected[metric]})`);
    else if (actual[metric] < expected[metric] - 2 * slack)
      failures.push(
        `${step}: ${metric} fell to ${actual[metric]} (baseline ${expected[metric]}); lower the baseline with CODE60_UPDATE_NAVIGATION_BASELINE=1`,
      );
  }
  return failures;
}

// Seeding, onboarding and seven settled steps outlast the default 60 s test budget.
test.describe.configure({ timeout: NAVIGATION_JOURNEY_BUDGET_MS });

test("browser: sidebar navigation stays within its performance baseline", async ({
  browser,
}, testInfo) => {
  const fixture = await browserApp(browser);
  const repository = join(fixture.directory, "heavy");
  await mkdir(repository);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repository });
  await writeFile(join(repository, "README.md"), "navigation performance fixture\n");
  execFileSync("git", ["add", "."], { cwd: repository });
  commitFixture(repository);
  await seedHistory(repository);
  try {
    const { page } = await fixture.open({
      prepare: async (context) => {
        await context.addInitScript(installProbe, QUIET_MS);
      },
    });
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await expect
      .poll(async () => (await page.evaluate(() => window.code60.snapshot())).database)
      .toBe(join(fixture.directory, "projects.sqlite"));
    await openProject(page, fixture.directory, "heavy");
    await expect
      .poll(
        async () =>
          loadedProjects(await page.evaluate(() => window.code60.snapshot()))
            .flatMap((project) => project.workerSummaries ?? [])
            .filter((run) => run.record.id.startsWith("seed-")).length,
        { timeout: NAVIGATION_SETTLE_BUDGET_MS },
      )
      .toBe(SEEDED_RUNS);
    await waitUntilSettled(page);

    const reports: StepReport[] = [];
    for (const destination of journey) {
      // Search is a Primary Sidebar view, which stays shown after its steps. Chat History comes
      // back before the next step, outside the timed span, so the steps after Search start from
      // the sidebar they always had and a history step finds its conversation there.
      if (destination.step === "usage") {
        await page.locator("#activity-chats").click();
        await expect(page.locator('#navigation-sidebar [aria-label="Chat history"]')).toBeVisible();
      }
      // A page Settings lists opens from its list, reached outside the timed span. That list is
      // the Settings view of the Primary Sidebar now (it was the Settings page), so the hub step
      // starts from the page before it, with the list beside it.
      if ("hub" in destination) await openSystem(page);
      else if ("project" in destination) await openProjectsView(page);
      else await openNavigation(page);
      // A history step clicks a row of the Chat History. A Settings page shows the Settings list
      // beside it (and a project's page the Projects list), so, outside the timed span, the
      // page's tab is kept, Chats brings the history back, and the page's tab is chosen again in
      // the strip, which leaves the sidebar on Chat History. The timed click then starts from the
      // same page with the same history beside it as before.
      const history = page.locator('#navigation-sidebar [aria-label="Chat history"]');
      if ("history" in destination && !(await history.isVisible())) {
        const previous = journey[journey.indexOf(destination) - 1];
        if (!previous) throw new Error(`${destination.step} has no page before it`);
        const pageTab = page
          .getByRole("tablist", { name: "Open tabs", exact: true })
          .filter({ visible: true })
          .getByRole("tab", { name: previous.tab, exact: true });
        // Kept, the page's tab stays open beside the chat that Chats shows.
        await pageTab.dblclick();
        await page.locator("#activity-chats").click();
        await expect(history).toBeVisible();
        await pageTab.click();
        await expect(page.locator(`#${previous.panel}`)).toBeVisible();
        await expect(history).toBeVisible();
      }
      await waitUntilSettled(page);
      const tab =
        "hub" in destination
          ? page
              .locator('#navigation-sidebar nav[aria-label="Settings"]')
              .getByRole("button", { name: `Open ${destination.tab}`, exact: true })
          : "header" in destination
            ? page.locator("#tab-search")
            : "project" in destination
              ? page
                  .locator('#navigation-sidebar [aria-label="Projects list"]')
                  .getByRole("button", { name: destination.tab, exact: true })
              : page.locator(`cds-aichat-history-panel-item[name="${destination.tab}"]`);
      await begin(page, (await tab.getAttribute("id")) ?? destination.step);
      await tab.click();
      await expect(page.locator(`#${destination.panel}`)).toBeVisible();
      await waitUntilSettled(page);
      const raw = await end(page);
      const operations: Record<string, number> = {};
      for (const item of raw.operations) {
        const key = item.action ? `action:${item.action}` : item.operation;
        operations[key] = (operations[key] ?? 0) + 1;
      }
      reports.push({
        step: destination.step,
        ...metrics(raw, destination.panel),
        operations,
        renders: raw.renders,
        commits: raw.commits,
        clickProcessingMs: raw.clickProcessing === null ? null : Math.round(raw.clickProcessing),
        panelVisibleMs: raw.panelVisible === null ? null : Math.round(raw.panelVisible),
      });
    }

    const report = JSON.stringify(reports, null, 2);
    await testInfo.attach("navigation-performance.json", {
      body: report,
      contentType: "application/json",
    });
    console.table(
      reports.map(({ step, transcriptReads, responseKiB, hiddenRenders, commits, ...timing }) => ({
        step,
        transcriptReads,
        responseKiB,
        hiddenRenders,
        sidebarRenders: timing.sidebarRenders,
        commits,
        clickProcessingMs: timing.clickProcessingMs,
        panelVisibleMs: timing.panelVisibleMs,
      })),
    );

    const measured: Baseline = Object.fromEntries(
      reports.map(
        ({ step, transcriptReads, responseKiB, hiddenRenders, sidebarRenders, commits }) => [
          step,
          { transcriptReads, responseKiB, hiddenRenders, sidebarRenders, commits },
        ],
      ),
    );
    if (process.env.CODE60_UPDATE_NAVIGATION_BASELINE === "1") {
      await writeFile(BASELINE, `${JSON.stringify(measured, null, 2)}\n`);
      return;
    }
    const baseline = JSON.parse(await readFile(BASELINE, "utf8")) as Baseline;
    const failures = reports.flatMap((item) =>
      compare(item.step, measured[item.step] as StepMetrics, baseline[item.step]),
    );
    expect(failures, report).toEqual([]);
  } finally {
    await fixture.close();
  }
});
