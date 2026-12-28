import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApplicationHost } from "../src/application/controller.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase, sqliteAvailable } from "../src/application/projects.js";
import { RelayService } from "../src/application/relay-service.js";
import { loadedProjects } from "../src/bridge/index.js";
import { type CoreDeps, DEFAULT_CONFIG, defaultDeps } from "../src/core/index.js";
import { createMcpGateway } from "../src/gateway/mcp-gateway.js";
import { FakeClock, FakeGit, FakeProcesses } from "./fakes.js";
import { projectChat } from "./support/host-view.js";
import { ProviderAgents, signInError } from "./support/provider-agents.js";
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

function shownChat(controller: ApplicationHost) {
  const snapshot = controller.snapshot();
  const chat = projectChat(snapshot, loadedProjects(snapshot)[0]?.id);
  if (!chat) throw new Error("The project has no chat");
  return chat;
}

/** A host with Claude (the primary) and Codex connected; every config and state path is private. */
async function fixture(agents: ProviderAgents) {
  const dir = await fs.mkdtemp(join(tmpdir(), "code60-provider-fallback-"));
  directories.push(dir);
  const projectDir = join(dir, "project");
  await fs.mkdir(projectDir, { recursive: true });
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
  for (const [mode, provider] of [
    ["primary", "claude"],
    ["add", "codex"],
  ] as const) {
    await controller.providers.beginAgentSetup({ mode });
    const sessionId = controller.snapshot().agentSetup?.session?.id ?? "";
    await controller.providers.attemptAgentSetup({ sessionId, provider });
    await controller.providers.finishAgentSetup({ sessionId });
  }
  await controller.connect(join(dir, "code60.sqlite"), true);
  const projectId = await controller.open(projectDir);
  return { dir, controller, create, projectId };
}

describe.skipIf(!sqliteAvailable)("a project chat whose provider cannot connect", () => {
  it("starts on the next provider, says why in a notice, and stays there after a restart", async () => {
    const agents = new ProviderAgents((_text, session) => {
      session.update({ type: "message", text: "Hello." });
      return "end_turn";
    });
    const { dir, controller, create, projectId } = await fixture(agents);
    // Planned after setup, whose own checks start each provider once.
    agents.plan("claude", signInError());
    agents.attempts.length = 0;
    expect(controller.defaultProvider()).toBe("claude");
    expect(controller.providerOrder()).toEqual(["claude", "codex"]);
    await controller.chats.orchestrationChatAction({ type: "new", projectId });
    await vi.waitFor(() => expect(shownChat(controller).run?.status).toBe("idle"));
    expect(agents.attempts).toEqual(["claude", "codex"]);
    expect(shownChat(controller).run?.agent).toBe("codex");
    const chatId = shownChat(controller).run?.id as string;
    const notice = shownChat(controller)
      .events.map((entry) => entry.event)
      .find((event) => event.type === "note" && event.text.includes("could not connect"));
    expect(notice).toMatchObject({
      text: "Switched provider from Claude to Codex because Claude could not connect: Authentication required.",
      tone: "warning",
    });
    // The primary is unchanged; only this chat moved.
    expect(controller.snapshot().agentSetup?.primary).toBe("claude");

    await controller.shutdown(true);
    const restarted = create();
    await restarted.restore();
    await restarted.connect(join(dir, "code60.sqlite"), false);
    await restarted.chats.orchestrationChatAction({
      type: "open",
      projectId: shownChat(restarted).projectId as string,
      id: chatId,
    });
    expect(shownChat(restarted).run?.agent).toBe("codex");
    // Claude works again, but the chat stays on Codex until the person switches it back.
    await restarted.chats.orchestrationChatAction({ type: "send", id: chatId, text: "Next" });
    await vi.waitFor(() => expect(shownChat(restarted).run?.status).toBe("idle"));
    const answered = agents.sessions.filter(
      (session) =>
        session.spec?.usage?.surface === "project-chat" &&
        session.prompts.some((prompt) => prompt.includes("Next")),
    );
    expect(answered.map((session) => session.spec?.name)).toEqual(["codex"]);
    // The notice is for the person: no agent, the title helper included, reads it.
    for (const session of agents.sessions)
      expect(session.prompts.join("\n")).not.toContain("could not connect");
    expect(shownChat(restarted).run?.agent).toBe("codex");
  });
});

describe("Relay whose provider cannot connect", () => {
  it("starts on the next provider in the saved order and keeps it across a restart", async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), "code60-relay-fallback-"));
    directories.push(dir);
    const agents = new ProviderAgents().plan("claude", signInError());
    const deps = { ...defaultDeps(), agents, processes: new FakeProcesses() };
    // A copy: the shared default config is never changed.
    const config = {
      ...DEFAULT_CONFIG,
      agents: {
        claude: DEFAULT_CONFIG.agents.claude as { command: readonly [string, ...string[]] },
        codex: DEFAULT_CONFIG.agents.codex as { command: readonly [string, ...string[]] },
      },
    };
    const env = { XDG_STATE_HOME: join(dir, "state") };
    const order = {
      enabled: () => ["claude", "codex"],
      config: () => config,
      selections: () => [],
    };
    const open = () => {
      const relay = new RelayService(deps, env, vi.fn(), { confirm: async () => true });
      relay.attachMcpGateway(createMcpGateway);
      relays.push(relay);
      attachRelayMailbox(relay, env);
      relay.attachProviderOrder(order);
      return relay;
    };
    const relay = open();
    await relay.sync("claude", config);
    await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("idle"));
    expect(agents.attempts).toEqual(["claude", "codex"]);
    expect(relay.snapshot().run?.agent).toBe("codex");
    expect(
      relay
        .snapshot()
        .events.some(
          (entry) =>
            entry.event.type === "note" &&
            entry.event.text ===
              "Switched provider from Claude to Codex because Claude could not connect: Authentication required.",
        ),
    ).toBe(true);
    // The next sync with the primary does not reconnect: Relay stays on Codex.
    await relay.sync("claude", config);
    expect(agents.attempts).toEqual(["claude", "codex"]);

    await relay.shutdown(true);
    const restarted = open();
    await restarted.sync("claude", config);
    await vi.waitFor(() => expect(restarted.snapshot().run?.status).toBe("idle"));
    expect(restarted.snapshot().run?.agent).toBe("codex");
    expect(agents.attempts).toEqual(["claude", "codex", "codex"]);
  });
});
