import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApplicationAgents } from "../src/application/application-agents.js";
import { CampaignHomeTabs } from "../src/application/campaign-home-tabs.js";
import { ScheduleHub } from "../src/application/conversation-schedules.js";
import {
  HostPlugins,
  migratePlugins,
  PLUGIN_MIGRATIONS,
  sqliteStore,
} from "../src/application/plugins/index.js";
import {
  CAMPAIGN_HOME_REFUSALS,
  CAMPAIGN_HOME_RESULTS,
  CAMPAIGN_HOME_TOOL_NAME,
  type CampaignTask,
  type CustomAgent,
} from "../src/bridge/index.js";
import { DEFAULT_CONFIG, defaultDeps } from "../src/core/index.js";
import { createMcpGateway } from "../src/gateway/mcp-gateway.js";
import { FakeAgents, FakeGit, FakeProcesses } from "./fakes.js";
import { UNIT_CONDITION_WAIT_MS } from "./support/budgets.js";
import { attachMemoryScheduler } from "./support/memory-scheduler.js";
import { attachRelayMailbox } from "./support/relay-mailbox.js";

// Assistants that belong to a campaign, against their real conversations, the real campaign
// store and folder, the real mailbox and a scheduler in memory. Only providers and Git are fakes.

const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
const config = { ...DEFAULT_CONFIG, agents: { claude: DEFAULT_CONFIG.agents.claude! } };
const wait = { timeout: UNIT_CONDITION_WAIT_MS };
const goal = { statement: "No bug report waits a day", everyMinutes: 60, onlyIfChanged: true };
const identity = { projectId: randomUUID(), databaseEpoch: 1 };

let root: string;
let project: string;
let agents: FakeAgents;
let git: FakeGit;
let hub: ScheduleHub;
let scheduler: ReturnType<typeof attachMemoryScheduler>["scheduler"];
let plugins: HostPlugins;
let host: ApplicationAgents;
let campaign: string;
let minutes: number;
let homeTabs: CampaignHomeTabs;
/** The tools of the one-tool servers Code60 offered sessions, in the order it offered them. */
let offered: ((name: string, args: Record<string, unknown>) => Promise<unknown>)[];
const clock = () => new Date(Date.now() + minutes * 60_000);

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "code60-campaign-assistants-")));
  project = join(root, "shop");
  await mkdir(project);
  const home = join(root, "data", ".code60_workspace");
  await mkdir(home, { recursive: true, mode: 0o700 });
  minutes = 0;
  agents = new FakeAgents();
  git = new FakeGit();
  git.repoInfo = async () => ({ topLevel: project, commonDir: join(project, ".git") });
  git.tasks = { snapshot: async () => "c0ffee" } as unknown as NonNullable<FakeGit["tasks"]>;
  hub = new ScheduleHub();
  scheduler = attachMemoryScheduler(hub, clock).scheduler;
  const db = new (sqlite().DatabaseSync)(":memory:");
  db.exec("CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const store = sqliteStore(db, join(home, "Capabilities"));
  migratePlugins(store, PLUGIN_MIGRATIONS);
  plugins = new HostPlugins({
    project: () => project,
    knownProjects: () => [{ id: identity.projectId, path: project }],
    assertDatabase: () => undefined,
    write: (_epoch, operation) => operation(),
    storage: () => store,
    confirm: async () => true,
    now: () => clock().toISOString(),
    changed: vi.fn(),
  });
  campaign = randomUUID();
  await plugins.invoke("campaigns", "create", { ...identity, id: campaign, title: "Refunds" });
  const env = { XDG_STATE_HOME: join(root, "state") };
  host = new ApplicationAgents(
    { ...defaultDeps(), agents, git, processes: new FakeProcesses() },
    env,
    vi.fn(),
    { confirm: async () => true },
    ...([undefined, undefined, undefined, undefined, undefined, undefined] as const),
    hub,
  );
  host.attachMcpGateway(createMcpGateway);
  offered = [];
  homeTabs = new CampaignHomeTabs({
    state: (id) => {
      const record = plugins.campaigns.records().find((each) => each.id === id);
      return record && (record.archived ? "archived" : "active");
    },
    changed: () => {},
    expose: () => async (input) => {
      offered.push((name, args) => input.call(name, args, new AbortController().signal));
      return {
        descriptor: { name: input.id, command: "node", args: [], env: [] },
        revoke: async () => {},
      };
    },
  });
  host.attachCampaigns({
    campaigns: () => plugins.campaigns,
    databaseEpoch: () => 1,
    home: () => homeTabs,
  });
  attachRelayMailbox(host, env);
  await host.sync("claude", config);
  // Relay opens its own session after this returns. It is the first one, before any assistant's.
  await vi.waitFor(() => expect(agents.sessions).toHaveLength(1), wait);
});
afterEach(async () => {
  await host.shutdown(true);
  await rm(root, { recursive: true, force: true });
});

