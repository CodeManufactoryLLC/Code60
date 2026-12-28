import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ApplicationHost } from "../src/application/controller.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase } from "../src/application/projects.js";
import type { CoreDeps } from "../src/core/index.js";
import { createMcpGateway } from "../src/gateway/mcp-gateway.js";
import type { CredentialStorePort } from "../src/platform/index.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses } from "./fakes.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

// Assembled at runtime so repository secret scanning does not flag the fixture.
const KEY = syntheticSecret("sk", "or", "v1", "controller", "fixture");
const directories: string[] = [];
const controllers: ApplicationHost[] = [];
afterEach(async () => {
  await Promise.all(controllers.splice(0).map((controller) => controller.shutdown(true)));
  await Promise.all(
    directories.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

/** In-memory keychain; `status` other than "available" simulates a missing or locked keychain. */
function keychain(status: "available" | "unavailable" = "available") {
  let secret: string | null = null;
  const port: CredentialStorePort = async (request) => {
    if (status !== "available") return { status };
    if (request.action === "set") secret = request.secret;
    if (request.action === "delete") secret = null;
    return request.action === "get" ? { status, secret } : { status };
  };
  return { port, secret: () => secret };
}

async function fixture(credentials?: CredentialStorePort, environmentKey?: string) {
  const dir = await fs.mkdtemp(join(tmpdir(), "code60-openrouter-controller-"));
  directories.push(dir);
  const agents = new FakeAgents();
  const controller = new ApplicationHost(
    {
      agents,
      fs: fs as unknown as CoreDeps["fs"],
      git: new FakeGit(),
      clock: new FakeClock(),
      processes: new FakeProcesses(),
      ownerPid: process.pid,
    },
    { XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "state") },
    { confirm: async () => true },
    {
      mcpGateway: createMcpGateway,
      preferences: filePreferences(join(dir, "state", "desktop.json")),
      openDatabase: vi.fn(openProjectDatabase),
      detectAgent: vi.fn(async () => {}),
      ...(credentials ? { providerCredentials: credentials } : {}),
      ...(environmentKey ? { openRouterEnvironmentKey: environmentKey } : {}),
    },
  );
  controllers.push(controller);
  await controller.restore();
  return { controller, agents };
}

it("manages the OpenRouter key write-only and injects it only into the Code60 Agent", async () => {
  const store = keychain();
  const { controller, agents } = await fixture(store.port);
  expect(await controller.openRouterKey({ action: "status" })).toEqual({ status: "missing" });
  const saved = await controller.openRouterKey({ action: "set", key: KEY });
  expect(saved).toEqual({ status: "configured" });
  expect(JSON.stringify(saved)).not.toContain(KEY);
  expect(store.secret()).toBe(KEY);
  expect(JSON.stringify(controller.snapshot())).not.toContain(KEY);

  // Setup offers key entry for Code60 Agent, and its connection probe receives the key.
  await controller.providers.beginAgentSetup({ mode: "primary" });
  const providers = controller.snapshot().agentSetup?.providers ?? [];
  expect(providers.find((provider) => provider.id === "code60")?.loginMethods).toEqual(["api-key"]);
  const sessionId = controller.snapshot().agentSetup?.session?.id ?? "";
  await controller.providers.attemptAgentSetup({ sessionId, provider: "code60" });
  await controller.providers.attemptAgentSetup({ sessionId, provider: "claude" }).catch(() => {});
  const code60 = agents.specs.find((spec) => spec.name === "code60");
  expect(code60?.env?.OPENROUTER_API_KEY).toBe(KEY);
  expect(
    agents.specs
      .filter((spec) => spec.name !== "code60")
      .every((spec) => spec.env?.OPENROUTER_API_KEY === undefined),
  ).toBe(true);

  expect(await controller.openRouterKey({ action: "clear" })).toEqual({ status: "missing" });
  expect(store.secret()).toBeNull();
});

it("needs explicit consent to keep the key in memory when no keychain is usable", async () => {
  const { controller } = await fixture(keychain("unavailable").port);
  expect(await controller.openRouterKey({ action: "status" })).toEqual({
    status: "unavailable",
  });
  await expect(controller.openRouterKey({ action: "set", key: KEY })).rejects.toThrow(
    "system keychain is unavailable",
  );
  expect(await controller.openRouterKey({ action: "set", key: KEY, temporary: true })).toEqual({
    status: "temporary",
  });
  expect(await controller.openRouterKey({ action: "clear" })).toEqual({ status: "unavailable" });
});

it("reports key management as unavailable when the host provides no credential store", async () => {
  const { controller } = await fixture();
  expect(await controller.openRouterKey({ action: "set", key: KEY })).toEqual({
    status: "unavailable",
  });
  expect(
    controller.snapshot().agentSetup?.providers.find((provider) => provider.id === "code60")
      ?.loginMethods,
  ).toBeUndefined();
});

it("treats a key from the backend environment as read-only and gives it only to the Code60 Agent", async () => {
  const store = keychain("unavailable");
  const { controller, agents } = await fixture(store.port, KEY);
  expect(await controller.openRouterKey({ action: "status" })).toEqual({ status: "environment" });
  // The browser can neither replace nor remove the operator's key, with or without RAM consent.
  await expect(controller.openRouterKey({ action: "set", key: "replacement" })).rejects.toThrow(
    "backend environment",
  );
  await expect(
    controller.openRouterKey({ action: "set", key: "replacement", temporary: true }),
  ).rejects.toThrow("backend environment");
  await expect(controller.openRouterKey({ action: "clear" })).rejects.toThrow(
    "backend environment",
  );
  expect(await controller.openRouterKey({ action: "status" })).toEqual({ status: "environment" });
  expect(JSON.stringify(controller.snapshot())).not.toContain(KEY);

  // The setup probe of Code60 Agent receives the operator's key; no other provider does.
  await controller.providers.beginAgentSetup({ mode: "primary" });
  const sessionId = controller.snapshot().agentSetup?.session?.id ?? "";
  await controller.providers.attemptAgentSetup({ sessionId, provider: "code60" });
  await controller.providers.attemptAgentSetup({ sessionId, provider: "claude" }).catch(() => {});
  expect(agents.specs.find((spec) => spec.name === "code60")?.env?.OPENROUTER_API_KEY).toBe(KEY);
  expect(
    agents.specs
      .filter((spec) => spec.name !== "code60")
      .every((spec) => spec.env?.OPENROUTER_API_KEY === undefined),
  ).toBe(true);
  expect(JSON.stringify(controller.snapshot())).not.toContain(KEY);
});
