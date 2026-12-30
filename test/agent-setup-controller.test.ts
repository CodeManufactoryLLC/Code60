import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ChatCheckpoints } from "../src/application/chat-checkpoints.js";
import { ApplicationHost } from "../src/application/controller.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase, sqliteAvailable } from "../src/application/projects.js";
import type { CoreDeps } from "../src/core/index.js";
import { createMcpGateway } from "../src/gateway/mcp-gateway.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses, type TurnScript } from "./fakes.js";
import { projectChat, relayChat } from "./support/host-view.js";

const directories: string[] = [];
const controllers: ApplicationHost[] = [];
afterEach(async () => {
  await Promise.all(controllers.splice(0).map((controller) => controller.shutdown(true)));
  await Promise.all(
    directories.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});
/** The project's chat opened most recently, as a window showing the project shows it. */
function shownChat(controller: ApplicationHost, projectId: string) {
  const chat = projectChat(controller.snapshot(), projectId);
  if (!chat) throw new Error("The project has no chat");
  return chat;
}
/** Relay starts when setup finishes; provider changes wait until its start settles. */
async function relayIdle(controller: ApplicationHost) {
  await vi.waitFor(() => expect(relayChat(controller.snapshot()).run?.status).toBe("idle"));
}

async function fixture(script?: TurnScript) {
  const dir = await fs.mkdtemp(join(tmpdir(), "code60-setup-controller-"));
  directories.push(dir);
  const agents = new FakeAgents(script);
  const preferences = filePreferences(join(dir, "state", "desktop.json"));
  const detect = vi.fn(async () => {});
  const openDatabase = vi.fn(openProjectDatabase);
  const env = { XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "state") };
  const create = () => {
    const controller = new ApplicationHost(
      {
        agents,
        fs: fs as unknown as CoreDeps["fs"],
        git: new FakeGit(),
        clock: new FakeClock(),
        processes: new FakeProcesses(),
        ownerPid: process.pid,
      },
      env,
      { confirm: async () => true },
      { mcpGateway: createMcpGateway, preferences, openDatabase, detectAgent: detect },
    );
    controllers.push(controller);
    return controller;
  };
  const controller = create();
  await controller.restore();
  const identity = () => ({ sessionId: controller.snapshot().agentSetup?.session?.id ?? "" });
  const attempt = (provider: string) =>
    controller.providers.attemptAgentSetup({ ...identity(), provider });
  return { dir, controller, agents, preferences, detect, openDatabase, create, identity, attempt };
}
it("persists orchestration approval independently of provider setup and enables review on read failure", async () => {
  const { controller, create, dir, identity, attempt, preferences } = await fixture();
  expect(controller.snapshot().orchestration.allowAll).toBe(true);
  await controller.providers.setOrchestrationAutoApproval(false);
  await controller.providers.beginAgentSetup({ mode: "primary" });
  await attempt("claude");
  await controller.providers.finishAgentSetup(identity());
  expect(controller.snapshot().orchestration.allowAll).toBe(false);
  const restarted = create();
  await restarted.restore();
  expect(restarted.snapshot().orchestration.allowAll).toBe(false);
  vi.spyOn(preferences, "setOrchestrationAutoApproval").mockRejectedValueOnce(
    new Error("read-only"),
  );
  await expect(restarted.providers.setOrchestrationAutoApproval(true)).rejects.toThrow("read-only");
  expect(restarted.snapshot().orchestration.allowAll).toBe(false);
  const path = join(dir, "state", "desktop.json");
  await fs.writeFile(path, "{unfinished");
  await expect(restarted.providers.setOrchestrationAutoApproval(true)).rejects.toThrow();
  expect(await fs.readFile(path, "utf8")).toBe("{unfinished");
  await fs.writeFile(path, '{"orchestrationAutoApproval":"invalid"}');
  await restarted.restore();
  expect(restarted.snapshot().orchestration.allowAll).toBe(false);
  expect(restarted.snapshot().warnings).toContainEqual(
    expect.stringContaining("will require review"),
  );
});
it("keeps GitHub auto-approval separate, off by default, and off again when it cannot be read", async () => {
  const { controller, create, dir } = await fixture();
  // Off by default, even though general auto-approval starts on.
  expect(controller.snapshot().orchestration).toMatchObject({
    allowAll: true,
    githubAutoApproval: false,
  });
  await controller.providers.setGithubAutoApproval(true);
  expect(controller.snapshot().orchestration).toMatchObject({
    allowAll: true,
    githubAutoApproval: true,
  });
  const restarted = create();
  await restarted.restore();
  expect(restarted.snapshot().orchestration.githubAutoApproval).toBe(true);
  // Turning general auto-approval off leaves the GitHub switch alone, and the reverse.
  await restarted.providers.setOrchestrationAutoApproval(false);
  expect(restarted.snapshot().orchestration.githubAutoApproval).toBe(true);
  // The project trust dialog's choice turns both off.
  await restarted.providers.setOrchestrationAutoApproval(true);
  await restarted.providers.disableAutoApproval();
  expect(restarted.snapshot().orchestration).toMatchObject({
    allowAll: false,
    githubAutoApproval: false,
  });
  await fs.writeFile(join(dir, "state", "desktop.json"), '{"githubAutoApproval":"invalid"}');
  await restarted.restore();
  expect(restarted.snapshot().orchestration.githubAutoApproval).toBe(false);
  expect(restarted.snapshot().warnings).toContainEqual(
    expect.stringContaining("will ask before each GitHub change"),
  );
});
it("restores saved global rules at startup and warns when they cannot be read", async () => {
  const { controller, create, dir } = await fixture();
  expect(controller.providers.globalRules.text()).toBe("");
  await controller.providers.globalRules.save("Use metric units.");
  const restarted = create();
  await restarted.restore();
  expect(restarted.providers.globalRules.text()).toBe("Use metric units.");
  expect(restarted.snapshot().warnings).not.toContainEqual(expect.stringContaining("global rules"));

  await fs.writeFile(join(dir, "state", "desktop.json"), '{"globalRules":5}');
  const unreadable = create();
  await unreadable.restore();
  expect(unreadable.providers.globalRules.text()).toBe("");
  expect(unreadable.snapshot().warnings).toContainEqual(
    expect.stringContaining("Could not read the saved global rules"),
  );
});
it("requires setup for legacy installations and cannot bypass the gate through old IPC", async () => {
  const { dir, controller, openDatabase, agents } = await fixture();
  // Earlier releases saved a provider name without a verified setup record.
  await fs.mkdir(join(dir, "state"), { recursive: true, mode: 0o700 });
  await fs.writeFile(
    join(dir, "state", "desktop.json"),
    JSON.stringify({ orchestrationProvider: "claude" }),
    { mode: 0o600 },
  );
  await controller.restore();
  expect(controller.snapshot().agentSetup?.complete).toBe(false);
  expect(controller.snapshot().agents).toEqual([]);
  await expect(controller.providers.setOrchestrationProvider("claude")).rejects.toThrow(
    "Use agent setup",
  );
  await expect(controller.chats.orchestrationChatAction({ type: "new" })).rejects.toThrow();
  expect(agents.specs).toEqual([]);
  expect(openDatabase).not.toHaveBeenCalled();
});
it("sets up primary and two additions before a database, persists identities and restores transient connection state", async () => {
  const { dir, controller, agents, preferences, create, identity, attempt, openDatabase } =
    await fixture();
  await fs.mkdir(join(dir, "config", "code60"), { recursive: true });
  await fs.writeFile(
    join(dir, "config", "code60", "mcp.json"),
    JSON.stringify({
      version: 1,
      servers: { tools: { label: "Tools", enabled: true, type: "stdio", command: "node" } },
    }),
  );
  await controller.polling.poll(["config"]);
  await controller.providers.beginAgentSetup({ mode: "primary" });
  await attempt("claude");
  await attempt("codex");
  await attempt("droid");
  expect(controller.snapshot().agents).toEqual([]);
  expect(await preferences.agentSetup?.()).toBeNull();
  const snapshot = controller.snapshot();
  expect(snapshot.agentSetup?.session?.primary).toBe("claude");
  // Snapshots are detached; a renderer cannot mutate main's verified membership.
  snapshot.agentSetup?.session?.verified.push("kiro");
  await controller.providers.finishAgentSetup(identity());
  expect(controller.snapshot().agents).toEqual(["claude", "codex", "droid"]);
  expect(agents.specs).toHaveLength(3);
  expect(agents.specs.every((spec) => spec.mcpServers === undefined)).toBe(true);
  expect(agents.sessions.every((s) => s.prompts.length === 0 && s.stops.length === 1)).toBe(true);
  const restarted = create();
  await restarted.restore();
  expect(restarted.snapshot().agentSetup).toMatchObject({
    complete: true,
    primary: "claude",
    enabled: ["claude", "codex", "droid"],
    session: null,
  });
  expect(restarted.snapshot().orchestration.connection).toBe("idle");
  expect(openDatabase).not.toHaveBeenCalled();
});
it("keeps reload state and cancellation cannot persist a late successful candidate", async () => {
  const { controller, agents, identity, attempt } = await fixture();
  await controller.providers.beginAgentSetup({ mode: "primary" });
  agents.startGate = new Promise(() => {});
  const pending = attempt("claude");
  await vi.waitFor(() =>
    expect(controller.snapshot().agentSetup?.session?.phase).toBe("connecting"),
  );
  const sessionId = identity().sessionId;
  await controller.providers.cancelAgentSetup();
  await pending;
  expect(identity().sessionId).toBe(sessionId);
  expect(controller.snapshot().agentSetup?.session).toMatchObject({
    phase: "select",
    verified: [],
  });
  await expect(controller.providers.finishAgentSetup(identity())).rejects.toThrow();
});
it("rechecks config before committing or dispatching and retains preferences on failure", async () => {
  const { dir, controller, preferences, identity, attempt } = await fixture();
  await controller.providers.beginAgentSetup({ mode: "primary" });
  await attempt("claude");
  await fs.mkdir(join(dir, "config/code60"), { recursive: true });
  await fs.writeFile(
    join(dir, "config/code60/config.json"),
    JSON.stringify({ agents: { claude: { command: ["different"] } } }),
  );
  await expect(controller.providers.finishAgentSetup(identity())).rejects.toThrow(
    "commands changed",
  );
  expect(await preferences.agentSetup?.()).toBeNull();
  expect(controller.snapshot().agents).toEqual([]);
});
it("a failed addition remains disabled after abandonment", async () => {
  const { controller, agents, identity, attempt } = await fixture();
  await controller.providers.beginAgentSetup({ mode: "primary" });
  await attempt("claude");
  await controller.providers.finishAgentSetup(identity());
  await controller.providers.beginAgentSetup({ mode: "add" });
  agents.startError = new Error("Please log in");
  await attempt("codex");
  await expect(controller.providers.finishAgentSetup(identity())).rejects.toThrow();
  await controller.providers.abandonAgentSetup(identity());
  expect(controller.snapshot().agents).toEqual(["claude"]);
  expect(controller.snapshot().orchestration.provider).toBe("claude");
});

