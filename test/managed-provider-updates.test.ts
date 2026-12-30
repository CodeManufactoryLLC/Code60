import * as fs from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { createCodexProvider, managedCodexDirectory } from "../src/application/codex-provider.js";
import { ApplicationHost } from "../src/application/controller.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase } from "../src/application/projects.js";
import { PROVIDER_RELEASES } from "../src/application/provider-artifacts.js";
import { commandIdentity } from "../src/application/provider-catalog.js";
import {
  createProviderRuntime,
  ManagedProviderUpdates,
  managedProviderDirectory,
  managedProviderIdentity,
  providerAgents,
} from "../src/application/provider-runtime.js";
import { STANDARD_AGENT_COMMANDS } from "../src/bridge/index.js";
import type { CoreDeps } from "../src/core/index.js";
import { createMcpGateway } from "../src/gateway/mcp-gateway.js";
import { hostPlatform, PRIVATE_EXECUTABLE_MODE } from "../src/platform/index.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses } from "./fakes.js";
import { syntheticProviderDownload } from "./fixtures/provider-artifacts.js";
import { UNIT_CONDITION_WAIT_MS } from "./support/budgets.js";
import { createHermeticEnvironment } from "./support/hermetic-env.js";

// The npm and executable fixtures use POSIX links. Managed installation refuses elevated users.
const installTest = it.runIf(hostPlatform().os !== "win32" && !hostPlatform().isSuperuser());

async function fixture(codex = false) {
  const { home, env, cleanup } = await createHermeticEnvironment();
  onTestFinished(cleanup);
  const tools = join(home, ".tool-bin");
  env.CODE60_QA_PROCESS_LOG = join(home, "processes");
  env.CODE60_QA_REPO = resolve(".");
  await fs.mkdir(env.CODE60_QA_PROCESS_LOG);
  await fs.symlink(
    resolve(`test/fixtures/fake-${codex ? "codex" : "provider"}-tools.mjs`),
    join(tools, "npm"),
  );
  const runtime = createProviderRuntime(env, { download: syntheticProviderDownload });
  const download = vi.fn(syntheticProviderDownload);
  const updates = new ManagedProviderUpdates(env, { download });
  onTestFinished(() => updates.shutdown());
  const base = new FakeAgents();
  const agents = providerAgents(base, env, undefined, updates);
  const spec = { name: "copilot", command: STANDARD_AGENT_COMMANDS.copilot, cwd: home };
  const external = join(tools, "copilot");
  await fs.writeFile(external, "external", { mode: PRIVATE_EXECUTABLE_MODE });
  const current = managedProviderDirectory(env, "copilot");
  const previous = join(dirname(current), "0.0.1");
  async function previousInstall() {
    await runtime.policies.copilot?.install(new AbortController().signal);
    await fs.rename(current, previous);
    const release = PROVIDER_RELEASES.copilot;
    if (!release) throw new Error("Missing Copilot release");
    const identity = managedProviderIdentity(
      { ...release, version: "0.0.1" },
      hostPlatform().target,
    );
    await fs.writeFile(join(previous, "release.json"), JSON.stringify({ identity }));
  }
  return {
    env,
    home,
    tools,
    runtime,
    download,
    updates,
    base,
    agents,
    spec,
    external,
    current,
    previous,
    previousInstall,
  };
}

async function connectedHost(f: Awaited<ReturnType<typeof fixture>>) {
  const preferences = filePreferences(join(f.home, "desktop.json"));
  const record = {
    version: 1 as const,
    primary: "droid",
    enabled: ["droid", "copilot"],
    commands: {
      droid: commandIdentity(STANDARD_AGENT_COMMANDS.droid),
      copilot: commandIdentity(f.spec.command),
    },
  };
  await preferences.setAgentSetup?.(record);
  const host = new ApplicationHost(
    {
      agents: f.base,
      fs: fs as unknown as CoreDeps["fs"],
      git: new FakeGit(),
      clock: new FakeClock(),
      processes: new FakeProcesses(),
      ownerPid: process.pid,
    },
    f.env,
    { confirm: async () => false },
    {
      preferences,
      openDatabase: openProjectDatabase,
      mcpGateway: createMcpGateway,
      providerDownload: f.download,
    },
  );
  onTestFinished(() => host.shutdown(true));
  return { host, preferences, record };
}