async function add(
  instructions = "Watch the bug reports.",
  runNow?: boolean,
): Promise<CustomAgent> {
  const { agent, problem } = await host.manage({
    ...{ type: "create", name: "Bug Tracker", instructions },
    ...{ campaign, goal: { ...goal, ...(runNow === undefined ? {} : { runNow }) } },
  });
  expect(problem).toBeUndefined();
  if (!agent) throw new Error("Missing the assistant");
  return agent;
}
const chatOf = (id: string) => host.snapshots(true).find((chat) => chat.customAgentId === id);
async function open(id: string): Promise<string> {
  const { conversationId } = await host.manage({ type: "open", id });
  await vi.waitFor(() => expect(chatOf(id)?.run?.status).toBe("idle"), wait);
  return conversationId ?? "";
}
const session = () => agents.sessions[1]!;
/** Calls one of the assistant's tools through its gateway, as its session would. */
async function tool(name: string, args: unknown = {}) {
  const server = session().spec?.mcpServers?.find((entry) => entry.name === "code60");
  if (!server || "type" in server) throw new Error("Missing gateway");
  const env = Object.fromEntries((server.env ?? []).map(({ name, value }) => [name, value]));
  expect(env.CODE60_MCP_ROLE).toBe("campaign-assistant");
  const response = await fetch(env.CODE60_MCP_GATEWAY_URL!, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.CODE60_MCP_GATEWAY_TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ name, arguments: args }),
  });
  const body = (await response.json()) as { error?: string; result?: unknown };
  if (!response.ok) throw new Error(body.error);
  return body.result as Record<string, unknown>;
}
const archive = (archived: boolean) =>
  plugins.invoke("campaigns", "archive", { ...identity, id: campaign, archived });
const limit = (dailyMinutes: number | null) =>
  plugins.invoke("campaigns", "setLimits", {
    ...{ ...identity, id: campaign },
    limits: { autonomy: "pull_request", dailyMinutes },
    asDefault: false,
  });

it("gives a new assistant its goal, check-ins and the campaign's rules", async () => {
  const { id } = await add();
  expect(await hub.list()).toMatchObject([
    { owner: { kind: "assistant", id }, goal: { statement: goal.statement }, onlyIfChanged: true },
  ]);
  const chat = await open(id);
  await host.action({ type: "send", id: chat, text: "What do you watch?" });
  await vi.waitFor(() => expect(session().prompts).toHaveLength(1), wait);
  const [prompt = ""] = session().prompts;
  expect(prompt).toContain('You are Bug Tracker, an assistant in the campaign "Refunds"');
  expect(prompt).toContain(`code60_send to campaign:${campaign}`);
  expect(prompt).toContain("Watch the bug reports.");
  expect(prompt).not.toContain("You are Relay");
});

it("opens it for a check-in with news, and starts no turn for a quiet one", async () => {
  const { id } = await add();
  const next = async () => {
    minutes += 60;
    await scheduler.tick();
  };
  await next();
  await vi.waitFor(() => expect(session()?.prompts).toHaveLength(1), wait);
  expect(session().prompts[0]).toContain("First check-in since Code60 started");
  await vi.waitFor(() => expect(chatOf(id)?.run?.status).toBe("idle"), wait);
  await next();
  await next();
  expect(session().prompts).toHaveLength(1);
});