it.runIf(sqliteAvailable())(
  "enforces enabled membership in manual dispatch and authenticated worker tools",
  async () => {
    let working = false;
    const { dir, controller, agents, identity, attempt } = await fixture(() =>
      working ? "hang" : "end_turn",
    );
    await controller.providers.beginAgentSetup({ mode: "primary" });
    await attempt("claude");
    await controller.providers.finishAgentSetup(identity());
    await controller.connect(join(dir, "projects.sqlite"), true);
    await vi.waitFor(() => expect(relayChat(controller.snapshot()).run?.status).toBe("idle"));
    const projectId = await controller.open(dir);
    const shown = () => ({
      projectId,
      databaseEpoch: controller.snapshot().databaseEpoch as number,
    });
    const request = { agents: ["codex"], allow: [], allowAll: false };
    await expect(controller.runs.start({ ...request, ...shown() })).rejects.toThrow(
      "unknown agent",
    );
    expect(controller.snapshot().runs).toEqual([]);
    // A project chat, given a person's task, holds the worker tools.
    await controller.chats.orchestrationChatAction({ type: "new", projectId: shown().projectId });
    await vi.waitFor(() => {
      expect(shownChat(controller, projectId).kind).toBe("project");
      expect(shownChat(controller, projectId).run?.status).toBe("idle");
    });
    await controller.chats.orchestrationChatAction({
      type: "send",
      id: shownChat(controller, projectId).run?.id as string,
      text: "Human task",
    });
    await vi.waitFor(() => expect(shownChat(controller, projectId).run?.status).toBe("idle"));
    const server = agents.specs.findLast((spec) => spec.mcpServers)?.mcpServers?.[0];
    if (!server || !("env" in server)) throw new Error("Missing chat gateway");
    const env = Object.fromEntries(server.env.map((item) => [item.name, item.value]));
    const call = async (name: string, args = {}) => {
      const response = await fetch(env.CODE60_MCP_GATEWAY_URL as string, {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.CODE60_MCP_GATEWAY_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name, arguments: args }),
      });
      return { status: response.status, body: await response.json() };
    };
    const context = await call("code60_get_context");
    expect(context.body.result.providers).toEqual(["claude"]);
    const denied = await call("code60_dispatch_agent", {
      scope: context.body.result.scope,
      requestId: "disabled",
      provider: "codex",
      prompt: "No dispatch",
    });
    expect(denied.status).toBe(400);
    expect(denied.body.error).toContain("not enabled");
    expect(controller.snapshot().runs).toEqual([]);
    const chatId = shownChat(controller, projectId).run?.id;
    await controller.providers.beginAgentSetup({ mode: "add" });
    await attempt("codex");
    await controller.providers.finishAgentSetup(identity());
    expect(shownChat(controller, projectId).run?.id).toBe(chatId);
    expect((await call("code60_get_context")).body.result.providers).toEqual(["claude", "codex"]);
    await controller.providers.providerAction({ type: "disconnect", provider: "codex" });
    expect(shownChat(controller, projectId).run?.id).toBe(chatId);
    expect((await call("code60_get_context")).body.result.providers).toEqual(["claude"]);
    await controller.providers.beginAgentSetup({ mode: "add" });
    await attempt("codex");
    await controller.providers.finishAgentSetup(identity());
    // Existing sessions capture their script when created; keep this turn active
    // until teardown rather than relying on the timing of an already-ended turn.
    working = true;
    await controller.chats.orchestrationChatAction({
      type: "send",
      id: chatId as string,
      text: "work",
    });
    // The request becomes active once its prompt event is delivered.
    await vi.waitFor(async () =>
      expect((await call("code60_browser", { action: "status" })).body.result).toMatchObject({
        mode: "headless",
        connected: false,
      }),
    );
    expect(
      (await call("code60_browser", { action: "set-mode", mode: "visible" })).body.result,
    ).toMatchObject({ mode: "visible", connected: false });
    expect((await call("code60_browser", { action: "set-mode", mode: "native" })).status).toBe(400);
    expect(controller.snapshot().agentSetup?.management?.blockedReason).toBeNull();
    expect(controller.snapshot().agentSetup?.management?.primaryBlockedReason).toBeNull();
    // Only the existing project request should hang, not a new idle Relay connection.
    working = false;
    await controller.providers.providerAction({ type: "set-primary", provider: "codex" });
    await relayIdle(controller);
    expect(controller.defaultProvider()).toBe("codex");
    await controller.chats.syncOrchestrationChat();
    expect(shownChat(controller, projectId).run).toMatchObject({
      id: chatId,
      status: "running",
      agent: "claude",
    });
    await controller.providers.providerAction({ type: "move", provider: "claude", index: 0 });
    await expect(controller.providers.beginAgentSetup({ mode: "primary" })).rejects.toThrow(
      "active orchestration work",
    );
    // Disconnecting a non-primary provider not pinned by a busy assistant still works while busy.
    await controller.providers.providerAction({ type: "disconnect", provider: "codex" });
    expect(controller.snapshot().agentSetup?.enabled).toEqual(["claude"]);
  },
);