installTest(
  "updates a connected secondary provider during startup without changing saved connections",
  async () => {
    const f = await fixture();
    await f.previousInstall();
    const { host, preferences, record } = await connectedHost(f);
    await host.restore();
    await expect
      .poll(() => f.runtime.valid("copilot"), { timeout: UNIT_CONDITION_WAIT_MS })
      .toBe(true);
    expect(await preferences.agentSetup?.()).toEqual(record);
    expect(f.download).toHaveBeenCalledOnce();
    expect(await fs.readFile(f.external, "utf8")).toBe("external");
    expect(await fs.readdir(join(f.home, "processes"))).toEqual([]);
  },
);

installTest(
  "reports a failed background upgrade without exposing download details and retries",
  async () => {
    const f = await fixture();
    await f.previousInstall();
    f.download.mockRejectedValueOnce(new Error("private network details"));
    const { host } = await connectedHost(f);
    await host.restore();
    await expect
      .poll(() => host.snapshot().warnings, { timeout: UNIT_CONDITION_WAIT_MS })
      .toContainEqual(expect.stringMatching(/Could not update the managed .*Copilot installation/));
    expect(host.snapshot().warnings.join(" ")).not.toContain("private network details");
    await host.providerUpdates.ensure(f.spec);
    expect(await f.runtime.valid("copilot")).toBe(true);
    expect(f.download).toHaveBeenCalledTimes(2);
  },
);

installTest(
  "shares one install across start and restore, isolates cancellation and reuses it on later starts",
  async () => {
    const f = await fixture();
    await f.previousInstall();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.download.mockImplementationOnce(async (...args) => {
      await gate;
      await syntheticProviderDownload(...args);
    });
    const start = f.agents.start(f.spec);
    await vi.waitFor(() => expect(f.download).toHaveBeenCalledOnce(), {
      timeout: UNIT_CONDITION_WAIT_MS,
    });
    const restore = f.agents.restore?.(f.spec, "saved");
    const detection = f.updates
      .waitForPending(f.spec, new AbortController().signal)
      .then(() => f.runtime.valid("copilot"));
    const abort = new AbortController();
    const cancelled = f.agents.start(f.spec, abort.signal);
    abort.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    expect(f.base.specs).toEqual([]);
    release();
    await Promise.all([start, restore]);
    expect(await detection).toBe(true);
    await f.agents.start(f.spec);
    expect(f.download).toHaveBeenCalledOnce();
    const binary = join(f.current, "bin", "copilot");
    expect(f.base.specs.map(({ command }) => command[0])).toEqual([binary, binary]);
    expect(f.base.restores.map(({ spec }) => spec.command[0])).toEqual([binary]);
    expect(await fs.readFile(f.external, "utf8")).toBe("external");
    expect(await fs.readdir(dirname(f.current))).toEqual(expect.arrayContaining(["0.0.1"]));
  },
);

installTest(
  "preserves the previous release after failure, never falls through to PATH and retries on use",
  async () => {
    const f = await fixture();
    await f.previousInstall();
    f.download.mockRejectedValueOnce(new Error("network unavailable"));
    await expect(f.agents.start(f.spec)).rejects.toMatchObject({ reason: "install" });
    expect(f.base.specs).toEqual([]);
    expect(await fs.readdir(dirname(f.current))).toEqual(["0.0.1"]);
    const session = await f.agents.start(f.spec);
    expect(await session.prompt("test")).toBe("end_turn");
    expect(f.base.specs[0]?.command[0]).toBe(join(f.current, "bin", "copilot"));
    expect(f.download).toHaveBeenCalledTimes(2);
  },
);

