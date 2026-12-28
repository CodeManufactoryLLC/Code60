import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import sharp from "sharp";
import { expect, it, onTestFinished, vi } from "vitest";
import { ApplicationHost } from "../src/application/controller.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase } from "../src/application/projects.js";
import type { OrchestrationChatAction } from "../src/bridge/index.js";
import { defaultDeps, loadConfig, type RunEvent } from "../src/core/index.js";
import { createMcpGateway } from "../src/gateway/mcp-gateway.js";
import { code60Paths } from "../src/platform/index.js";
import { verifiedAgents } from "./fixtures/verified-agents.js";
import { PROCESS_CONDITION_WAIT_MS } from "./support/budgets.js";
import { createHermeticEnvironment } from "./support/hermetic-env.js";
import { projectChat } from "./support/host-view.js";

async function setup(flags: string[] = []) {
  const { home, env, cleanup } = await createHermeticEnvironment({ tools: ["node", "git"] });
  const deps = defaultDeps();
  const preferences = filePreferences(join(home, "desktop.json"));
  const createHost = () =>
    new ApplicationHost(
      deps,
      env,
      { confirm: async () => true },
      {
        mcpGateway: createMcpGateway,
        preferences,
        openDatabase: openProjectDatabase,
        detectAgent: async () => {},
      },
    );
  let host = createHost();
  onTestFinished(async () => {
    await host.shutdown(true);
    await cleanup();
  });
  const path = code60Paths(env).configFile;
  await mkdir(dirname(path), { recursive: true });
  const command = [process.execPath, resolve("test/fixtures/fake-agent.mjs"), ...flags];
  await writeFile(path, JSON.stringify({ agents: { claude: { command } } }));
  await preferences.setAgentSetup?.(verifiedAgents(await loadConfig(deps.fs, env), "claude"));
  await host.restore();
  await host.connect(join(home, "projects.sqlite"), true);
  const project = join(home, "project");
  await mkdir(project);
  let projectId = await host.open(project);
  const act = (action: OrchestrationChatAction) => host.chats.orchestrationChatAction(action);
  await act({ type: "new", projectId });
  const chat = () => projectChat(host.snapshot(), projectId);
  const idle = () =>
    vi.waitFor(() => expect(chat()?.run?.status).toBe("idle"), {
      timeout: PROCESS_CONDITION_WAIT_MS,
    });
  await idle();
  const id = chat()?.run?.id;
  if (!id) throw new Error("Missing chat run");
  const shown = () =>
    (chat()?.events ?? []).flatMap(({ event }) =>
      event.type === "image" ? [event as Extract<RunEvent, { type: "image" }>] : [],
    );
  const restart = async () => {
    await host.shutdown(true);
    host = createHost();
    await host.restore();
    projectId = await host.open(project);
    await act({ type: "open", projectId, id });
  };
  return { home, env, act, id, idle, shown, restart, host: () => host };
}

/** Every file under `root`, as paths relative to it. */
async function files(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)));
}

it(
  "shows an agent's image in a project chat, keeps the bytes private and reloads it after restart",
  async () => {
    const { home, env, act, id, idle, shown, restart, host } = await setup();
    const png = await sharp({
      create: { width: 48, height: 24, channels: 3, background: "#3d70b2" },
    })
      .png()
      .toBuffer();
    const data = png.toString("base64");
    // The agent reads the picture itself, so the person's message names only its path.
    const file = join(home, "shot.png");
    await writeFile(file, png);
    const steps = [
      { message: "Here is the screenshot." },
      { image: { mimeType: "image/png", file } },
      { image: { mimeType: "image/png", file, toolCallId: "read-shot" } },
      { message: "The header is aligned now." },
    ];
    await act({ type: "send", id, text: JSON.stringify(steps) });
    await vi.waitFor(() => expect(shown()).toHaveLength(2), {
      timeout: PROCESS_CONDITION_WAIT_MS,
    });
    await idle();
    const [first, second] = shown();
    expect(first).toMatchObject({ source: "agent", mimeType: "image/png", width: 48, height: 24 });
    // The same picture is one saved copy.
    expect(second?.sha256).toBe(first?.sha256);
    const sha256 = first?.sha256 ?? "";
    expect(await host().readShownImage(sha256)).toEqual({ mimeType: "image/png", data });

    await restart();
    await vi.waitFor(() => expect(shown().map((event) => event.sha256)).toEqual([sha256, sha256]), {
      timeout: PROCESS_CONDITION_WAIT_MS,
    });
    expect(await host().readShownImage(sha256)).toEqual({ mimeType: "image/png", data });

    // Titles, memory, helper turns, run events and logs never hold the bytes: only the private
    // image folder does.
    await host().shutdown(true);
    const images = relative(home, code60Paths(env).shownImages);
    const holders: string[] = [];
    for (const path of await files(home)) {
      const text = await readFile(join(home, path), "latin1").catch(() => "");
      if (text.includes(data.slice(16, 80))) holders.push(path);
    }
    expect(holders.length).toBeGreaterThan(0);
    expect(holders.filter((path) => !path.startsWith(images))).toEqual([]);
  },
  PROCESS_CONDITION_WAIT_MS * 3,
);

it(
  "never shows back an image the person sent, and keeps the agent's own images whole",
  async () => {
    const { home, act, id, idle, shown, host } = await setup(["--images"]);
    const picture = (background: string, width: number) =>
      sharp({ create: { width, height: 20, channels: 3, background } })
        .png()
        .toBuffer();
    const sent = await picture("purple", 30);
    const own = await picture("olive", 31);
    await act({
      type: "send",
      id,
      text: "",
      images: [{ name: "sent.png", mimeType: "image/png", data: sent.toString("base64") }],
    });
    await idle();
    await writeFile(join(home, "echo.png"), sent);
    await writeFile(join(home, "own.png"), own);
    await act({
      type: "send",
      id,
      text: JSON.stringify([
        { image: { mimeType: "image/png", file: join(home, "echo.png") } },
        { image: { mimeType: "image/png", file: join(home, "own.png"), toolCallId: "read" } },
        { message: "Both sent." },
      ]),
    });
    await vi.waitFor(() => expect(shown()).toHaveLength(1), { timeout: PROCESS_CONDITION_WAIT_MS });
    await idle();
    expect(shown()).toHaveLength(1);
    // Redaction of the sent image never corrupts the agent's own picture.
    expect(await host().readShownImage(shown()[0]?.sha256 ?? "")).toEqual({
      mimeType: "image/png",
      data: own.toString("base64"),
    });
  },
  PROCESS_CONDITION_WAIT_MS * 3,
);