it("publishes management eligibility, saves membership changes and preserves it across restart", async () => {
  const { controller, preferences, agents, create, identity, attempt } = await fixture();
  await controller.providers.beginAgentSetup({ mode: "primary" });
  await attempt("claude");
  await attempt("codex");
  expect(controller.snapshot().agentSetup?.management?.blockedReason).toContain("setup");
  await controller.providers.finishAgentSetup(identity());
  await relayIdle(controller);
  expect(controller.snapshot().agentSetup?.management?.blockedReason).toBeNull();
  const defaults = {
    version: 1 as const,
    providers: { claude: { worker: [{ configId: "model", value: "saved", name: "Saved" }] } },
  };
  await preferences.setModelDefaults?.(defaults);
  const probeCount = agents.specs.length;
  await controller.providers.setOrchestrationAutoApproval(false);
  await controller.providers.providerAction({ type: "set-primary", provider: "codex" });
  expect(controller.snapshot().orchestration).toMatchObject({ provider: "codex", allowAll: false });
  // Set as Primary moves the provider to position 1.
  expect(controller.snapshot().agents).toEqual(["codex", "claude"]);
  // Changing the primary restarts Relay on it and probes nothing.
  await relayIdle(controller);
  expect(agents.specs.slice(probeCount).map((spec) => spec.name)).toEqual(["codex"]);
  await controller.providers.providerAction({ type: "disconnect", provider: "claude" });
  expect(await preferences.agentSetup?.()).toMatchObject({ primary: "codex", enabled: ["codex"] });
  const restored = create();
  await restored.restore();
  expect(restored.snapshot().agents).toEqual(["codex"]);
  expect(await preferences.modelDefaults?.()).toEqual(defaults);
  expect(restored.snapshot().orchestration.provider).toBe("codex");
});

