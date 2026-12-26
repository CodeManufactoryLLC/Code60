// Drives a real Code60 build with the scripted demo agent and records the raw material for the
// README video and stills: one sharp 2x clip of the whole run (Providers, a Relay run with a Code
// Mode script, Mission Control, Usage and the Codebase Index), full-frame and cropped stills, and
// timeline.json, which says
// when each moment happens and where its elements sit so scenes can zoom straight to them. Output goes to the ignored
// test-results/readme-media/capture/. Run with `npm run readme:capture`. The run gets a fresh,
// private HOME so it never reads or writes the user's Code60 data. Dark (G100) theme only.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { startGateway as GatewayFactory } from "../../src/gateway/index.js";
import {
  createDatabase,
  openChat,
  openProject,
  openSettingsPage,
} from "../../test/fixtures/browser-actions.js";
import {
  DEMO_PROJECT,
  DEMO_REQUEST,
  EXTRA_REPOSITORIES,
  PROJECT_FILES,
  SEARCH_QUERY,
  WORKER_SCRIPTS,
} from "./demo-content.mjs";
import { type Box, boxOf, Recorder } from "./recorder.js";

const { startGateway } = (await import(pathToFileURL(resolve("dist/gateway/index.js")).href)) as {
  startGateway: typeof GatewayFactory;
};

const OUTPUT = resolve("test-results/readme-media/capture");
const MARKER = ".code60-readme-demo";
/** A laptop-sized window at 2x, so text stays large and sharp when a scene zooms in. */
const VIEWPORT = { width: 1280, height: 800 };
const SCALE = 2;
/** Arrow-key steps the chat scenes widen the sidebar by, and the Settings scenes take back. */
const SIDEBAR_STEPS = 12;
/** Slows the demo agent so Mission Control's charts have a visible shape. */
const PACE = "3";
const DEBUG = process.env.CODE60_DEMO_DEBUG === "1";
const log = (message: string) => DEBUG && console.log(`[capture] ${message}`);
/** Debug aid: CODE60_DEMO_SKIP=providers leaves that scene out of a run. */
const SKIP = new Set((process.env.CODE60_DEMO_SKIP ?? "").split(",").filter(Boolean));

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

async function writeProject(root: string, name: string, files: Record<string, string>) {
  const repo = join(root, name);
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
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), content);
  }
  git("add", ".");
  git("commit", "-q", "-m", "First version");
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
        metrics: ["estimated-token-spend", "working-agents", "cpu-utilization", "event-tool-calls"],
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

/** Opens Mission Control from the Settings list in the Primary Sidebar. */
async function openMissionControl(page: Page) {
  await openSettingsPage(page, "Mission Control");
  await expect(page.getByRole("region", { name: "Mission Control workbench" })).toBeVisible();
  await dismissToasts(page);
}

/** First run: connect the built-in Code60 Agent, which the demo agent stands in for. */
async function onboardCode60(page: Page) {
  const wizard = page.locator(".agent-setup-dialog");
  await expect(wizard).toBeVisible();
  await wizard.getByRole("button", { name: "Code60 Agent", exact: true }).click();
  await expect(wizard.getByRole("status")).toHaveText(/Code60 Agent connected/);
  await wizard.getByRole("button", { name: "Close provider setup", exact: true }).click();
}

/** Opens Providers from the Settings list in the Primary Sidebar. */
async function openProviders(page: Page) {
  await openSettingsPage(page, "Providers");
  await dismissToasts(page);
}

