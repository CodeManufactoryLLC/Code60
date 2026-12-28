import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { ApplicationHost } from "../src/application/controller.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase } from "../src/application/projects.js";
import type { OrchestrationChat, OrchestrationChatAction } from "../src/bridge/index.js";
import { defaultDeps, loadConfig } from "../src/core/index.js";
import { createMcpGateway } from "../src/gateway/mcp-gateway.js";
import { code60Paths } from "../src/platform/index.js";
import { commitFixture } from "./fixtures/git-repository.js";
import { verifiedAgents } from "./fixtures/verified-agents.js";
import { PROCESS_CONDITION_WAIT_MS } from "./support/budgets.js";
import { createHermeticEnvironment } from "./support/hermetic-env.js";
import { relayChat } from "./support/host-view.js";

// Project chats, Work Owners and Relay in the real application host, with a fake provider:
// which turns lead with a campaign's rules, read back from the text each turn delivered.

/** Every file under `root` whose path `wanted` accepts. */
async function findFiles(root: string, wanted: (path: string) => boolean): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter(wanted);
}
type SavedEvent = { type: string; message?: { delivered: { sha256: string } } };

const RULE = "Combine pending work onto one branch and one PR.";
const wait = { timeout: PROCESS_CONDITION_WAIT_MS };
/** A test starts the host and up to four provider processes, each within its wait. */
const TEST_BUDGET = { timeout: 4 * PROCESS_CONDITION_WAIT_MS };

async function setup() {
  const { home, env, cleanup } = await createHermeticEnvironment({ tools: ["node", "git"] });
  const deps = defaultDeps();
  const preferences = filePreferences(join(home, "desktop.json"));
  const host = new ApplicationHost(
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
  onTestFinished(async () => {
    await host.shutdown(true);
    await cleanup();
  });
  const path = code60Paths(env).configFile;
  await mkdir(dirname(path), { recursive: true });
  const command = [process.execPath, resolve("test/fixtures/fake-agent.mjs"), "--campaign"];
  await writeFile(path, JSON.stringify({ agents: { claude: { command } } }));
  await preferences.setAgentSetup?.(verifiedAgents(await loadConfig(deps.fs, env), "claude"));
  await host.restore();
  await host.connect(join(home, "projects.sqlite"), true);
  const project = join(home, "project");
  await mkdir(project);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: project });
  commitFixture(project);
  const projectId = await host.open(project);
  const databaseEpoch = host.snapshot().databaseEpoch;
  if (databaseEpoch === undefined) throw new Error("Missing database epoch");
  const act = (action: OrchestrationChatAction) => host.chats.orchestrationChatAction(action);
  const campaign = async (title: string) => {
    const id = randomUUID();
    await host.plugins.invoke("campaigns", "create", { projectId, databaseEpoch, id, title });
    return id;
  };
  /** Opens a new project chat, of a campaign or of none, and gives its run id. */
  const chat = async (of?: string) => {
    const known = new Set(host.snapshot().chats.map((each) => each.run?.id));
    await act({ type: "new", projectId, ...(of ? { campaign: { id: of } } : {}) });
    let id: string | undefined;
    await vi.waitFor(() => {
      const opened = host
        .snapshot()
        .chats.find(
          (each) =>
            each.kind === "project" && each.run?.id && !known.has(each.run.id) && !each.archived,
        );
      expect(opened?.run?.status).toBe("idle");
      id = opened?.run?.id;
    }, wait);
    return id as string;
  };
  const find = (id: string) => host.snapshot().chats.find((each) => each.run?.id === id);
  /** Sends a message and gives the text the agent was delivered for it. */
  const send = async (id: string, text: string, of: () => OrchestrationChat | undefined) => {
    const prompts = () => of()?.events.filter(({ event }) => event.type === "prompt") ?? [];
    const before = prompts().length;
    await act({ type: "send", id, text });
    await vi.waitFor(() => expect(prompts().length).toBeGreaterThan(before), wait);
    await vi.waitFor(() => expect(of()?.run?.status).toBe("idle"), wait);
    const last = prompts().at(-1)?.event as { message?: { delivered: { sha256: string } } };
    const sha = last.message?.delivered.sha256;
    if (!sha) throw new Error("No delivered text");
    let delivered: string | null = null;
    await vi.waitFor(async () => {
      delivered = await host.deliveredText(sha);
      expect(delivered).not.toBeNull();
    }, wait);
    return delivered as unknown as string;
  };
  return { host, home, projectId, databaseEpoch, campaign, chat, find, send };
}