it("disconnects the only provider, keeps model defaults, and reconnects through first-run setup", async () => {
  const { controller, preferences, create, identity, attempt, dir } = await fixture();
  await controller.providers.beginAgentSetup({ mode: "primary" });
  await attempt("claude");
  await controller.providers.finishAgentSetup(identity());
  await relayIdle(controller);
  const defaults = {
    version: 1 as const,
    providers: { claude: { worker: [{ configId: "model", value: "saved", name: "Saved" }] } },
  };
  await preferences.setModelDefaults?.(defaults);
  await controller.providers.providerAction({ type: "disconnect", provider: "claude" });
  expect(controller.snapshot().agentSetup).toMatchObject({
    complete: false,
    primary: null,
    enabled: [],
  });
  expect(controller.snapshot().agents).toEqual([]);
  expect(controller.snapshot().orchestration.provider).toBeNull();
  expect(await preferences.agentSetup?.()).toBeNull();
  const saved = JSON.parse(await fs.readFile(join(dir, "state", "desktop.json"), "utf8"));
  expect(saved.agentSetup).toBeNull();
  expect(saved).not.toHaveProperty("orchestrationProvider");
  expect(await preferences.modelDefaults?.()).toEqual(defaults);
  const restored = create();
  await restored.restore();
  expect(restored.snapshot().agentSetup).toMatchObject({ complete: false, enabled: [] });
  await expect(restored.providers.beginAgentSetup({ mode: "add" })).rejects.toThrow(
    "primary first",
  );
  await restored.providers.beginAgentSetup({ mode: "primary" });
  await restored.providers.attemptAgentSetup({
    sessionId: restored.snapshot().agentSetup?.session?.id ?? "",
    provider: "claude",
  });
  await restored.providers.finishAgentSetup({
    sessionId: restored.snapshot().agentSetup?.session?.id ?? "",
  });
  expect(restored.snapshot().agentSetup).toMatchObject({ complete: true, primary: "claude" });
  expect(restored.snapshot().orchestration.provider).toBe("claude");
});