it("checks in as soon as it is added when asked, and keeps its usual interval", async () => {
  const { id } = await add(undefined, true);
  await open(id);
  await vi.waitFor(() => expect(session().prompts).toHaveLength(1), wait);
  expect(session().prompts[0]).toContain(goal.statement);
  await vi.waitFor(async () => expect((await hub.list())[0]).toHaveProperty("lastRun"), wait);
  const [schedule] = await hub.list();
  expect(schedule).not.toHaveProperty("pending");
  expect(Date.parse(schedule?.nextRunAt ?? "")).toBeGreaterThan(clock().getTime() + 58 * 60_000);
  // The first check-in saw everything, so the next one finds nothing new.
  minutes += 60;
  await scheduler.tick();
  expect((await hub.list())[0]?.quietSkips).toBe(1);
  expect(session().prompts).toHaveLength(1);
});

it("waits for the first interval when not asked to check in at once", async () => {
  await add(undefined, false);
  expect((await hub.list())[0]).not.toHaveProperty("pending");
  expect(agents.sessions).toHaveLength(1);
});

it("keeps a new assistant whose first check-in could not start, and says so", async () => {
  vi.spyOn(hub, "runNow").mockRejectedValue(new Error("Disk full"));
  const { agent, problem } = await host.manage({
    ...{ type: "create", name: "Bug Tracker", instructions: "Watch" },
    ...{ campaign, goal: { ...goal, runNow: true } },
  });
  expect(agent?.name).toBe("Bug Tracker");
  expect(problem).toContain("first check-in could not start now: Disk full");
  expect(await hub.list()).toHaveLength(1);
});

it("runs a check-in the person asks for after they stopped it, even with nothing new", async () => {
  const { id } = await add(undefined, true);
  const chat = await open(id);
  await vi.waitFor(() => expect(session().prompts).toHaveLength(1), wait);
  await vi.waitFor(async () => expect((await hub.list())[0]).toHaveProperty("lastRun"), wait);
  await vi.waitFor(() => expect(chatOf(id)?.run?.status).toBe("idle"), wait);
  await host.action({ type: "cancel", id: chat });
  const scheduleId = (await hub.list())[0]?.scheduleId ?? "";
  await host.action({ type: "run-schedule", id: chat, scheduleId });
  await vi.waitFor(() => expect(session().prompts).toHaveLength(2), wait);
  expect(session().prompts[1]).toContain(goal.statement);
});

it("starts a subagent only for a task, on a branch of its own in the campaign's project", async () => {
  const { id } = await add("Fix small bugs yourself.");
  const chat = await open(id);
  await host.action({ type: "send", id: chat, text: "Fix the typo" });
  await vi.waitFor(() => expect(chatOf(id)?.run?.status).toBe("idle"), wait);
  const context = await tool("code60_get_context");
  expect(context.project).toBe(project);
  const dispatch = { scope: context.scope, requestId: "typo", prompt: "Fix the typo" };
  await expect(tool("code60_dispatch_agent", dispatch)).rejects.toThrow();
  await expect(
    tool("code60_dispatch_agent", { ...dispatch, campaignTask: "none-1a2b3c" }),
  ).rejects.toThrow();
  const { task } = (await tool("code60_tasks", {
    action: "create",
    task: { title: "Fix the typo" },
  })) as unknown as CampaignTask;
  const worker = await tool("code60_dispatch_agent", { ...dispatch, campaignTask: task.id });
  expect(worker.note).toBeUndefined();
  await vi.waitFor(() => expect(git.worktrees).toHaveLength(1), wait);
  expect(git.worktrees[0]?.repoDir).toBe(project);
  const saved = (await tool("code60_tasks", {
    action: "read",
    id: task.id,
  })) as unknown as CampaignTask;
  expect(saved.task.agents?.map((agent) => agent.id)).toEqual([worker.runId]);
  // What only the Work Owner may do stays with it.
  await expect(tool("code60_ask_person", { question: "OK?" })).rejects.toThrow();
});