/** Returns to Relay's chat tab from Chat History in the Primary Sidebar. */
async function openRelay(page: Page) {
  // On Mission Control the sidebar steps aside while its button still reads open; choosing the
  // Chats view shows it there again.
  await page.locator("#activity-chats").click();
  await openChat(page);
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
        code60: {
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
  await writeProject(root, DEMO_PROJECT, PROJECT_FILES);
  for (const [name, files] of Object.entries(EXTRA_REPOSITORIES))
    await writeProject(root, name, files);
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
      // A placeholder key: the Providers page shows it is set, and nothing ever sends it.
      OPENROUTER_API_KEY: "sk-or-v1-readme-demo-placeholder",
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
  let failed = true;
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
    if (DEBUG) {
      page.on("response", (response) => {
        if (response.status() >= 400)
          void response
            .text()
            .then((body) =>
              console.log(
                `[page] ${response.status()} ${response.url()} ${response.request().postData()?.slice(0, 300)} => ${body.slice(0, 600)}`,
              ),
            );
      });
      page.on("console", (message) => {
        if (message.type() === "error" || message.type() === "warning")
          console.log(`[console] ${message.text().slice(0, 400)}`);
      });
      page.on("pageerror", (error) => console.log(`[pageerror] ${error.message}`));
    }
    await page.goto(gateway.origin);
    await onboardCode60(page);
    await createDatabase(page, root);
    // Opening a project indexes it, so the Codebase Index ends with all three.
    for (const name of Object.keys(EXTRA_REPOSITORIES)) await openProject(page, root, name);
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
    const composer = chat.getByRole("textbox", { name: "Message", exact: true });
    await expect(composer).toBeEditable();
    // Widen the chat list so worker names are not cut off.
    const historyEdge = page.getByRole("separator", { name: "Resize sidebar" });
    await historyEdge.focus();
    for (let step = 0; step < SIDEBAR_STEPS; step++) await historyEdge.press("ArrowRight");
    await dismissToasts(page);

    const app = new Recorder(page, "app", OUTPUT);
    recorders.push(app);
    await app.start();

    // 1. The ask: type the request so the video can show it being written.
    await openRelay(page);
    await expect(composer).toBeEditable();
    log("typing the request");
    await app.mark("composer", { composer });
    await expect(async () => {
      await composer.fill("");
      await composer.pressSequentially(DEMO_REQUEST, { delay: 18 });
      await expect(composer).toHaveValue(DEMO_REQUEST, { timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    await app.mark("request-typed", { composer });
    await composer.press("Enter");

    // 2. Fan-out: one worker per task, listed in the sidebar.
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

    // 3. Mission Control while the workers run: wait until the chart has a few seconds of work.
    log("watching Mission Control");
    await openMissionControl(page);
    await app.mark("mission-control-open", { trends, events });
    await page.waitForTimeout(8_000);
    await app.mark("mission-control-busy", { trends, events });
    await still(page, "mission-control", workbench, 0);
    await still(page, "mission-control-trends", trends, 8);
    await still(page, "mission-control-events", events, 8);

    // 4. One worker up close.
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
    const script = worker.getByText("Find the request entry points").first();
    const scriptCalls = worker.getByRole("list", { name: "Tool calls this script made" }).first();
    await expect(scriptCalls).toBeVisible();
    await app.mark("code-mode", { script, calls: scriptCalls });
    await still(page, "code-mode", worker);

    // 5. Relay checks each result against its task.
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

    // 6. The whole run in Mission Control: the agent count rising to three and settling.
    log("Mission Control after the run");
    await openMissionControl(page);
    await setTimeWindow(page, "Last 1m");
    await app.mark("mission-control-done", { trends, events });
    await still(page, "mission-control-trends-done", trends, 8);

    // 7. Review the diff.
    log("reviewing the diff");
    await openRelay(page);
    await page.locator("#navigation-dock-button").click();
    await changed.click();
    const panel = page.locator("#relay-panel");
    const diff = panel.locator(".review-panel .review-diff-editor");
    await expect(diff).toContainText("rateLimit", { timeout: 30_000 });
    // The diff opens in the Chat Sidecar: widen it from the dividing line beside the chat.
    const resize = page.getByRole("separator", { name: "Resize chat and sidecar", exact: true });
    await resize.focus();
    for (let step = 0; step < 30; step++) await resize.press("ArrowLeft");
    await app.mark("diff", { diff, files: panel.locator(".review-files") });
    await still(page, "diff", diff, 8);
    await still(page, "review", panel, 0);

    // 8. Usage: tokens by provider, model and chat.
    log("usage");
    await openSettingsPage(page, "Usage");
    // The Settings scenes need room for their pages, not for worker names: the sidebar, which
    // every view shares, goes back to its usual width.
    await historyEdge.focus();
    for (let step = 0; step < SIDEBAR_STEPS; step++) await historyEdge.press("ArrowLeft");
    const usage = page.locator("section.usage-page");
    const byProvider = usage.locator("table[aria-label='Usage by provider']");
    await expect(byProvider).toContainText(/Code60 Agent|code60/, { timeout: 30_000 });
    await app.mark("usage", { table: byProvider });
    await still(page, "usage", usage, 0);

    // 9. Mission Control after all of it: spend, agents and the host's CPU.
    log("Mission Control after all of it");
    await openMissionControl(page);
    await setTimeWindow(page, "Last 5m");
    await app.mark("mission-control-host", { trends, events });
    await still(page, "mission-control-host", workbench, 0);

    // 10. The Codebase Index: every opened repository indexed offline, then a hybrid search.
    log("codebase index");
    await openSettingsPage(page, "Codebase Index");
    const index = page.locator("section.vector-search-page");
    const rows = index.locator("tbody tr");
    for (const name of [DEMO_PROJECT, ...Object.keys(EXTRA_REPOSITORIES)])
      await expect(rows.filter({ hasText: name }).first()).toContainText("Ready", {
        timeout: 120_000,
      });
    const table = index.locator("table").first();
    await app.mark("search-index", { table });
    await still(page, "search-index", index, 0);
    await index.getByRole("tab", { name: "Query", exact: true }).click();
    // A Carbon dropdown: open it, then pick the repository from its list.
    await index.getByRole("combobox", { name: "Repository" }).click();
    await page.getByRole("option", { name: /^orchard-billing/ }).click();
    const query = index.getByRole("textbox", { name: "Query", exact: true });
    await query.pressSequentially(SEARCH_QUERY, { delay: 12 });
    await index.getByRole("button", { name: "Search", exact: true }).click();
    const hits = index.locator(".vector-search-hit");
    await expect(hits.first()).toBeVisible({ timeout: 60_000 });
    await app.mark("search", { query, hits });
    await still(page, "search", index, 0);

    // This scene records last: it leaves the provider catalog where the Relay scenes above do not
    // expect it. The video orders scenes by mark, not by time.
    //
    // Bring your own: the built-in agent with its key, Code Mode, and the ACP catalog.
    if (!SKIP.has("providers")) {
      log("providers");
      await openProviders(page);
      const providers = page.getByRole("main", { name: "Providers" });
      const keyRow = providers.locator(".openrouter-key").first();
      await expect(keyRow).toBeVisible();
      const codeMode = providers.getByRole("switch", { name: "Code Mode" }).first();
      const agentRow = providers.getByRole("heading", { name: /Code60 Agent/ }).first();
      await app.mark("providers-page", { agent: agentRow, key: keyRow, codeMode });
      await still(page, "providers-page", providers, 0);
      await page.getByRole("button", { name: "Add Provider", exact: true }).click();
      const catalog = page.locator(".agent-setup-dialog");
      await expect(catalog).toBeVisible();
      await app.mark("providers", { dialog: catalog });
      await still(page, "providers", catalog);
      await page.keyboard.press("Escape");
      await expect(catalog).toHaveCount(0);
    }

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
    failed = false;
  } finally {
    // In a debug run, keep what the window showed when a step gave up.
    if (failed && DEBUG)
{
      const failedPage = context.pages()[0];
      await failedPage?.screenshot({ path: join(OUTPUT, "failure.png") }).catch(() => {});
      const runs = join(root, DEMO_PROJECT, ".git", "code60", "runs");
      for (const id of existsSync(runs) ? readdirSync(runs) : [])
        console.log(
          `[events] ${id}`,
          await failedPage
            ?.evaluate(
              async (run) =>
                JSON.stringify(await window.code60.action({ type: "events", id: run } as never)).slice(0, 300),
              id,
            )
            .catch((error: Error) => `error ${error.message}`),
        );
    }
    for (const recorder of recorders) await recorder.stop();
    await context.close();
    await gateway.stop();
    if (!DEBUG) await rm(root, { recursive: true, force: true });
  }
});