it("rejects duplicate queued management requests and retains state when persistence fails", async () => {
  const { controller, preferences, identity, attempt } = await fixture();
  await controller.providers.beginAgentSetup({ mode: "primary" });
  await attempt("claude");
  await attempt("codex");
  await controller.providers.finishAgentSetup(identity());
  await relayIdle(controller);
  const save = vi
    .spyOn(preferences, "setAgentSetup")
    .mockRejectedValueOnce(new Error("Save failed. Retry."));
  const pending = controller.providers.providerAction({ type: "set-primary", provider: "codex" });
  expect(controller.snapshot().agentSetup?.management?.blockedReason).toContain("Wait");
  await expect(
    controller.providers.providerAction({ type: "disconnect", provider: "codex" }),
  ).rejects.toThrow("Wait");
  await expect(pending).rejects.toThrow("Save failed");
  expect(controller.snapshot().orchestration.provider).toBe("claude");
  expect(controller.snapshot().agents).toEqual(["claude", "codex"]);
  expect(controller.snapshot().agentSetup?.management?.blockedReason).toBeNull();
  save.mockRestore();
  await controller.providers.providerAction({ type: "set-primary", provider: "codex" });
  expect(controller.snapshot().orchestration.provider).toBe("codex");
});
it("excludes Relay sends throughout a pending primary-provider write", async () => {
  const { controller, preferences, identity, attempt } = await fixture();
  await controller.providers.beginAgentSetup({ mode: "primary" });
  await attempt("claude");
  await attempt("codex");
  await controller.providers.finishAgentSetup(identity());
  await vi.waitFor(() => expect(relayChat(controller.snapshot()).run?.status).toBe("idle"));
  const id = relayChat(controller.snapshot()).run!.id;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const original = preferences.setAgentSetup!.bind(preferences);
  const save = vi.spyOn(preferences, "setAgentSetup").mockImplementationOnce(async (record) => {
    await gate;
    await original(record);
  });
  const change = controller.providers.providerAction({ type: "set-primary", provider: "codex" });
  try {
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    await expect(async () =>
      controller.chats.orchestrationChatAction({
        type: "send",
        id,
        text: "Do not reach outgoing provider",
      }),
    ).rejects.toThrow("provider change");
  } finally {
    release();
  }
  await change;
  save.mockRestore();
  expect(controller.snapshot().orchestration.provider).toBe("codex");
});
it("preserves a pending Relay send while saving a new default", async () => {
  const { controller, agents, identity, attempt } = await fixture();
  await controller.providers.beginAgentSetup({ mode: "primary" });
  await attempt("claude");
  await attempt("codex");
  await controller.providers.finishAgentSetup(identity());
  await vi.waitFor(() => expect(relayChat(controller.snapshot()).run?.status).toBe("idle"));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const original = ChatCheckpoints.prototype.begin;
  const checkpoint = vi
    .spyOn(ChatCheckpoints.prototype, "begin")
    .mockImplementationOnce(async function (this: ChatCheckpoints, ...args) {
      await gate;
      return original.apply(this, args);
    });
  agents.script = () => "hang";
  const send = controller.chats.orchestrationChatAction({
    type: "send",
    id: relayChat(controller.snapshot()).run!.id,
    text: "Pending preparation",
  });
  try {
    await vi.waitFor(() => expect(checkpoint).toHaveBeenCalledOnce());
    await controller.providers.providerAction({ type: "set-primary", provider: "codex" });
    expect(controller.snapshot().orchestration.provider).toBe("codex");
  } finally {
    release();
    checkpoint.mockRestore();
  }
  await send;
  expect(relayChat(controller.snapshot()).run?.agent).toBe("claude");
  expect(controller.defaultProvider()).toBe("codex");
});