it("opens Campaign Home beside its own chat, and its subagent beside the subagent's", async () => {
  const { id } = await add("Fix small bugs yourself.");
  const chat = await open(id);
  await host.action({ type: "send", id: chat, text: "Fix the typo" });
  await vi.waitFor(() => expect(chatOf(id)?.run?.status).toBe("idle"), wait);
  /** The page takes the one request that waits. */
  const take = async (already: boolean) => {
    await vi.waitFor(() => expect(homeTabs.requests()).toHaveLength(1), wait);
    const [request] = homeTabs.requests();
    homeTabs.claim({ id: request?.id, already });
    return request;
  };
  const opened = tool(CAMPAIGN_HOME_TOOL_NAME);
  expect(await take(false)).toMatchObject({ campaign, chat: { kind: "assistant", id } });
  await expect(opened).resolves.toEqual({ result: CAMPAIGN_HOME_RESULTS.opened });
  const again = tool(CAMPAIGN_HOME_TOOL_NAME);
  await take(true);
  await expect(again).resolves.toEqual({ result: CAMPAIGN_HOME_RESULTS.already });
  // No call names a campaign or a chat.
  await expect(tool(CAMPAIGN_HOME_TOOL_NAME, { campaign: randomUUID() })).rejects.toThrow();
  expect(homeTabs.requests()).toEqual([]);

  // Its subagent has no gateway of its own: it gets the one tool, for its own chat. The fake Git
  // makes no folder, and a subagent's provider starts only in its real worktree, so make it.
  const addWorktree = git.addWorktree.bind(git);
  git.addWorktree = async (spec, signal) => {
    await mkdir(spec.path, { recursive: true });
    return addWorktree(spec, signal);
  };
  const context = await tool("code60_get_context");
  const { task } = (await tool("code60_tasks", {
    action: "create",
    task: { title: "Fix the typo" },
  })) as unknown as CampaignTask;
  const worker = await tool("code60_dispatch_agent", {
    ...{ scope: context.scope, requestId: "typo", prompt: "Fix the typo" },
    campaignTask: task.id,
  });
  // The subagent's own session starts with the one-tool server and no Code60 gateway.
  const serversOf = (session: (typeof agents.sessions)[number]) =>
    session.spec?.mcpServers?.map((server) => server.name) ?? [];
  const subagents = () =>
    agents.sessions.filter((each) => serversOf(each).includes("code60-campaign"));
  await vi.waitFor(() => expect(subagents()).toHaveLength(1), wait);
  expect(serversOf(subagents()[0] as (typeof agents.sessions)[number])).not.toContain("code60");
  expect(offered).toHaveLength(1);
  // While it runs, its open is for its own chat, named by its real run id, and is answered.
  const fromWorker = offered[0]?.(CAMPAIGN_HOME_TOOL_NAME, {});
  expect(await take(false)).toMatchObject({
    campaign,
    chat: { kind: "worker", id: worker.runId },
  });
  await expect(fromWorker).resolves.toEqual({
    content: [{ type: "text", text: CAMPAIGN_HOME_RESULTS.opened }],
    isError: false,
  });

  // Once its session has ended, a call through what it was given is withdrawn at once and
  // leaves nothing for the page to take.
  await tool("code60_stop_agent", { scope: context.scope, runId: worker.runId });
  await vi.waitFor(async () => {
    const late = offered[0]?.(CAMPAIGN_HOME_TOOL_NAME, {});
    // A call made before the session has closed still waits: settle it, and look again.
    const [early] = homeTabs.requests();
    if (early) homeTabs.claim({ id: early.id, already: true });
    await expect(late).resolves.toEqual({
      content: [{ type: "text", text: CAMPAIGN_HOME_RESULTS.unshown }],
      isError: false,
    });
    expect(homeTabs.requests()).toEqual([]);
  }, wait);

  // An archived campaign is refused, and no request is made.
  await archive(true);
  await expect(offered[0]?.(CAMPAIGN_HOME_TOOL_NAME, {})).resolves.toEqual({
    content: [{ type: "text", text: CAMPAIGN_HOME_REFUSALS.archived }],
    isError: true,
  });
  expect(homeTabs.requests()).toEqual([]);
});