installTest(
  "does not adopt a PATH executable, custom command, host override or unrelated directory",
  async () => {
    const f = await fixture();
    await f.agents.start(f.spec);
    await expect(fs.stat(dirname(f.current))).rejects.toMatchObject({ code: "ENOENT" });
    await f.previousInstall();
    const custom = { ...f.spec, command: [f.external] as const };
    const override = { ...f.spec, env: { COPILOT_GH_HOST: "example.invalid" } };
    await f.agents.start(custom);
    await f.agents.start(override);
    await fs.rename(f.previous, join(dirname(f.current), "99.0.0"));
    await fs.symlink("99.0.0", f.previous);
    await fs.mkdir(join(dirname(f.current), "0.0.2"));
    await f.agents.start(f.spec);
    expect(f.base.specs).toEqual([f.spec, custom, override, f.spec]);
    expect(f.download).not.toHaveBeenCalled();
    expect(await fs.readFile(f.external, "utf8")).toBe("external");
  },
);

installTest(
  "does not accept a malformed receipt or an executable redirected to the system",
  async () => {
    const f = await fixture();
    await f.previousInstall();
    const receipt = join(f.previous, "release.json");
    const contents = await fs.readFile(receipt);
    await fs.writeFile(receipt, "{}");
    await f.updates.ensure(f.spec);
    await fs.writeFile(receipt, contents);
    const binary = join(f.previous, "bin", "copilot");
    await fs.unlink(binary);
    await fs.symlink(f.external, binary);
    await f.updates.ensure(f.spec);
    expect(f.download).not.toHaveBeenCalled();
    expect(await fs.readFile(f.external, "utf8")).toBe("external");
  },
);

installTest("shutdown interrupts staging without publishing a partial provider", async () => {
  const f = await fixture();
  await f.previousInstall();
  f.download.mockImplementationOnce(
    (_artifact, _path, signal) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
  );
  const interrupted = expect(f.updates.ensure(f.spec)).rejects.toMatchObject({ reason: "install" });
  await vi.waitFor(() => expect(f.download).toHaveBeenCalledOnce(), {
    timeout: UNIT_CONDITION_WAIT_MS,
  });
  await f.updates.shutdown();
  await interrupted;
  expect(await fs.readdir(dirname(f.current))).toEqual(["0.0.1"]);
});

installTest("upgrades only a matching private Codex package and respects CODEX_PATH", async () => {
  const f = await fixture(true);
  const current = managedCodexDirectory(f.env);
  const previous = join(dirname(current), "0.0.1");
  const codex = createCodexProvider(f.env);
  await codex.install(new AbortController().signal);
  await fs.rename(current, previous);
  const spec = { name: "codex", command: STANDARD_AGENT_COMMANDS.codex, cwd: f.home };
  await f.updates.ensure(spec);
  await expect(fs.stat(current)).rejects.toMatchObject({ code: "ENOENT" });
  const manifest = join(previous, "lib/node_modules/@openai/codex/package.json");
  const metadata = JSON.stringify({ name: "@openai/codex", version: "0.0.1" });
  const other = join(dirname(manifest), "other.json");
  await fs.writeFile(other, metadata);
  await fs.unlink(manifest);
  await fs.symlink("other.json", manifest);
  await f.updates.ensure(spec);
  await expect(fs.stat(current)).rejects.toMatchObject({ code: "ENOENT" });
  await fs.unlink(manifest);
  await fs.rename(other, manifest);
  await f.agents.start({ ...spec, env: { CODEX_PATH: f.external } });
  await expect(fs.stat(current)).rejects.toMatchObject({ code: "ENOENT" });
  await f.agents.start(spec);
  await f.agents.restore?.(spec, "saved");
  expect(f.base.specs.map(({ env }) => env?.CODEX_PATH)).toEqual([
    f.external,
    join(current, "bin/codex"),
  ]);
  expect(f.base.restores[0]?.spec.env?.CODEX_PATH).toBe(join(current, "bin/codex"));
  expect((await codex.executable()).file).toBe(join(current, "bin/codex"));
  expect(JSON.parse(await fs.readFile(manifest, "utf8")).version).toBe("0.0.1");
});