it.skipIf(!sqliteAvailable())(
  "retains every saved conversation when changing the primary in an open workspace",
  async () => {
    const { dir, controller, identity, attempt } = await fixture();
    await controller.providers.beginAgentSetup({ mode: "primary" });
    await attempt("claude");
    await attempt("codex");
    await controller.providers.finishAgentSetup(identity());
    const database = join(dir, "project.sqlite");
    const db = openProjectDatabase(database, true);
    db.record(dir, new Date().toISOString());
    db.close();
    await controller.connect(database, false);
    const projectId = await controller.openProject(dir, controller.snapshot().databaseEpoch);
    await controller.chats.orchestrationChatAction({ type: "new", projectId });
    await vi.waitFor(() => expect(shownChat(controller, projectId).run?.status).toBe("idle"));
    await controller.chats.orchestrationChatAction({
      type: "rename",
      id: shownChat(controller, projectId).run!.id,
      title: "Alpha",
    });
    await controller.chats.orchestrationChatAction({ type: "new", projectId });
    await vi.waitFor(() => expect(shownChat(controller, projectId).run?.status).toBe("idle"));
    await controller.chats.orchestrationChatAction({
      type: "rename",
      id: shownChat(controller, projectId).run!.id,
      title: "Beta",
    });
    await controller.providers.providerAction({ type: "set-primary", provider: "codex" });
    expect(
      controller
        .snapshot()
        .chats.filter((chat) => chat.projectId === projectId)
        .map((chat) => chat.title)
        .sort(),
    ).toEqual(["Alpha", "Beta"]);
  },
);