it("owns what it claims until it is archived, and its subagent until that run ends", async () => {
  const agent = await add("Fix small bugs yourself.");
  const chat = await open(agent.id);
  await host.action({ type: "send", id: chat, text: "Fix the typo" });
  await vi.waitFor(() => expect(chatOf(agent.id)?.run?.status).toBe("idle"), wait);
  const work = { project, epoch: 1, campaignId: campaign };
  const read = async (id: string) =>
    (await plugins.campaigns.tool("code60_tasks", { action: "read", id }, work)) as CampaignTask;
  const { task } = (await tool("code60_tasks", {
    action: "create",
    task: { title: "Fix the typo" },
  })) as unknown as CampaignTask;
  // Its gateway knows who it is; an argument cannot say otherwise.
  await expect(
    tool("code60_tasks", { action: "claim", id: task.id, owner: "work_owner" }),
  ).rejects.toThrow();
  const claimed = (await tool("code60_tasks", { action: "claim", id: task.id })) as {
    task: CampaignTask["task"];
  };
  expect(claimed.task.owner).toMatchObject({
    kind: "assistant",
    id: agent.id,
    label: "Bug Tracker",
  });
  const context = await tool("code60_get_context");
  const scope = context.scope;
  const worker = await tool("code60_dispatch_agent", {
    ...{ scope, requestId: "typo", prompt: "Fix the typo", campaignTask: task.id },
  });
  await plugins.campaigns.tool(
    "code60_tasks",
    { action: "assign", id: task.id, owner: `worker:${worker.runId}` },
    work,
  );
  expect((await read(task.id)).task.owner).toMatchObject({ kind: "worker", id: worker.runId });
  await tool("code60_stop_agent", { scope, runId: worker.runId });
  await vi.waitFor(async () => expect((await read(task.id)).task.owner).toBeUndefined(), wait);
  expect((await read(task.id)).task.notes).toContain("no longer owns this task: its run ended.");
  await expect(
    plugins.campaigns.tool(
      "code60_tasks",
      { action: "assign", id: task.id, owner: `worker:${worker.runId}` },
      work,
    ),
  ).rejects.toThrow("is not running, so it cannot own a task");
  await tool("code60_tasks", { action: "claim", id: task.id });
  await host.manage({ type: "archive", id: agent.id, revision: agent.revision });
  const after = await read(task.id);
  expect(after.task.owner).toBeUndefined();
  expect(after.task.notes?.split("\n\n").at(-1)).toBe(
    "Bug Tracker no longer owns this task: the assistant was archived.",
  );
});

it("holds check-ins at the daily limit until it is raised, and still answers the person", async () => {
  const { id } = await add();
  const chat = await open(id);
  vi.spyOn(plugins.campaigns, "heldUntil").mockReturnValue(Date.now() + 3_600_000);
  minutes += 60;
  await scheduler.tick();
  await vi.waitFor(async () => expect((await hub.list())[0]).toHaveProperty("pending"), wait);
  expect(session().prompts).toHaveLength(0);
  await host.action({ type: "send", id: chat, text: "Hello" });
  await vi.waitFor(() => expect(session().prompts).toHaveLength(1), wait);
  vi.mocked(plugins.campaigns.heldUntil).mockReturnValue(undefined);
  await limit(null);
  await vi.waitFor(() => expect(session().prompts).toHaveLength(2), wait);
  expect(session().prompts[1]).toContain(goal.statement);
});

it("stops with its campaign, keeps its history, and opens again after it", async () => {
  const { id } = await add();
  const chat = await open(id);
  await host.action({ type: "send", id: chat, text: "Hello" });
  await vi.waitFor(() => expect(chatOf(id)?.run?.status).toBe("idle"), wait);
  expect(plugins.campaigns.active()[0]?.assistants).toEqual([{ id, name: "Bug Tracker" }]);
  await archive(true);
  expect(session().stops.length).toBeGreaterThan(0);
  expect(chatOf(id)).toBeUndefined();
  await expect(host.manage({ type: "open", id })).rejects.toThrow("Reopen this assistant's");
  minutes += 60;
  await scheduler.tick();
  expect(agents.sessions).toHaveLength(2);
  await expect(
    host.manage({ type: "create", name: "Late", instructions: "x", campaign }),
  ).rejects.toThrow("archived");
  await archive(false);
  await open(id);
  // The check-in that came due meanwhile runs once now, with the earlier conversation.
  await vi.waitFor(() => expect(agents.sessions[2]?.prompts).toHaveLength(1), wait);
  expect(agents.sessions[2]?.prompts[0]).toContain("Hello");
  expect(agents.sessions[2]?.prompts[0]).toContain(goal.statement);
});

