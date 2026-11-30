import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ApplicationHost } from "../src/application/controller.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase } from "../src/application/projects.js";
import type { CoreDeps } from "../src/core/index.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses } from "./fakes.js";
import { fakeGithub, fakeKeychain, json } from "./support/fake-github.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

const TOKEN = syntheticSecret("github", "pat", "controller", "fixture");
const directories: string[] = [];
const controllers: ApplicationHost[] = [];
afterEach(async () => {
  await Promise.all(controllers.splice(0).map((controller) => controller.shutdown(true)));
  await Promise.all(
    directories.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function fixture(keychain = fakeKeychain(), environmentToken: string | null = null) {
  const dir = await fs.mkdtemp(join(tmpdir(), "code60-github-controller-"));
  directories.push(dir);
  const github = fakeGithub(TOKEN, { "/user": () => json({ login: "octo", name: "Octo" }) });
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
      preferences: filePreferences(join(dir, "state", "desktop.json")),
      openDatabase: vi.fn(openProjectDatabase),
      detectAgent: vi.fn(async () => {}),
      providerCredentials: keychain.port,
      githubFetch: github.network,
      ...(environmentToken ? { githubEnvironmentToken: { token: environmentToken } } : {}),
    },
  );
  controllers.push(controller);
  await controller.restore();
  return { controller, agents, github, keychain };
}

it("connects GitHub write-only and keeps the token out of snapshots and agent processes", async () => {
  const { controller, agents, github, keychain } = await fixture();
  expect(await controller.github({ action: "status" })).toEqual({
    status: "missing",
    account: null,
    problem: null,
  });
  expect((await controller.githubOverview()).state).toBe("not-connected");
  const connected = await controller.github({ action: "connect", token: TOKEN });
  expect(connected).toEqual({
    status: "connected",
    account: { login: "octo", name: "Octo" },
    problem: null,
  });
  expect(keychain.secret()).toBe(TOKEN);
  expect(JSON.stringify(connected)).not.toContain(TOKEN);
  expect(JSON.stringify(controller.snapshot())).not.toContain(TOKEN);
  // Without an open project there is no repository, and nothing more is requested.
  const before = github.requests.length;
  expect((await controller.githubOverview()).state).toBe("no-project");
  expect(github.requests).toHaveLength(before);

  // SEC-4.5.3: no agent process receives the token in its environment or arguments.
  await controller.beginAgentSetup({ mode: "primary" });
  const sessionId = controller.snapshot().agentSetup?.session?.id ?? "";
  await controller.attemptAgentSetup({ sessionId, provider: "code60" }).catch(() => {});
  await controller.attemptAgentSetup({ sessionId, provider: "claude" }).catch(() => {});
  expect(agents.specs.length).toBeGreaterThan(0);
  expect(JSON.stringify(agents.specs)).not.toContain(TOKEN);

  // The OpenRouter key and the GitHub token share one keychain port but not one address.
  expect(await controller.openRouterKey({ action: "status" })).toEqual({ status: "missing" });
  expect([...keychain.secrets.keys()]).toHaveLength(1);
  expect((await controller.github({ action: "disconnect" })).status).toBe("missing");
  expect(keychain.secret()).toBeNull();
});

it("uses a token from the backend environment read-only and keeps it from snapshots, agents and the keychain", async () => {
  const { controller, agents, github, keychain } = await fixture(fakeKeychain(), TOKEN);
  const state = await controller.github({ action: "status" });
  expect(state).toEqual({
    status: "environment",
    account: { login: "octo", name: "Octo" },
    problem: null,
  });
  expect(github.requests.map((request) => request.authorization)).toEqual([`Bearer ${TOKEN}`]);
  await expect(controller.github({ action: "connect", token: "replacement" })).rejects.toThrow(
    "CODE60_GITHUB_TOKEN",
  );
  await expect(controller.github({ action: "disconnect" })).rejects.toThrow("CODE60_GITHUB_TOKEN");
  expect((await controller.github({ action: "status" })).status).toBe("environment");
  expect((await controller.githubOverview()).state).toBe("no-project");

  // SEC-4.5.1: held in backend memory only. SEC-4.5.2: no snapshot carries it.
  expect([...keychain.secrets.keys()]).toHaveLength(0);
  expect(JSON.stringify(state)).not.toContain(TOKEN);
  expect(JSON.stringify(controller.snapshot())).not.toContain(TOKEN);

  // SEC-4.5.3: no agent process receives it in its environment or arguments.
  await controller.beginAgentSetup({ mode: "primary" });
  const sessionId = controller.snapshot().agentSetup?.session?.id ?? "";
  await controller.attemptAgentSetup({ sessionId, provider: "code60" }).catch(() => {});
  await controller.attemptAgentSetup({ sessionId, provider: "claude" }).catch(() => {});
  expect(agents.specs.length).toBeGreaterThan(0);
  expect(JSON.stringify(agents.specs)).not.toContain(TOKEN);
});