it("moves providers in the saved order, makes position 1 the primary and picks the default from that order", async () => {
  const { controller, preferences, create, identity, attempt } = await fixture();
  await controller.providers.beginAgentSetup({ mode: "primary" });
  await attempt("claude");
  await attempt("codex");
  await attempt("droid");
  await controller.providers.finishAgentSetup(identity());
  await relayIdle(controller);
  expect(controller.defaultProvider()).toBe("claude");
  // A move below position 1 keeps the primary and Relay's provider.
  await controller.providers.providerAction({ type: "move", provider: "droid", delta: -1 });
  expect(controller.snapshot().agentSetup).toMatchObject({
    primary: "claude",
    enabled: ["claude", "droid", "codex"],
  });
  expect(controller.snapshot().orchestration.provider).toBe("claude");
  // Moving a provider to position 1 has the same effects as Set as Primary.
  await controller.providers.providerAction({ type: "move", provider: "codex", index: 0 });
  expect(controller.snapshot().orchestration.provider).toBe("codex");
  expect(controller.snapshot().defaultAgent).toBe("codex");
  expect(await preferences.agentSetup?.()).toMatchObject({
    primary: "codex",
    enabled: ["codex", "claude", "droid"],
  });
  await relayIdle(controller);
  expect(controller.defaultProvider()).toBe("codex");
  await expect(
    controller.providers.providerAction({ type: "move", provider: "kiro", index: 0 }),
  ).rejects.toThrow("verify");
  const restored = create();
  await restored.restore();
  expect(restored.snapshot().agents).toEqual(["codex", "claude", "droid"]);
  expect(restored.snapshot().orchestration.provider).toBe("codex");
});

it("falls back to the next ready provider in the saved order, not the catalog order", async () => {
  const { dir, controller, identity, attempt } = await fixture();
  await controller.providers.beginAgentSetup({ mode: "primary" });
  await attempt("droid");
  await attempt("codex");
  await attempt("claude");
  await controller.providers.finishAgentSetup(identity());
  await relayIdle(controller);
  expect(controller.snapshot().agentSetup?.enabled).toEqual(["droid", "codex", "claude"]);
  expect(controller.defaultProvider()).toBe("droid");
  // Once Droid's command changes it is no longer verified. The catalog order would then pick
  // Claude; the saved order picks Codex. The change is this test's own config.json, so the shared
  // default configuration is never touched.
  await fs.mkdir(join(dir, "config", "code60"), { recursive: true });
  await fs.writeFile(
    join(dir, "config", "code60", "config.json"),
    JSON.stringify({ agents: { droid: { command: ["changed-droid"] } } }),
  );
  await controller.polling.poll(["config"]);
  expect(controller.snapshot().agentSetup?.enabled).toEqual(["codex", "claude"]);
  expect(controller.defaultProvider()).toBe("codex");
});

it.runIf(sqliteAvailable())(
  "changes the primary with idle and running workers without stopping their work",
  async () => {
    let working = false;
    const { dir, controller, identity, attempt } = await fixture(() =>
      working ? "hang" : "end_turn",
    );
    await controller.providers.beginAgentSetup({ mode: "primary" });
    await attempt("claude");
    await attempt("codex");
    await controller.providers.finishAgentSetup(identity());
    await controller.connect(join(dir, "projects.sqlite"), true);
    await relayIdle(controller);
    const projectId = await controller.open(dir);
    const [workerId] = await controller.runs.start({
      agents: ["claude"],
      allow: [],
      allowAll: false,
      projectId,
      databaseEpoch: controller.snapshot().databaseEpoch as number,
    });
    expect(workerId).toBeDefined();
    // Wait for the interactive worker to finish starting and sit idle while its batch stays live.
    await vi.waitFor(() => {
      expect(controller.active).toBe(true);
      expect(controller.hasBusyWork).toBe(false);
    });
    // The interactive worker batch is still live (controller.active === true), but idle.
    expect(controller.active).toBe(true);
    expect(controller.hasBusyWork).toBe(false);
    expect(controller.snapshot().agentSetup?.management?.blockedReason).toBeNull();
    expect(controller.snapshot().agentSetup?.management?.primaryBlockedReason).toBeNull();
    await controller.providers.providerAction({ type: "set-primary", provider: "codex" });
    expect(controller.snapshot().orchestration.provider).toBe("codex");
    expect(controller.snapshot().agentSetup?.primary).toBe("codex");
    await relayIdle(controller);
    // Changing the default does not stop the worker that uses the previous primary.
    working = true;
    await controller.runs.start({
      agents: ["codex"],
      allow: [],
      allowAll: false,
      prompt: "busy turn",
      projectId,
      databaseEpoch: controller.snapshot().databaseEpoch as number,
    });
    await vi.waitFor(() => expect(controller.hasBusyWork).toBe(true));
    expect(controller.snapshot().agentSetup?.management?.primaryBlockedReason).toBeNull();
    await controller.providers.providerAction({ type: "move", provider: "claude", index: 0 });
    expect(controller.defaultProvider()).toBe("claude");
    expect(controller.hasBusyWork).toBe(true);
  },
);