it("gives a new campaign its Orchestrator once, which works when it is told of something", async () => {
  const id = randomUUID();
  const create = () => plugins.invoke("campaigns", "create", { ...identity, id, title: "Exports" });
  await create();
  await create();
  const [made, ...more] = plugins.campaigns.assistants(id);
  expect(more).toEqual([]);
  expect(made?.name).toBe("Orchestrator");
  // It has no check-ins, and nothing opens it until there is something for it.
  expect(await hub.list()).toEqual([]);
  expect(agents.sessions).toHaveLength(1);
  const assistantId = made?.address.slice("assistant:".length) ?? "";
  const scope = { project, epoch: 1, campaignId: id };
  // An update about work it asked for opens it, as its own turn.
  plugins.campaigns.attachDelivery({
    tip: async () => ({ commit: "1".repeat(40), uncommitted: false }),
    repository: async () => ({ defaultBranch: "main" }),
    review: async () => ({ decision: "approve", summary: "Good.", findings: [] }),
    turnTime: () => 0,
  } as never);
  await plugins.campaigns.tool(
    "code60_review",
    { branch: "code60/claude-1", title: "Add", brief: "Check it" },
    { ...scope, assistantId },
  );
  await vi.waitFor(() => expect(session()?.prompts).toHaveLength(1), wait);
  const [prompt = ""] = session().prompts;
  expect(prompt).toContain("You are the Orchestrator.");
  expect(prompt).toContain("--- Campaign update ---");
  expect(prompt).toContain("Independent review of code60/claude-1");
  // Archived, it is not made again, and the campaign goes on without it.
  await vi.waitFor(() => expect(chatOf(assistantId)?.run?.status).toBe("idle"), wait);
  await host.manage({ type: "archive", id: assistantId, revision: 1 });
  await create();
  expect(plugins.campaigns.assistants(id)).toEqual([]);
});

it("keeps campaign tools from an assistant outside a campaign", async () => {
  const { agent } = await host.manage({ type: "create", name: "Reviewer", instructions: "Review" });
  await open(agent?.id ?? "");
  const env = session().spec?.mcpServers?.find((entry) => entry.name === "code60");
  expect(JSON.stringify(env)).toContain('"value":"assistant"');
});

it("adds one with no schedule that works only when messaged, and takes one on and off later", async () => {
  const { agent, problem } = await host.manage({
    ...{ type: "create", name: "Bug Tracker", instructions: "Answer when asked." },
    campaign,
  });
  expect(problem).toBeUndefined();
  const id = agent?.id ?? "";
  expect(await hub.list()).toEqual([]);
  // No check-in ever starts it on its own.
  minutes += 24 * 60;
  await scheduler.tick();
  expect(agents.sessions).toHaveLength(1);
  const chat = await open(id);
  await host.action({ type: "send", id: chat, text: "Anything new?" });
  await vi.waitFor(() => expect(session().prompts).toHaveLength(1), wait);
  expect(session().prompts[0]).toContain("Answer when asked.");
  await vi.waitFor(() => expect(chatOf(id)?.run?.status).toBe("idle"), wait);
  // Asked to, it sets itself a schedule, which then runs.
  await tool("code60_set_schedule", {
    ...{ name: "Check-in", brief: "Look at the bug reports.", everyMinutes: 60 },
  });
  const [schedule] = await hub.list();
  expect(schedule).toMatchObject({ owner: { kind: "assistant", id }, name: "Check-in" });
  minutes += 60;
  await scheduler.tick();
  await vi.waitFor(() => expect(session().prompts).toHaveLength(2), wait);
  expect(session().prompts[1]).toContain("Look at the bug reports.");
  await vi.waitFor(() => expect(chatOf(id)?.run?.status).toBe("idle"), wait);
  // The person ends it from Timers, and it is back to working only when messaged.
  await hub.request({ action: "scheduleEnd", id: schedule?.scheduleId ?? "" });
  expect(await hub.list()).toEqual([]);
  minutes += 120;
  await scheduler.tick();
  expect(session().prompts).toHaveLength(2);
});
