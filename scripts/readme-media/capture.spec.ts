// Drives a real Code60 build with the scripted demo agent and saves README screenshots to
// docs/readme/ in the dark theme. Run with `npm run readme:media`. The run gets a fresh,
// private HOME so the run never reads or writes the user's Code60 data.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import type { startGateway as GatewayFactory } from "../../src/gateway/index.js";
import {
  createDatabase,
  expandNavigation,
  onboard,
  openProject,
} from "../../test/fixtures/browser-actions.js";
import { DEMO_PROJECT, DEMO_REQUEST, PROJECT_FILES } from "./demo-content.mjs";

const { startGateway } = (await import(pathToFileURL(resolve("dist/gateway/index.js")).href)) as {
  startGateway: typeof GatewayFactory;
};

const OUTPUT = resolve("docs/readme");
const MARKER = ".code60-readme-demo";
const VIEWPORT = { width: 1600, height: 1000 };
const DEBUG = process.env.CODE60_DEMO_DEBUG === "1";

/** A fixed, short root keeps paths in the screenshots readable and identical between runs. */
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

function createProject(root: string) {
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
  return { repo, git };
}

async function writeProject(root: string) {
  const { repo, git } = createProject(root);
  await mkdir(repo);
  git("init", "-q", "-b", "main");
  for (const [path, content] of Object.entries(PROJECT_FILES)) {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), content);
  }
  git("add", ".");
  git("commit", "-q", "-m", "Harvest records API");
  return repo;
}

/** Closes transient notifications so they never cover a screenshot. */
async function dismissToasts(page: Page) {
  const close = page.locator(".cds--toast-notification__close-button:visible");
  while ((await close.count()) > 0) await close.first().click();
}

/** Turns the recorded Relay run into a looping hero animation, when ffmpeg is installed. */
async function writeHero(videoDirectory: string, clip: { from: number; to: number }) {
  const [video] = (await readdir(videoDirectory)).filter((name) => name.endsWith(".webm"));
  if (!video || clip.to <= clip.from) throw new Error("No recording of the Relay run.");
  if (spawnSync("ffmpeg", ["-version"]).status !== 0) {
    console.warn("ffmpeg not found: skipped docs/readme/hero.gif.");
    return;
  }
  const input = ["-y", "-ss", String(clip.from), "-to", String(clip.to), "-i", join(videoDirectory, video)];
  const scale = "fps=10,scale=960:-1:flags=lanczos";
  const run = (args: string[]) => {
    const result = spawnSync("ffmpeg", ["-loglevel", "error", ...args], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`ffmpeg failed: ${result.stderr}`);
  };
  run([
    ...input,
    "-vf",
    `${scale},split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer`,
    "-loop",
    "0",
    join(OUTPUT, "hero.gif"),
  ]);
}

async function shot(page: Page, name: string) {
  await dismissToasts(page);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: join(OUTPUT, `${name}.png`), animations: "disabled" });
}

test("README media", async ({ browser }, info) => {
  const root = await demoRoot();
  const config = join(root, "config/code60");
  await mkdir(config, { recursive: true });
  await mkdir(OUTPUT, { recursive: true });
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
          ],
        },
      },
    }),
  );
  await writeProject(root);
  // Only node on PATH, so locally installed provider CLIs never show up in the screenshots.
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
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1.5,
    colorScheme: "dark",
    reducedMotion: "reduce",
    recordVideo: { dir: info.outputPath("video"), size: VIEWPORT },
  });
  const started = Date.now();
  const clip = { from: 0, to: 0 };
  try {
    const page = await context.newPage();
    if (DEBUG)
      page.on("response", (response) => {
        if (response.status() >= 400) console.log(`[page] ${response.status()} ${response.url()}`);
      });
    await page.goto(gateway.origin);
    await onboard(page);
    await createDatabase(page, root);
    await openProject(page, root, DEMO_PROJECT);
    await page.getByRole("button", { name: "Relay", exact: true }).click();
    const chat = page.locator(".orchestration-chat-page:visible");
    await expect(page.getByRole("main", { name: "Relay", exact: true })).toBeVisible();
    const composer = chat.getByRole("textbox", { name: "Message to orchestrator", exact: true });
    await expect(composer).toBeEditable();
    await expect(async () => {
      await composer.fill(DEMO_REQUEST);
      await expect(composer).toHaveValue(DEMO_REQUEST, { timeout: 1_000 });
    }).toPass();
    await dismissToasts(page);
    clip.from = (Date.now() - started) / 1000;
    if (DEBUG) await page.screenshot({ path: info.outputPath("01-composer.png") });
    await composer.press("Enter");
    const plan = page.getByRole("region", { name: "Plan", exact: true });
    await expect(plan.getByRole("heading", { name: "Rate limit the public API" })).toBeVisible({
      timeout: 30_000,
    });
    await expect(chat.getByText("Accept the plan to start.")).toBeVisible({ timeout: 30_000 });
    await shot(page, "relay-plan");
    await plan.getByRole("button", { name: "Accept", exact: true }).click();
    await expect(page.getByText("Monitoring subagents")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: /Rate limiter/ }).first()).toBeVisible();
    await shot(page, "relay-running");
    // Follow one worker while it streams its tool calls, then return to Relay.
    await page.getByRole("button", { name: /Rate limiter/ }).first().click();
    const worker = page.getByRole("log", { name: /Rate limiter/ });
    await expect(worker.getByRole("button", { name: /^Worked for/ })).toBeVisible({ timeout: 30_000 });
    await worker.getByRole("button", { name: /^Worked for/ }).first().click();
    await expect(worker.getByText("Create src/rate-limit.js").first()).toBeVisible({
      timeout: 30_000,
    });
    await shot(page, "worker");
    await page
      .getByRole("complementary", { name: "Chat history" })
      .filter({ visible: true })
      .getByRole("button", { name: /^Relay( \(\d+ unread\))?$/ })
      .and(page.locator(":not([aria-expanded])"))
      .click();
    await expect(chat.getByText("All three tasks are done and checked.")).toBeVisible({
      timeout: 90_000,
    });
    await expect(chat.getByRole("button", { name: /files? changed/ }).first()).toBeVisible();
    await shot(page, "relay-done");
    clip.to = (Date.now() - started) / 1000 + 1;
    await page.getByRole("button", { name: "Close chat history", exact: true }).click();
    await chat.getByRole("button", { name: /files? changed/ }).first().click();
    const panel = page.locator("#relay-plan-panel");
    await expect(panel.locator(".review-panel .review-diff-editor")).toContainText("rateLimit", {
      timeout: 30_000,
    });
    // Widen the side panel so the diff reads like an editor, not a narrow column.
    const resize = page
      .getByRole("button", { name: /^Resize .* panel$/ })
      .filter({ visible: true })
      .first();
    await resize.focus();
    for (let step = 0; step < 30; step++) await resize.press("ArrowLeft");
    await shot(page, "changes");
    await expandNavigation(page, "Integrations");
    await page
      .getByRole("tablist", { name: "Integrations", exact: true })
      .getByRole("tab", { name: "Providers", exact: true })
      .click();
    await page.getByRole("button", { name: "Add Provider", exact: true }).click();
    await expect(page.locator(".agent-setup-dialog")).toBeVisible();
    await shot(page, "providers");
  } finally {
    await context.close();
    await gateway.stop();
    if (!DEBUG) await rm(root, { recursive: true, force: true });
  }
  await writeHero(info.outputPath("video"), clip);
});
