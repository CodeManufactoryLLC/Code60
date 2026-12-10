// Drives a real Code60 build with the scripted demo agent and records the raw material for the
// README video and stills: sharp 2x clips of Relay and of Mission Control, full-frame and
// cropped stills, and timeline.json, which says when each moment happens and where its
// elements sit so scenes can zoom straight to them. Output goes to the ignored
// test-results/readme-media/capture/. Run with `npm run readme:capture`. The run gets a fresh,
// private HOME so it never reads or writes the user's Code60 data. Dark (G100) theme only.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { startGateway as GatewayFactory } from "../../src/gateway/index.js";
import {
  createDatabase,
  expandNavigation,
  onboard,
  openProject,
} from "../../test/fixtures/browser-actions.js";
import { DEMO_PROJECT, DEMO_REQUEST, PROJECT_FILES, WORKER_SCRIPTS } from "./demo-content.mjs";
import { type Box, boxOf, Recorder } from "./recorder.js";

const { startGateway } = (await import(pathToFileURL(resolve("dist/gateway/index.js")).href)) as {
  startGateway: typeof GatewayFactory;
};

const OUTPUT = resolve("test-results/readme-media/capture");
const MARKER = ".code60-readme-demo";
/** A laptop-sized window at 2x, so text stays large and sharp when a scene zooms in. */
const VIEWPORT = { width: 1280, height: 800 };
const SCALE = 2;
/** Slows the demo agent so Mission Control's charts have a visible shape. */
const PACE = "3";
const DEBUG = process.env.CODE60_DEMO_DEBUG === "1";
const log = (message: string) => DEBUG && console.log(`[capture] ${message}`);

/** A fixed, short root keeps paths in the shots readable and identical between runs. */
async function demoRoot() {
  const root = join("/tmp", "code60-demo");
  if (existsSync(root)) {
    if (!existsSync(join(root, MARKER)))
      throw new Error(`${root} exists and was not made by this script; remove it first.`);
    await rm(root, { recursive: true, force: true });
  }
  await mkdir(root, { recursive: true });
  await writeFile(join(root, MARKER), "");
  return realpath(root);
}

async function writeProject(root: string) {
  const repo = join(root, DEMO_PROJECT);
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Demo Author",
        GIT_AUTHOR_EMAIL: "demo@example.invalid",
        GIT_COMMITTER_NAME: "Demo Author",
        GIT_COMMITTER_EMAIL: "demo@example.invalid",
        GIT_AUTHOR_DATE: "2026-11-02T09:00:00Z",
        GIT_COMMITTER_DATE: "2026-11-02T09:00:00Z",
      },
    });
  await mkdir(repo);
  git("init", "-q", "-b", "main");
  for (const [path, content] of Object.entries(PROJECT_FILES)) {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), content);
  }
  git("add", ".");
  git("commit", "-q", "-m", "Harvest records API");
}

/** Closes transient notifications so they never cover a shot. */
async function dismissToasts(page: Page) {
  const close = page.locator(".cds--toast-notification__close-button:visible");
  while ((await close.count()) > 0) await close.first().click();
}

const stills: Record<string, { frame: string; crop: string; box: Box }> = {};

/**
 * Saves a full-frame still and a crop around `target`, padded and kept inside the window.
 * Crops are the close-ups; full frames give the video project room to pan.
 */
async function still(page: Page, name: string, target: Locator, padding = 24) {
  await dismissToasts(page);
  await page.mouse.move(0, 0);
  const box = await boxOf(target);
  const x = Math.max(0, box.x - padding);
  const y = Math.max(0, box.y - padding);
  const clip = {
    x,
    y,
    width: Math.min(VIEWPORT.width, box.x + box.width + padding) - x,
    height: Math.min(VIEWPORT.height, box.y + box.height + padding) - y,
  };
  await page.screenshot({ path: join(OUTPUT, "stills", `${name}.png`), animations: "disabled" });
  await page.screenshot({
    path: join(OUTPUT, "stills", `${name}-crop.png`),
    animations: "disabled",
    clip,
  });
  stills[name] = { frame: `stills/${name}.png`, crop: `stills/${name}-crop.png`, box };
}

/**
 * Mission Control as the README shows it: the chart on top with only the series that tell the
 * story, and the live event stream underneath. Written to the app's own layout storage key.
 */
const MISSION_CONTROL_LAYOUT_KEY = "code60.missionControl.layout.v1";
const MISSION_CONTROL_LAYOUT = {
  version: 1,
  root: {
    type: "split",
    id: "split-1",
    orientation: "column",
    children: [
      { type: "group", id: "group-1", panels: ["trends-1"], active: "trends-1" },
      { type: "group", id: "group-2", panels: ["events-1"], active: "events-1" },
    ],
    proportions: [0.58, 0.42],
  },
  panels: {
    "trends-1": {
      id: "trends-1",
      kind: "trends",
      config: {
        metrics: ["running-agents", "working-agents", "event-tool-calls", "estimated-token-spend"],
        curve: "monotone",
        smoothing: "ema-noisy",
      },
    },
    "events-1": { id: "events-1", kind: "events" },
  },
  activeGroup: "group-1",
  maximizedGroup: null,
};

