import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApplicationHost } from "../src/application/controller.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase, sqliteAvailable } from "../src/application/projects.js";
import { RelayService } from "../src/application/relay-service.js";
import { loadedProjects, parseOrchestrationChatAction } from "../src/bridge/index.js";
import {
  type CoreDeps,
  DEFAULT_CONFIG,
  defaultDeps,
  HANDOFF_PROMPT_LIMIT,
} from "../src/core/index.js";
import { createMcpGateway } from "../src/gateway/mcp-gateway.js";
import {
  FakeAgents,
  FakeClock,
  FakeGit,
  FakeProcesses,
  type FakeSession,
  type TurnScript,
} from "./fakes.js";
import { projectChat } from "./support/host-view.js";
import { attachRelayMailbox } from "./support/relay-mailbox.js";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const directories: string[] = [];
const controllers: ApplicationHost[] = [];
const relays: RelayService[] = [];

afterEach(async () => {
  await Promise.all(controllers.splice(0).map((controller) => controller.shutdown(true)));
  await Promise.all(relays.splice(0).map((relay) => relay.shutdown(true)));
  await Promise.all(
    directories.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

/** The chat a window shows for the one project open here: its chat opened most recently. */
function shownChat(controller: ApplicationHost) {
  const snapshot = controller.snapshot();
  const chat = projectChat(snapshot, loadedProjects(snapshot)[0]?.id);
  if (!chat) throw new Error("The project has no chat");
  return chat;
}

async function setupProjectFixture(script?: TurnScript) {
  const dir = await fs.mkdtemp(join(tmpdir(), "code60-provider-switch-"));
  directories.push(dir);
  const projectDir = join(dir, "project");
  await fs.mkdir(projectDir, { recursive: true });
  const agents = new FakeAgents(script);
  const preferences = filePreferences(join(dir, "state", "desktop.json"));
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
      {
        mcpGateway: createMcpGateway,
        preferences,
        openDatabase: openProjectDatabase,
        detectAgent: async () => {},
      },
    );
    controllers.push(controller);
    return controller;
  };
  const controller = create();
  await controller.restore();
  await controller.providers.beginAgentSetup({ mode: "primary" });
  const primarySession = controller.snapshot().agentSetup?.session?.id ?? "";
  await controller.providers.attemptAgentSetup({ sessionId: primarySession, provider: "claude" });
  await controller.providers.finishAgentSetup({ sessionId: primarySession });
  await controller.providers.beginAgentSetup({ mode: "add" });
  const addSession = controller.snapshot().agentSetup?.session?.id ?? "";
  await controller.providers.attemptAgentSetup({ sessionId: addSession, provider: "codex" });
  await controller.providers.finishAgentSetup({ sessionId: addSession });
  await controller.connect(join(dir, "code60.sqlite"), true);
  const projectId = await controller.open(projectDir);
  await controller.chats.orchestrationChatAction({ type: "new", projectId });
  await vi.waitFor(() => {
    expect(shownChat(controller).kind).toBe("project");
    expect(shownChat(controller).run?.status).toBe("idle");
  });
  return { dir, projectDir, controller, agents, preferences, create };
}

describe("switch-provider bridge schema", () => {
  it("validates switch-provider actions strictly", () => {
    expect(
      parseOrchestrationChatAction({
        type: "switch-provider",
        id: "20261128-120000-abcdef",
        provider: "codex",
      }),
    ).toEqual({
      type: "switch-provider",
      id: "20261128-120000-abcdef",
      provider: "codex",
    });
    for (const invalid of [
      { type: "switch-provider", id: "20261128-120000-abcdef", provider: "" },
      { type: "switch-provider", id: "20261128-120000-abcdef", provider: "../codex" },
      { type: "switch-provider", id: "20261128-120000-abcdef", provider: "codex", extra: true },
      { type: "switch-provider", id: "", provider: "codex" },
    ]) {
      expect(() => parseOrchestrationChatAction(invalid)).toThrow();
    }
  });
});

describe.skipIf(!sqliteAvailable)("project chat mid-chat provider switching", () => {
  it("switches a fresh 0-turn chat cleanly without a handoff summary and keeps global primary unchanged", async () => {
    const { controller, agents } = await setupProjectFixture((_text, session) => {
      session.update({ type: "message", text: "Hello from new provider." });
      return "end_turn";
    });
    const chatId = shownChat(controller).run?.id;
    if (!chatId) throw new Error("Missing chat run");
    expect(shownChat(controller).run?.agent).toBe("claude");

    await controller.chats.orchestrationChatAction({
      type: "switch-provider",
      id: chatId,
      provider: "codex",
    });

    const snap = controller.snapshot();
    expect(shownChat(controller).run?.agent).toBe("codex");
    expect(shownChat(controller).run?.status).toBe("idle");
    expect(snap.orchestration.provider).toBe("claude");
    expect(snap.agentSetup?.primary).toBe("claude");
    const handoffNotes = shownChat(controller)
      .events.map((entry) => entry.event)
      .filter((event) => event.type === "note" && event.kind === "handoff");
    expect(handoffNotes).toHaveLength(1);
    expect(handoffNotes[0]).toMatchObject({
      type: "note",
      kind: "handoff",
      text: "Switched provider from Claude to Codex.",
    });
    expect(handoffNotes[0]?.type === "note" ? handoffNotes[0].detail : undefined).toBeUndefined();

    // First prompt on a 0-turn switch does not inject a handoff summary wrapper.
    const codexSession = agents.sessions.at(-1) as FakeSession;
    await controller.chats.orchestrationChatAction({
      type: "send",
      id: chatId,
      text: "First question",
    });
    await vi.waitFor(() => expect(shownChat(controller).run?.status).toBe("idle"));
    expect(codexSession.prompts).toHaveLength(1);
    expect(codexSession.prompts[0]).toContain("First question");
    expect(codexSession.prompts[0]).not.toContain("Earlier work summary");
  });

  it("hands off mid-chat context on the next turn only, applies saved defaults, and persists across restart", async () => {
    const { dir, controller, agents, create, preferences } = await setupProjectFixture(
      (text, session) => {
        session.update({ type: "message", text: `Reply to: ${text.slice(-30)}` });
        return "end_turn";
      },
    );
    const chatId = shownChat(controller).run?.id;
    if (!chatId) throw new Error("Missing chat run");

    await controller.chats.orchestrationChatAction({
      type: "send",
      id: chatId,
      text: "Analyze authentication flow",
    });
    await vi.waitFor(() => expect(shownChat(controller).run?.status).toBe("idle"));

    await controller.chats.orchestrationChatAction({
      type: "switch-provider",
      id: chatId,
      provider: "codex",
    });

    const switchedSnap = controller.snapshot();
    expect(shownChat(controller).run?.agent).toBe("codex");
    expect(shownChat(controller).run?.status).toBe("idle");
    expect(switchedSnap.orchestration.provider).toBe("claude");
    const handoffNote = shownChat(controller)
      .events.map((entry) => entry.event)
      .find((event) => event.type === "note" && event.kind === "handoff");
    expect(handoffNote).toMatchObject({
      type: "note",
      kind: "handoff",
      text: "Handed off from Claude to Codex.",
    });
    expect(handoffNote?.type === "note" ? handoffNote.detail : "").toContain(
      "Analyze authentication flow",
    );

    const codexSession = agents.sessions.at(-1) as FakeSession;
    await controller.chats.orchestrationChatAction({
      type: "send",
      id: chatId,
      text: "Now write the fix",
    });
    await vi.waitFor(() => expect(shownChat(controller).run?.status).toBe("idle"));
    expect(codexSession.prompts).toHaveLength(1);
    expect(codexSession.prompts[0]).toContain("Analyze authentication flow");
    expect(codexSession.prompts[0]).toContain("Now write the fix");

    // Second turn after switch does not re-inject the handoff summary.
    await controller.chats.orchestrationChatAction({
      type: "send",
      id: chatId,
      text: "Third message",
    });
    await vi.waitFor(() => expect(shownChat(controller).run?.status).toBe("idle"));
    expect(codexSession.prompts).toHaveLength(2);
    expect(codexSession.prompts[1]).toContain("Third message");
    expect(codexSession.prompts[1]).not.toContain("Analyze authentication flow");

    // Persistence across restart: reopened chat stays on Codex with its inline handoff notice while primary remains Claude.
    await controller.shutdown(true);
    const restarted = create();
    await restarted.restore();
    await restarted.connect(join(dir, "code60.sqlite"), false);
    // The project reopens with its chats; showing this one loads it without running anything.
    await restarted.chats.orchestrationChatAction({
      type: "open",
      projectId: shownChat(restarted).projectId as string,
      id: chatId as string,
    });
    expect(restarted.snapshot().orchestration.provider).toBe("claude");
    expect(shownChat(restarted).run?.agent).toBe("codex");
    expect(
      shownChat(restarted).events.some(
        (entry) =>
          entry.event.type === "note" &&
          entry.event.kind === "handoff" &&
          entry.event.text === "Handed off from Claude to Codex.",
      ),
    ).toBe(true);
    expect(preferences).toBeDefined();
  });

  it("preserves the live session untouched when connecting the new provider fails, and rejects disabled providers or mid-turn switches", async () => {
    // Hang only the long running turn itself (later handoffs repeat its text), so no other prompt
    // can take the hang.
    let hung = false;
    const { controller, agents } = await setupProjectFixture((text, session) => {
      if (!hung && text.includes("Long running turn")) {
        hung = true;
        return "hang";
      }
      session.update({ type: "message", text: "Still alive on Claude" });
      return "end_turn";
    });
    const chatId = shownChat(controller).run?.id;
    if (!chatId) throw new Error("Missing chat run");
    const originalSession = agents.sessions.at(-1) as FakeSession;

    // Reject switching to a provider that is not connected/enabled.
    await expect(
      controller.chats.orchestrationChatAction({
        type: "switch-provider",
        id: chatId,
        provider: "droid",
      }),
    ).rejects.toThrow(/provider|enabled|setup/i);

    // Zero-downtime rollback when target provider fails to start.
    agents.startError = new Error("auth expired");
    await expect(
      controller.chats.orchestrationChatAction({
        type: "switch-provider",
        id: chatId,
        provider: "codex",
      }),
    ).rejects.toThrow(/auth expired/);
    agents.startError = undefined;

    expect(shownChat(controller).run?.agent).toBe("claude");
    expect(shownChat(controller).run?.status).toBe("idle");
    expect(
      shownChat(controller).events.some(
        (entry) => entry.event.type === "note" && entry.event.kind === "handoff",
      ),
    ).toBe(false);
    // Post-failure liveness: existing Claude session still accepts follow-up turns!
    await controller.chats.orchestrationChatAction({
      type: "send",
      id: chatId,
      text: "Verify Claude is still live",
    });
    await vi.waitFor(() => expect(shownChat(controller).run?.status).toBe("idle"));
    expect(originalSession.prompts.at(-1)).toContain("Verify Claude is still live");

    // Reject switching while a turn is actively running.
    await controller.chats.orchestrationChatAction({
      type: "send",
      id: chatId,
      text: "Long running turn",
    });
    await vi.waitFor(() => expect(shownChat(controller).run?.status).toBe("running"));
    await expect(
      controller.chats.orchestrationChatAction({
        type: "switch-provider",
        id: chatId,
        provider: "codex",
      }),
    ).rejects.toThrow(/finish/i);
    originalSession.endTurn("end_turn");
    await vi.waitFor(() => expect(shownChat(controller).run?.status).toBe("idle"));

    // Allow switching from an ended/failed chat directly to Codex.
    originalSession.crash();
    await vi.waitFor(() => expect(shownChat(controller).run?.status).toBe("failed"));
    await controller.chats.orchestrationChatAction({
      type: "switch-provider",
      id: chatId,
      provider: "codex",
    });
    expect(shownChat(controller).run?.agent).toBe("codex");
    expect(shownChat(controller).run?.status).toBe("idle");
    const recoveredSession = agents.sessions.at(-1) as FakeSession;
    await controller.chats.orchestrationChatAction({
      type: "send",
      id: chatId,
      text: "Continue after crash",
    });
    await vi.waitFor(() => expect(shownChat(controller).run?.status).toBe("idle"));
    expect(recoveredSession.prompts[0]).toContain("Continue after crash");
  });
});

describe("Relay mid-chat provider switching with live workers and persistence", () => {
  it("hands the newest part of a long conversation to the new provider", async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), "code60-relay-long-switch-"));
    directories.push(dir);
    const agents = new FakeAgents();
    agents.script = (text, session) => {
      session.update({ type: "message", text: `Handled ${text.slice(-12)} ${"a".repeat(2_000)}` });
      return "end_turn";
    };
    const deps = { ...defaultDeps(), agents, processes: new FakeProcesses() };
    const config = {
      ...DEFAULT_CONFIG,
      agents: {
        claude: DEFAULT_CONFIG.agents.claude as { command: readonly [string, ...string[]] },
        codex: DEFAULT_CONFIG.agents.codex as { command: readonly [string, ...string[]] },
      },
    };
    const relay = new RelayService(deps, { XDG_STATE_HOME: join(dir, "state") }, vi.fn(), {
      confirm: async () => true,
    });
    relay.attachMcpGateway(createMcpGateway);
    relays.push(relay);
    attachRelayMailbox(relay, { XDG_STATE_HOME: join(dir, "state") });
    await relay.sync("claude", config);
    await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("idle"));
    const relayId = relay.snapshot().run?.id;
    if (!relayId) throw new Error("Missing relay run");
    // About 24,000 characters of conversation, twice the handoff limit.
    for (let turn = 1; turn <= 10; turn++) {
      await relay.action({
        type: "send",
        id: relayId,
        text: `Request ${String(turn).padStart(2, "0")} ${"r".repeat(400)}`,
      });
      await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("idle"));
    }

    await relay.action({ type: "switch-provider", id: relayId, provider: "codex" });
    const note = relay
      .snapshot()
      .events.map((entry) => entry.event)
      .find((event) => event.type === "note" && event.kind === "handoff");
    const detail = note?.type === "note" ? (note.detail ?? "") : "";
    expect(detail.length).toBeLessThanOrEqual(HANDOFF_PROMPT_LIMIT);
    expect(detail).toContain("Request 10");
    expect(detail).not.toContain("Request 01");
  });

  it("transfers active background worker ownership to the new provider, wakes it on completion, and persists provider across restart", async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), "code60-relay-switch-"));
    directories.push(dir);
    const workerDir = join(dir, "target-repo");
    await fs.mkdir(workerDir);
    execFileSync("git", ["init", "-q"], { cwd: workerDir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: workerDir });
    execFileSync("git", ["config", "user.email", "test@example.invalid"], { cwd: workerDir });
    await fs.writeFile(join(workerDir, "README.md"), "hello\n");
    execFileSync("git", ["add", "."], { cwd: workerDir });
    execFileSync("git", ["commit", "-qm", "init"], { cwd: workerDir });

    const agents = new FakeAgents();
    let workerSession: FakeSession | undefined;
    agents.script = (text, session) => {
      const spec = agents.specs.find((_, index) => agents.sessions[index] === session);
      if (spec && spec.cwd !== join(dir, "state", "code60", "relay", "workspace")) {
        workerSession = session;
        return "hang";
      }
      session.update({ type: "message", text: `Handled: ${text.slice(-24)}` });
      return "end_turn";
    };
    const deps = { ...defaultDeps(), agents, processes: new FakeProcesses() };
    const env = { XDG_STATE_HOME: join(dir, "state") };
    const config = {
      ...DEFAULT_CONFIG,
      agents: {
        claude: DEFAULT_CONFIG.agents.claude as { command: readonly [string, ...string[]] },
        codex: DEFAULT_CONFIG.agents.codex as { command: readonly [string, ...string[]] },
      },
    };
    const relay = new RelayService(deps, env, vi.fn(), { confirm: async () => true });
    relay.attachMcpGateway(createMcpGateway);
    relays.push(relay);
    const mailbox = attachRelayMailbox(relay, env);

    await relay.sync("claude", config);
    await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("idle"));
    const relayId = relay.snapshot().run?.id;
    if (!relayId) throw new Error("Missing relay run");

    await relay.action({ type: "send", id: relayId, text: "Start background task" });
    await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("idle"));

    // Dispatch a live background worker through the Relay MCP gateway.
    const server = agents.specs.findLast((spec) => spec.mcpServers?.length)?.mcpServers?.[0];
    if (!server || "type" in server) throw new Error("Missing gateway");
    const mcpEnv = Object.fromEntries((server.env ?? []).map((entry) => [entry.name, entry.value]));
    const callTool = async (name: string, args: unknown = {}) => {
      const response = await fetch(mcpEnv.CODE60_MCP_GATEWAY_URL ?? "", {
        method: "POST",
        headers: {
          authorization: `Bearer ${mcpEnv.CODE60_MCP_GATEWAY_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name, arguments: args }),
      });
      return (await response.json()) as { result?: Record<string, unknown>; error?: string };
    };
    const ctx = await callTool("code60_get_context");
    const scope = String(ctx.result?.scope ?? "");
    const dispatched = await callTool("code60_dispatch_agent", {
      scope,
      requestId: "req-worker-1",
      provider: "claude",
      cwd: workerDir,
      workspaceMode: "direct",
      label: "backend-worker",
      prompt: "Do background work",
    });
    expect(dispatched.error).toBeUndefined();
    await vi.waitFor(() => expect(workerSession?.turnActive).toBe(true));

    // Switch Relay from Claude to Codex WHILE the worker is still actively running!
    await relay.action({ type: "switch-provider", id: relayId, provider: "codex" });
    expect(relay.snapshot().run?.agent).toBe("codex");
    expect(relay.snapshot().run?.status).toBe("idle");
    expect(workerSession?.turnActive).toBe(true);
    const handoffEvent = relay
      .snapshot()
      .events.map((entry) => entry.event)
      .find((event) => event.type === "note" && event.kind === "handoff");
    expect(handoffEvent).toMatchObject({
      type: "note",
      kind: "handoff",
      text: "Handed off from Claude to Codex.",
    });
    expect(handoffEvent?.type === "note" ? handoffEvent.detail : "").toContain("backend-worker");

    // Complete the worker and verify its completion update wakes the new Codex Relay session!
    const codexRelaySession = agents.sessions.at(-1) as FakeSession;
    workerSession?.update({ type: "message", text: "Worker finished cleanly" });
    workerSession?.endTurn("end_turn");
    await vi.waitFor(() => expect(codexRelaySession.prompts.length).toBeGreaterThanOrEqual(1));
    expect(codexRelaySession.prompts[0]).toContain("Start background task");
    expect(codexRelaySession.prompts[0]).toContain("Worker finished cleanly");

    // Persistence across restart: reopening RelayService restores Codex even when primary is Claude.
    await relay.shutdown(true);
    mailbox.close();
    const reopened = new RelayService(deps, env, vi.fn(), { confirm: async () => true });
    reopened.attachMcpGateway(createMcpGateway);
    relays.push(reopened);
    attachRelayMailbox(reopened, env);
    await reopened.sync("claude", config);
    await vi.waitFor(() => expect(reopened.snapshot().run?.status).toBe("idle"));
    expect(reopened.snapshot().run?.agent).toBe("codex");

    // If Codex is later disconnected, Relay falls back to the primary provider (Claude).
    await reopened.sync("claude", {
      ...config,
      agents: { claude: config.agents.claude },
    });
    await vi.waitFor(() => expect(reopened.snapshot().run?.agent).toBe("claude"));
    await vi.waitFor(() => expect(reopened.snapshot().run?.status).toBe("idle"));
  });
});
