// Drives a real Code60 build with the scripted demo agent and records the raw material for the
// README video and stills: one sharp 2x clip of the whole run (Providers, Specs, the Factory
// board, a Relay run with a Code Mode script, Mission Control, Usage, a staged workflow with a
// repair, and the Codebase Index), full-frame and cropped stills, and timeline.json, which says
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
  expandNavigation,
  openNavigation,
  openProject,
  pickerLabel,
} from "../../test/fixtures/browser-actions.js";
import {
  DEMO_PROJECT,
  DEMO_REQUEST,
  EXTRA_REPOSITORIES,
  FACTORY_TASKS,
  PROJECT_FILES,
  SEARCH_QUERY,
  SPEC,
  SPEC_IDEA,
  WORKER_SCRIPTS,
  WORKFLOW_DRAFT,
  WORKFLOW_REQUEST,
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
/** Slows the demo agent so Mission Control's charts have a visible shape. */
const PACE = "3";
const DEBUG = process.env.CODE60_DEMO_DEBUG === "1";
const log = (message: string) => DEBUG && console.log(`[capture] ${message}`);
/** Debug aid: CODE60_DEMO_SKIP=providers,specs,factory leaves those scenes out of a run. */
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

/** Opens Mission Control from the product navigation. */
async function openMissionControl(page: Page) {
  await expandNavigation(page, "Experiments");
  await page.locator("#tab-mission-control").click();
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

/** Opens Integrations → Providers. */
async function openProviders(page: Page) {
  await expandNavigation(page, "Integrations");
  await page
    .getByRole("tablist", { name: "Integrations", exact: true })
    .getByRole("tab", { name: "Providers", exact: true })
    .click();
  await dismissToasts(page);
}

/** Opens Specs (Knowledge) or the Factory (Automations) from the product navigation. */
async function openApp(page: Page, id: "specs" | "factory") {
  await expandNavigation(page, id === "specs" ? "Knowledge" : "Automations");
  await page.locator(`#tab-${id}`).click();
  await dismissToasts(page);
}

/** Runs one plugin call in the demo project, the way the plugin's own page would. */
async function pluginCall(page: Page, plugin: string, method: string, input: object) {
  return page.evaluate(
    async ([plugin, method, input, project]) => {
      const snapshot = await window.code60.snapshot();
      const projectId = snapshot.openProjects?.find((entry) =>
        entry.path.endsWith(`/${project}`),
      )?.id;
      return window.code60.pluginCall(plugin, method, {
        projectId,
        databaseEpoch: snapshot.databaseEpoch,
        ...input,
      } as never);
    },
    [plugin, method, input, DEMO_PROJECT] as const,
  );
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
    const script = worker.getByText("Find the request entry points").first();
    const scriptCalls = worker.getByRole("list", { name: "Tool calls this script made" }).first();
    await expect(scriptCalls).toBeVisible();
    await app.mark("code-mode", { script, calls: scriptCalls });
    await still(page, "code-mode", worker);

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

    // 9. Usage: tokens by provider, model and chat.
    log("usage");
    await expandNavigation(page, "System");
    await page.locator("#tab-usage").click();
    const usage = page.locator("section.usage-page");
    const byProvider = usage.locator("table[aria-label='Usage by provider']");
    await expect(byProvider).toContainText(/Code60 Agent|code60/, { timeout: 30_000 });
    await app.mark("usage", { table: byProvider });
    await still(page, "usage", usage, 0);

    // 10. A staged workflow: two lanes, a failed check, a repair, then the docs stage.
    log("workflow");
    await expandNavigation(page, "Automations");
    await page.locator("#tab-workflows").click();
    const workflows = page.locator(".workflows-page");
    await page
      .locator("#panel-workflows")
      .getByRole("button", { name: "New workflow", exact: true })
      .click();
    const form = workflows.getByRole("region", { name: "New workflow", exact: true });
    const next = form.getByRole("button", { name: "Next", exact: true });
    await form.getByRole("button", { name: "Choose repository", exact: true }).click();
    const chooser = page.getByRole("dialog", { name: "Choose repository", exact: true });
    await pickerLabel(chooser, DEMO_PROJECT).click();
    await chooser.getByRole("button", { name: "Choose repository", exact: true }).click();
    await next.click();
    const describe = form.getByRole("textbox", { name: "Describe the workflow", exact: true });
    await describe.pressSequentially(WORKFLOW_REQUEST, { delay: 8 });
    await form.getByRole("button", { name: "Send", exact: true }).click();
    await expect(form).toContainText("two lanes run at once", { timeout: 30_000 });
    await next.click();
    await expect(form.getByRole("button", { name: /^Edit task \d+ name$/ })).toHaveCount(
      WORKFLOW_DRAFT.tasks.length,
    );
    await app.mark("workflow-tasks", { form });
    await still(page, "workflow-tasks", form, 0);
    await next.click();
    await form.getByRole("button", { name: "Start workflow", exact: true }).click();
    const tasks = workflows.locator(".workflow-task-list");
    const status = workflows.getByRole("region", { name: "Workflow status" });
    const activity = workflows.getByRole("log", { name: "Workflow activity" });
    await expect(tasks.locator("summary").first()).toContainText("Repairing", { timeout: 90_000 });
    await app.mark("workflow-repair", { tasks, activity });
    await still(page, "workflow-repair", workflows, 0);
    await expect(status.getByRole("img", { name: /100% complete/ })).toBeVisible({
      timeout: 180_000,
    });
    await app.mark("workflow-done", { tasks, status, activity });
    await still(page, "workflow-done", workflows, 0);

    // 11. Mission Control after all of it: spend, agents and the host's CPU.
    log("Mission Control after the workflow");
    await openMissionControl(page);
    await setTimeWindow(page, "Last 5m");
    await app.mark("mission-control-host", { trends, events });
    await still(page, "mission-control-host", workbench, 0);

    // 12. The Codebase Index: every opened repository indexed offline, then a hybrid search.
    log("codebase index");
    await expandNavigation(page, "Knowledge");
    await page.locator("#tab-vector-search").click();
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

    // These scenes record last: they leave the app in states (the Factory on, a spec chat open)
    // that the Relay scenes above do not expect. The video orders scenes by mark, not by time.
    // A. Bring your own: the built-in agent with its key, Code Mode, and the ACP catalog.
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

    // B. Spec-driven development: the spec assistant writes each step; a person approves it.
    if (!SKIP.has("specs")) {
      log("specs");
      await openApp(page, "specs");
      const specs = page.locator(".specs-page").first();
      await page.getByRole("button", { name: "Start spec chat", exact: true }).click();
      const idea = specs.getByRole("textbox", { name: "What do you want to build?" });
      await idea.pressSequentially(SPEC_IDEA, { delay: 8 });
      await app.mark("spec-idea", { idea });
      await specs.getByRole("button", { name: "Write intent", exact: true }).click();
      await expect(specs.getByText(SPEC.intent)).toBeVisible({ timeout: 30_000 });
      for (const step of ["requirements", "design", "plan"] as const) {
        await specs.getByRole("button", { name: "Approve", exact: true }).click();
        await specs.getByRole("button", { name: `Write ${step}`, exact: true }).click();
        await specs.locator(`#specs-tab-${step}`).click().catch(() => undefined);
        if (step === "requirements") {
          const table = specs.locator(".specs-table").first();
          await expect(table).toContainText("REQ-4", { timeout: 30_000 });
          await app.mark("spec-requirements", { requirements: table });
          await still(page, "spec-requirements", specs, 0);
        }
        if (step === "design") await expect(specs).toContainText(SPEC.design.sections[2].title, {
          timeout: 30_000,
        });
      }
      const planGrid = specs.getByRole("table", { name: "Plan by stage and lane" });
      await expect(planGrid).toContainText(SPEC.plan.stages[1].tasks[0].title, { timeout: 30_000 });
      const specChat = specs.locator(".specs-chat");
      await app.mark("spec-plan", { plan: planGrid, chat: specChat });
      await still(page, "spec-plan", specs, 0);
    }

    // C. The Factory board: approved specs move through build, review and merge on their own.
    if (!SKIP.has("factory")) {
      log("factory");
      await page.evaluate(() =>
        window.code60.setPluginEnabled({ plugin: "factory", enabled: true } as never),
      );
      await pluginCall(page, "factory", "setEnabled", { enabled: true, revision: 0 });
      await pluginCall(page, "factory", "setEnabled", { enabled: false, revision: 1 });
      for (const [status, name, description, tags] of FACTORY_TASKS)
        await pluginCall(page, "tasks", "save", { name, description, status, tags });
      // Only the Factory's columns and Done, so the board fits the window. Deleted after the cards
      // are saved: until then the default columns are not stored, and deleting them does nothing.
      const board = (await pluginCall(page, "tasks", "list", {})) as {
        columns: { id: string; name: string }[];
      };
      for (const column of board.columns)
        if (!column.id.startsWith("factory-") && column.id !== "done")
        {
        // The app asks before deleting a column; answer its dialog.
        const deleted = pluginCall(page, "tasks", "deleteColumn", { id: column.id });
        await page.getByRole("button", { name: "Delete column", exact: true }).click();
        await deleted;
      }
      await pluginCall(page, "factory", "setEnabled", { enabled: true, revision: 2 });
      await openNavigation(page);
      await page.locator("#navigation-sidebar").getByRole("tab", { name: "Projects" }).click();
      // The board opens on the first open project; show the one the seeds went to.
      await page.getByLabel("Project", { exact: true }).filter({ visible: true }).selectOption({ label: DEMO_PROJECT });
      const boardView = page.locator(".project-task-board").first();
      await expect(boardView.locator(".project-task-card")).toHaveCount(FACTORY_TASKS.length);
      const review = boardView
        .locator(".project-task-card")
        .filter({ hasText: "Validate request bodies" });
      await app.mark("factory", { board: boardView, review });
      await still(page, "factory", boardView, 0);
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