/** Sets Mission Control's default time window, which the chart follows. */
async function setTimeWindow(page: Page, label: string) {
  await page.getByRole("combobox", { name: /Default time window/ }).click();
  await page.getByRole("option", { name: label, exact: true }).click();
}

/** Opens Mission Control from the product navigation. */
async function openMissionControl(page: Page) {
  await expandNavigation(page, "Experiments");
  await page.locator("#tab-mission-control").click();
  await expect(page.getByRole("region", { name: "Mission Control workbench" })).toBeVisible();
  await dismissToasts(page);
}

/** Returns to Relay from the product navigation. */
async function openRelay(page: Page) {
  await page.getByRole("banner").getByRole("link", { name: "Code60" }).click();
  await page.getByRole("main").getByText("Relay", { exact: true }).first().click();
  await expect(page.getByRole("main", { name: "Relay", exact: true })).toBeVisible();
}

test("README capture", async ({ browser }) => {
  const root = await demoRoot();
  const config = join(root, "config/code60");
  await mkdir(config, { recursive: true });
  await rm(OUTPUT, { recursive: true, force: true });
  await mkdir(join(OUTPUT, "stills"), { recursive: true });
  await writeFile(
    join(config, "config.json"),
    JSON.stringify({
      agents: {
        claude: {
          command: [
            process.execPath,
            resolve("scripts/readme-media/demo-agent.mjs"),
            "--project",
            join(root, DEMO_PROJECT),
            "--pace",
            PACE,
          ],
        },
      },
    }),
  );
  await writeProject(root);
  // Only node on PATH, so locally installed provider CLIs never show up in the shots.
  const bin = join(root, "bin");
  await mkdir(bin);
  await symlink(process.execPath, join(bin, "node"));
  const gateway = await startGateway({
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: root,
      CODE60_DEV_CONTAINER: "0",
      SHELL: "/bin/sh",
      XDG_DATA_HOME: join(root, "data"),
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_STATE_HOME: join(root, "state"),
    },
    roots: [root],
    assets: resolve("dist/renderer"),
    refreshPath: async (signal) => signal.throwIfAborted(),
  });
  const contextOptions = {
    viewport: VIEWPORT,
    deviceScaleFactor: SCALE,
    colorScheme: "dark" as const,
    reducedMotion: "reduce" as const,
  };
  const context = await browser.newContext(contextOptions);
  const recorders: Recorder[] = [];
  try {
    // Written before the app starts, so Mission Control loads this layout instead of its own.
    await context.addInitScript(
      ([key, value]) => {
        if (!localStorage.getItem(key)) localStorage.setItem(key, value);
      },
      [MISSION_CONTROL_LAYOUT_KEY, JSON.stringify(MISSION_CONTROL_LAYOUT)],
    );
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    if (DEBUG)
      page.on("response", (response) => {
        if (response.status() >= 400) console.log(`[page] ${response.status()} ${response.url()}`);
      });
    await page.goto(gateway.origin);
    await onboard(page);
    await createDatabase(page, root);
    await openProject(page, root, DEMO_PROJECT);

    // Code60 lets one window control it at a time, so the run visits Mission Control in the
    // same window. Set its layout and time window up front; both are remembered.
    log("setting up Mission Control");
    await openMissionControl(page);
    await setTimeWindow(page, "Last 30s");
    const workbench = page.getByRole("region", { name: "Mission Control workbench" });
    const trends = workbench.getByRole("region", { name: "Mission Control telemetry graph" });
    const events = workbench.locator(".mission-control-events-pane");

    await openRelay(page);
    const chat = page.locator(".orchestration-chat-page:visible");
    const composer = chat.getByRole("textbox", { name: "Message to orchestrator", exact: true });
    await expect(composer).toBeEditable();
    // Widen the chat list so worker names are not cut off.
    const historyEdge = page.getByRole("separator", { name: "Resize chat history" });
    await historyEdge.focus();
    for (let step = 0; step < 12; step++) await historyEdge.press("ArrowRight");
    await dismissToasts(page);

    const app = new Recorder(page, "app", OUTPUT);
    recorders.push(app);
    await app.start();

    // 1. The ask: type the request so the video can show it being written.
    log("typing the request");
    await app.mark("composer", { composer });
    await expect(async () => {
      await composer.fill("");
      await composer.pressSequentially(DEMO_REQUEST, { delay: 18 });
      await expect(composer).toHaveValue(DEMO_REQUEST, { timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    await app.mark("request-typed", { composer });
    await composer.press("Enter");

    // 2. The plan, waiting for a human.
    log("waiting for the plan");
    const plan = page.getByRole("region", { name: "Plan", exact: true });
    await expect(plan.getByRole("heading", { name: "Rate limit the public API" })).toBeVisible({
      timeout: 30_000,
    });
    await expect(chat.getByText("Accept the plan to start.")).toBeVisible({ timeout: 30_000 });
    const accept = plan.getByRole("button", { name: "Accept", exact: true });
    await app.mark("plan-ready", { plan, accept });
    await still(page, "plan", plan);
    await accept.click();
    await app.mark("plan-accepted", { plan });

    // 3. Fan-out: one worker per task, listed in the sidebar.
    log("waiting for the workers");
    await expect(page.getByText("Monitoring subagents")).toBeVisible({ timeout: 30_000 });
    const history = page
      .getByRole("complementary", { name: "Chat history" })
      .filter({ visible: true });
    const workers = history.getByRole("button", {
      name: new RegExp(WORKER_SCRIPTS.map((script) => script.label).join("|")),
    });
    await expect(workers).toHaveCount(WORKER_SCRIPTS.length, { timeout: 30_000 });
    await app.mark("workers", { workers });
    await still(page, "workers", workers, 16);

    // 4. Mission Control while the workers run: wait until the chart has a few seconds of work.
    log("watching Mission Control");
    await openMissionControl(page);
    await app.mark("mission-control-open", { trends, events });
    await page.waitForTimeout(8_000);
    await app.mark("mission-control-busy", { trends, events });
    await still(page, "mission-control", workbench, 0);
    await still(page, "mission-control-trends", trends, 8);
    await still(page, "mission-control-events", events, 8);

    // 5. One worker up close.
    log("opening a worker");
    await openRelay(page);
    await workers.filter({ hasText: "Rate limiter" }).first().click();
    const worker = page.getByRole("log", { name: /Rate limiter/ });
    const worked = worker.getByRole("button", { name: /^Worked for/ }).first();
    await expect(worked).toBeVisible({ timeout: 60_000 });
    await worked.click();
    const testRun = worker.getByText("Run npm test").first();
    await expect(testRun).toBeVisible({ timeout: 30_000 });
    await app.mark("worker-steps", { worker, test: testRun });
    await still(page, "worker", worker);

    // 6. Relay checks each result against the plan.
    log("waiting for the checks");
    await history
      .getByRole("button", { name: /^Relay( \(\d+ unread\))?$/ })
      .and(page.locator(":not([aria-expanded])"))
      .click();
    await expect(chat.getByText("All three tasks are done and checked.")).toBeVisible({
      timeout: 120_000,
    });
    const checks = chat.getByText(/^(Checked \d of 3:|All three tasks are done and checked\.)/);
    const changed = chat.getByRole("button", { name: /files? changed/ }).first();
    await expect(changed).toBeVisible();
    await app.mark("checked", { checks, changed });
    await still(page, "checked", checks);

    // 7. The whole run in Mission Control: the agent count rising to three and settling.
    log("Mission Control after the run");
    await openMissionControl(page);
    await setTimeWindow(page, "Last 1m");
    await app.mark("mission-control-done", { trends, events });
    await still(page, "mission-control-trends-done", trends, 8);

    // 8. Review the diff, then Apply to project.
    log("reviewing the diff");
    await openRelay(page);
    await page.getByRole("button", { name: "Close chat history", exact: true }).click();
    await changed.click();
    const panel = page.locator("#relay-plan-panel");
    const diff = panel.locator(".review-panel .review-diff-editor");
    await expect(diff).toContainText("rateLimit", { timeout: 30_000 });
    const resize = page
      .getByRole("button", { name: /^Resize .* panel$/ })
      .filter({ visible: true })
      .first();
    await resize.focus();
    for (let step = 0; step < 30; step++) await resize.press("ArrowLeft");
    await app.mark("diff", { diff, files: panel.locator(".review-files") });
    await still(page, "diff", diff, 8);
    await still(page, "review", panel, 0);

    // 9. The provider catalog for the closing scene.
    log("opening the provider catalog");
    await expandNavigation(page, "Integrations");
    await page
      .getByRole("tablist", { name: "Integrations", exact: true })
      .getByRole("tab", { name: "Providers", exact: true })
      .click();
    await page.getByRole("button", { name: "Add Provider", exact: true }).click();
    const dialog = page.locator(".agent-setup-dialog");
    await expect(dialog).toBeVisible();
    await app.mark("providers", { dialog });
    await still(page, "providers", dialog);

    for (const recorder of recorders) await recorder.stop();
    const clips: Record<string, ReturnType<Recorder["describe"]>> = {};
    for (const recorder of recorders)
      clips[recorder.name] = recorder.describe(await recorder.encode(DEBUG));
    await writeFile(
      join(OUTPUT, "timeline.json"),
      `${JSON.stringify(
        {
          viewport: VIEWPORT,
          scale: SCALE,
          clips,
          marks: recorders.flatMap((recorder) => recorder.marks).sort((a, b) => a.t - b.t),
          stills,
        },
        null,
        2,
      )}\n`,
    );
  } finally {
    for (const recorder of recorders) await recorder.stop();
    await context.close();
    await gateway.stop();
    if (!DEBUG) await rm(root, { recursive: true, force: true });
  }
});