it(
  "leads a Work Owner's turns with its own campaign's rules only, and no other chat's",
  TEST_BUDGET,
  async () => {
    const { host, projectId, databaseEpoch, campaign, chat, find, send } = await setup();
    const refunds = await campaign("Refunds");
    const billing = await campaign("Billing");
    await host.plugins.invoke("campaigns", "saveRule", {
      ...{ projectId, databaseEpoch, id: refunds },
      action: "create",
      text: RULE,
    });

    const owner = await chat(refunds);
    const turn = await send(owner, "How far is it?", () => find(owner));
    expect(turn).toContain("--- Campaign rules (set by the person for this campaign) ---\n");
    expect(turn).toContain(`1. ${RULE}\n--- End campaign rules ---\n\n`);
    // After the rules comes the operating context, then the request.
    expect(turn.indexOf("--- End campaign rules ---")).toBeLessThan(turn.indexOf("Work Owner"));

    const other = await chat(billing);
    expect(await send(other, "How far is it?", () => find(other))).not.toContain(RULE);
    const plain = await chat();
    const plainTurn = await send(plain, "Hello", () => find(plain));
    expect(plainTurn).not.toContain("Campaign rules");
    expect(plainTurn).not.toContain(RULE);
    const relay = relayChat(host.snapshot());
    const relayId = relay.run?.id;
    if (!relayId) throw new Error("Relay has no run");
    const relayTurn = await send(relayId, "Hello", () => relayChat(host.snapshot()));
    expect(relayTurn).not.toContain(RULE);
  },
);

it(
  "AC-01: a subagent the Work Owner dispatches starts with its campaign's rules",
  TEST_BUDGET,
  async () => {
    const { host, home, projectId, databaseEpoch, campaign, chat, find, send } = await setup();
    const refunds = await campaign("Refunds");
    await host.plugins.invoke("campaigns", "saveRule", {
      ...{ projectId, databaseEpoch, id: refunds },
      action: "create",
      text: RULE,
    });
    const owner = await chat(refunds);
    // The fake Work Owner creates a task and dispatches its writer when the spec is approved.
    await send(owner, "Approved: specs/export.md", () => find(owner));
    let worker: string | undefined;
    await vi.waitFor(() => {
      worker = find(owner)?.workers?.[0];
      expect(worker).toBeDefined();
    }, wait);
    // Its saved events name the text its first turn delivered.
    let sha: string | undefined;
    await vi.waitFor(async () => {
      const [log] = await findFiles(home, (path) => path.endsWith(`${worker}/events.jsonl`));
      const prompt = (log ? await readFile(log, "utf8") : "")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as SavedEvent)
        .find((event) => event.type === "prompt");
      sha = prompt?.message?.delivered.sha256;
      expect(sha).toBeDefined();
    }, wait);
    let delivered: string | null = null;
    await vi.waitFor(async () => {
      delivered = await host.deliveredText(sha as string);
      expect(delivered).not.toBeNull();
    }, wait);
    expect(delivered).toMatch(
      /^--- Campaign rules \(set by the person for this campaign\) ---\n[\s\S]*1\. Combine pending work onto one branch and one PR\.\n--- End campaign rules ---\n\n/,
    );
  },
);
