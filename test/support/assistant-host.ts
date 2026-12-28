import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, vi } from "vitest";
import { assignAgentHandle } from "../../src/application/agent-handles.js";
import { ApplicationAgents } from "../../src/application/application-agents.js";
import { ScheduleHub } from "../../src/application/conversation-schedules.js";
import {
  HostPlugins,
  migratePlugins,
  PLUGIN_MIGRATIONS,
  sqliteStore,
} from "../../src/application/plugins/index.js";
import type { AgentHandle, ConfirmationId } from "../../src/bridge/index.js";
import { DEFAULT_CONFIG, defaultDeps } from "../../src/core/index.js";
import { createMcpGateway } from "../../src/gateway/mcp-gateway.js";
import { FakeAgents, FakeGit, FakeProcesses, type FakeSession } from "../fakes.js";
import { UNIT_CONDITION_WAIT_MS } from "./budgets.js";
import { attachMemoryScheduler } from "./memory-scheduler.js";
import { attachRelayMailbox } from "./relay-mailbox.js";

const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
export const wait = { timeout: UNIT_CONDITION_WAIT_MS };
const config = {
  ...DEFAULT_CONFIG,
  agents: { claude: DEFAULT_CONFIG.agents.claude!, codex: DEFAULT_CONFIG.agents.codex! },
};

/**
 * Relay and the Custom Assistants against their real conversations, the real campaign store,
 * the real mailbox and a scheduler in memory. Only providers and Git are fakes, and the page's
 * dialog answers as `answer` says.
 */
export async function assistantHost({
  assignHandle,
}: {
  /** How a new side chat gets its handle, as the controller wires it; null wires none. */
  assignHandle?: (() => AgentHandle) | null;
} = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-assistant-host-")));
  const project = join(root, "shop");
  await mkdir(project);
  const home = join(root, "data", ".code60_workspace");
  await mkdir(home, { recursive: true, mode: 0o700 });
  let minutes = 0;
  const clock = () => new Date(Date.now() + minutes * 60_000);
  const agents = new FakeAgents();
  const git = new FakeGit();
  git.repoInfo = async () => ({ topLevel: project, commonDir: join(project, ".git") });
  git.tasks = { snapshot: async () => "c0ffee" } as unknown as NonNullable<FakeGit["tasks"]>;
  const hub = new ScheduleHub();
  const { scheduler } = attachMemoryScheduler(hub, clock);
  const db = new (sqlite().DatabaseSync)(":memory:");
  db.exec("CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const store = sqliteStore(db, join(home, "Capabilities"));
  migratePlugins(store, PLUGIN_MIGRATIONS);
  const identity = { projectId: randomUUID(), databaseEpoch: 1 };
  const plugins = new HostPlugins({
    project: () => project,
    knownProjects: () => [{ id: identity.projectId, path: project }],
    assertDatabase: () => undefined,
    write: (_epoch, operation) => operation(),
    storage: () => store,
    confirm: async () => true,
    now: () => clock().toISOString(),
    changed: vi.fn(),
  });
  const campaign = randomUUID();
  await plugins.invoke("campaigns", "create", { ...identity, id: campaign, title: "Refunds" });
  const asked: { presentation: ConfirmationId; detail: string }[] = [];
  const page = { answer: true };
  const env = { XDG_STATE_HOME: join(root, "state") };
  const host: ApplicationAgents = new ApplicationAgents(
    { ...defaultDeps(), agents, git, processes: new FakeProcesses() },
    env,
    vi.fn(),
    {
      confirm: async (presentation: ConfirmationId, detail: string) => {
        asked.push({ presentation, detail });
        return page.answer;
      },
    },
    ...([undefined, undefined, undefined, undefined, undefined, undefined] as const),
    hub,
    undefined,
    // As the controller wires it: every loaded chat's and subagent's handle, and the catalog's.
    assignHandle === undefined
      ? () => assignAgentHandle({ all: () => [] } as never, host)
      : (assignHandle ?? undefined),
  );
  host.attachMcpGateway(createMcpGateway);
  host.attachCampaigns({ campaigns: () => plugins.campaigns, databaseEpoch: () => 1 });
  attachRelayMailbox(host, env);
  await host.sync("claude", config);
  // Relay opens its own session after this returns. It is the first one.
  await vi.waitFor(() => expect(agents.sessions).toHaveLength(1), wait);

  const chatOf = (id: string) => host.snapshots(true).find((chat) => chat.customAgentId === id);
  return {
    root,
    host,
    agents,
    git,
    hub,
    scheduler,
    plugins,
    campaign,
    identity,
    asked,
    page,
    env,
    later(by: number) {
      minutes += by;
    },
    chatOf,
    async open(id: string): Promise<string> {
      const { conversationId } = await host.manage({ type: "open", id });
      await vi.waitFor(() => expect(chatOf(id)?.run?.status).toBe("idle"), wait);
      return conversationId ?? "";
    },
    /** Calls a tool through the gateway of the session, as that session would. */
    async tool(session: FakeSession, name: string, args: unknown = {}) {
      const server = session.spec?.mcpServers?.find((entry) => entry.name === "code60");
      if (!server || "type" in server) throw new Error("Missing gateway");
      const values = Object.fromEntries((server.env ?? []).map(({ name, value }) => [name, value]));
      const response = await fetch(values.CODE60_MCP_GATEWAY_URL!, {
        method: "POST",
        headers: {
          authorization: `Bearer ${values.CODE60_MCP_GATEWAY_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name, arguments: args }),
      });
      const body = (await response.json()) as { error?: string; result?: unknown };
      if (!response.ok) throw new Error(body.error);
      return body.result as Record<string, unknown>;
    },
    async close() {
      await host.shutdown(true);
      await rm(root, { recursive: true, force: true });
    },
  };
}
export type AssistantHost = Awaited<ReturnType<typeof assistantHost>>;
