import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  PROVIDER_RELEASES,
  providerUnavailableReason,
} from "../src/application/provider-artifacts.js";
import {
  createProviderRuntime,
  managedProviderDirectory,
  managedProviderIdentity,
  managedProviderLayout,
  providerAgents,
} from "../src/application/provider-runtime.js";
import { loginMethods } from "../src/application/provider-setup-policy.js";
import {
  type ProviderLoginChallenge,
  pinnedAdapterCommand,
  type SetupProviderId,
} from "../src/bridge/index.js";
import { syntheticProviderDownload } from "./fixtures/provider-artifacts.js";

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});
async function fixture() {
  const HOME = await realpath(await mkdtemp(join(tmpdir(), "code60-provider-runtime-")));
  homes.push(HOME);
  const tools = join(HOME, "tools");
  const log = join(HOME, "processes");
  await mkdir(tools);
  await mkdir(log);
  await symlink(process.execPath, join(tools, "node"));
  await symlink(resolve("test/fixtures/fake-provider-tools.mjs"), join(tools, "npm"));
  const env = {
    HOME,
    PATH: `${tools}:/usr/bin:/bin`,
    CODE60_QA_REPO: resolve("."),
    CODE60_QA_PROCESS_LOG: log,
  };
  const download = vi.fn(syntheticProviderDownload);
  const runtime = createProviderRuntime(env, { download });
  return { HOME, env, runtime, download };
}
// These install through POSIX fixtures: shell-script tools, symbolic links and an unprivileged account.
const posixOnly = it.runIf(process.platform !== "win32");
posixOnly.each([
  "antigravity",
  "claude",
  "copilot",
  "droid",
  "kiro",
  "opencode",
] as SetupProviderId[])(
  "installs %s privately and signs in using only its owned fixed login flow",
  async (id) => {
    const f = await fixture();
    const policy = f.runtime.policies[id];
    expect(policy).toBeDefined();
    await expect(f.runtime.executable(id)).rejects.toMatchObject({ reason: "missing" });
    await policy?.install(new AbortController().signal);
    expect(await f.runtime.valid(id)).toBe(true);
    expect((await f.runtime.environment(id)).PATH).toContain(managedProviderDirectory(f.env, id));
    const count = f.download.mock.calls.length;
    await policy?.install(new AbortController().signal);
    expect(f.download.mock.calls).toHaveLength(count);
    if (id === "copilot") await writeFile(join(f.HOME, "no-keychain"), "1");
    const challenges: (ProviderLoginChallenge | null)[] = [];
    await policy?.login({
      signal: new AbortController().signal,
      method: loginMethods[id][0] ?? "default",
      challenge: (challenge) => {
        challenges.push(challenge);
        if (challenge) void writeFile(join(f.HOME, `authorize-${id}`), "1");
      },
      input: async (challenge) => {
        challenges.push(challenge);
        return challenge.kind === "confirmation"
          ? { kind: "confirmation", accepted: true }
          : { kind: "code", code: "QA60-PASTE" };
      },
    });
    expect(challenges.some((challenge) => !!challenge)).toBe(true);
    expect((await readdir(f.HOME)).filter((name) => name.startsWith(".code60-"))).toEqual([]);
    for (const file of await readdir(join(f.HOME, "processes"))) {
      const { pid } = JSON.parse(await readFile(join(f.HOME, "processes", file), "utf8"));
      expect(() => process.kill(pid, 0)).toThrow();
    }
  },
);
posixOnly(
  "preserves external files, rejects symlinked storage and removes failed activation staging",
  async () => {
    const f = await fixture();
    const path = managedProviderDirectory(f.env, "copilot");
    await mkdir(path, { recursive: true });
    await writeFile(join(path, "keep"), "untouched");
    await expect(
      f.runtime.policies.copilot?.install(new AbortController().signal),
    ).rejects.toThrow();
    expect(await readFile(join(path, "keep"), "utf8")).toBe("untouched");
    const g = await fixture();
    await symlink(f.HOME, join(g.HOME, ".local"));
    await expect(g.runtime.policies.kiro?.install(new AbortController().signal)).rejects.toThrow();
    const h = await fixture();
    const bad = createProviderRuntime(h.env, {
      download: async () => {
        throw new Error("PRIVATE_ERROR");
      },
    });
    await expect(bad.policies.droid?.install(new AbortController().signal)).rejects.toMatchObject({
      reason: "install",
    });
    expect(await readdir(join(managedProviderDirectory(h.env, "droid"), ".."))).toEqual([]);
  },
);
posixOnly(
  "uses managed tools for standard execution/restore and preserves explicit overrides and command identity",
  async () => {
    const f = await fixture();
    await f.runtime.policies.claude?.install(new AbortController().signal);
    const start = vi.fn(async (..._args: unknown[]) => ({}));
    const restore = vi.fn(async (..._args: unknown[]) => ({}));
    const agents = providerAgents({ start, restore } as never, f.env);
    const spec = {
      name: "claude",
      command: pinnedAdapterCommand("claude"),
      cwd: f.HOME,
    } as const;
    await agents.start(spec);
    expect(start.mock.calls[0]?.[0]).toMatchObject({
      env: { CLAUDE_CODE_EXECUTABLE: expect.stringContaining("/providers/claude/") },
    });
    await agents.restore?.(spec, "existing");
    expect(restore.mock.calls[0]?.[1]).toBe("existing");
    await agents.start({ ...spec, command: ["custom"] });
    expect(start.mock.calls.at(-1)?.[0]).toMatchObject({ command: ["custom"] });
    await agents.start({ ...spec, env: { CLAUDE_CODE_EXECUTABLE: "/custom/claude" } });
    expect(start.mock.calls.at(-1)?.[0]).toMatchObject({ command: spec.command });
    await f.runtime.policies.copilot?.install(new AbortController().signal);
    await agents.start({ name: "copilot", command: ["copilot", "--acp", "--stdio"], cwd: f.HOME });
    expect(start.mock.calls.at(-1)?.[0]).toMatchObject({ env: { COPILOT_AUTO_UPDATE: "false" } });
    expect(spec.command[0]).toBe("npx");
  },
);
posixOnly(
  "bounds cancelled installs and refuses incompatible installed login versions",
  async () => {
    const f = await fixture();
    const abort = new AbortController();
    abort.abort();
    await expect(f.runtime.policies.copilot?.install(abort.signal)).rejects.toThrow();
    await writeFile(join(f.HOME, "tools/copilot"), "#!/usr/bin/env node\nconsole.log('0.0.1')\n", {
      mode: 0o700,
    });
    await expect(
      f.runtime.policies.copilot?.login({
        signal: new AbortController().signal,
        method: "default",
        challenge: () => {},
        input: vi.fn(),
      }),
    ).rejects.toMatchObject({ reason: "unsupported" });
  },
);
/** A stand-in for the provider's `--version` run, with its output and its exit under the test's control. */
async function versionChild(code: number) {
  const { PassThrough } = await import("node:stream");
  return {
    pid: 1,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exited: Promise.resolve({ code, signal: null }),
    hasExited: () => true,
    stop: vi.fn(async () => {}),
  };
}
/**
 * Signs in to Copilot with `child` as the version run. The sign-in program that follows an
 * accepted version cannot start, which is reported as "missing"; a refused version never gets
 * that far.
 */
async function loginWithVersionChild(child: Awaited<ReturnType<typeof versionChild>>) {
  const f = await fixture();
  await writeFile(join(f.HOME, "tools/copilot"), "", { mode: 0o700 });
  const spawn = vi.fn(async () => {
    if (spawn.mock.calls.length > 1) throw new Error("sign-in started");
    return child;
  });
  const runtime = createProviderRuntime(f.env, { download: syntheticProviderDownload, spawn });
  const login = runtime.policies.copilot?.login({
    signal: new AbortController().signal,
    method: "default",
    challenge: () => {},
    input: vi.fn(),
  });
  return { login, spawn };
}
const pinnedCopilot = PROVIDER_RELEASES.copilot?.version ?? "";
posixOnly("reads the whole version output even when the program has already exited", async () => {
  const child = await versionChild(0);
  const { login, spawn } = await loginWithVersionChild(child);
  // The exit is already known; the output arrives only afterwards, as it can from a real pipe.
  await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(child.stdout.listenerCount("data")).toBeGreaterThan(0));
  await Promise.resolve();
  child.stdout.end(`copilot ${pinnedCopilot}\n`);
  await expect(login).rejects.toMatchObject({ reason: "missing" });
  expect(spawn).toHaveBeenCalledTimes(2);
});
posixOnly("stops waiting for version output that an exited program never closes", async () => {
  const child = await versionChild(0);
  child.stdout.write(`copilot ${pinnedCopilot}\n`);
  const { login, spawn } = await loginWithVersionChild(child);
  await expect(login).rejects.toMatchObject({ reason: "missing" });
  expect(spawn).toHaveBeenCalledTimes(2);
  expect(child.stdout.readableEnded).toBe(false);
});
posixOnly(
  "does not call a failed version check of an installed program a failed installation",
  async () => {
    const child = await versionChild(1);
    child.stdout.end(`copilot ${pinnedCopilot}\n`);
    const { login, spawn } = await loginWithVersionChild(child);
    await expect(login).rejects.toMatchObject({ reason: "unsupported" });
    expect(spawn).toHaveBeenCalledOnce();
    // A real installed program that exits with an error is reported the same way.
    const f = await fixture();
    await writeFile(join(f.HOME, "tools/copilot"), "#!/usr/bin/env node\nprocess.exit(3)\n", {
      mode: 0o700,
    });
    await expect(
      f.runtime.policies.copilot?.login({
        signal: new AbortController().signal,
        method: "default",
        challenge: () => {},
        input: vi.fn(),
      }),
    ).rejects.toMatchObject({ reason: "unsupported" });
  },
);
posixOnly(
  "retains uncertain resources after failed cleanup and retries only its own staging",
  async () => {
    const { PassThrough } = await import("node:stream");
    const f = await fixture();
    const stop = vi.fn(async () => {});
    stop.mockRejectedValueOnce(new Error("PRIVATE_PROCESS_ERROR"));
    const child = {
      pid: 1,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exited: new Promise<{ code: number; signal: null }>(() => {}),
      hasExited: () => false,
      stop,
    };
    const abort = new AbortController();
    const spawn = vi.fn(async () => {
      // Cancel only after the owned child exists: filesystem/archive work can
      // legitimately outlast a short wall-clock deadline under coverage.
      abort.abort();
      return child;
    });
    const runtime = createProviderRuntime(f.env, {
      download: syntheticProviderDownload,
      spawn,
    });
    await expect(runtime.policies.claude?.install(abort.signal)).rejects.toMatchObject({
      reason: "cleanup",
    });
    expect(spawn).toHaveBeenCalledOnce();
    const parent = join(managedProviderDirectory(f.env, "claude"), "..");
    expect((await readdir(parent)).some((name) => name.startsWith(".install-"))).toBe(true);
    await runtime.policies.claude?.cleanup();
    expect(await readdir(parent)).toEqual([]);
    expect(stop).toHaveBeenCalledTimes(2);
  },
);
it("lays out installed providers without symbolic links on Windows", () => {
  const windows = managedProviderLayout("win32", "claude");
  expect(windows.link).toBe("hard");
  expect(windows.executable).toBe(join("bin", "claude.exe"));
  expect(windows.required).toEqual([
    join("bin", "claude.exe"),
    join("adapter", "node_modules", "@agentclientprotocol", "claude-agent-acp", "dist", "index.js"),
  ]);
  for (const os of ["linux", "darwin"]) {
    const posix = managedProviderLayout(os, "claude");
    expect(posix.link).toBe("symbolic");
    expect(posix.required).toEqual([join("bin", "claude"), join("bin", "claude-agent-acp")]);
  }
  expect(managedProviderLayout("win32", "copilot").required).toEqual([join("bin", "copilot.exe")]);
});
it("pins a Windows executable for every Windows provider archive", () => {
  for (const [id, release] of Object.entries(PROVIDER_RELEASES))
    for (const [target, archive] of Object.entries(release.archives))
      if (target.startsWith("win32-"))
        expect(archive.binary ?? release.binary, `${id} ${target}`).toMatch(/\.exe$/);
  expect(Object.keys(PROVIDER_RELEASES.claude?.archives ?? {})).toEqual(
    expect.arrayContaining(["win32-x64", "win32-arm64"]),
  );
});
it("pins every provider for each supported host or says why it cannot be installed there", () => {
  for (const [id, release] of Object.entries(PROVIDER_RELEASES))
    for (const target of ["linux-x64", "darwin-arm64", "win32-x64", "win32-arm64"]) {
      const reason = providerUnavailableReason(id, target);
      if (release.archives[target]) expect(reason, `${id} ${target}`).toBeNull();
      else expect(reason, `${id} ${target}`).toMatch(/^Code60 does not install .+\.$/);
    }
  expect(providerUnavailableReason("kiro", "win32-x64")).toContain("Kiro on Windows");
  expect(providerUnavailableReason("copilot", "win32-arm64")).toBeNull();
  expect(providerUnavailableReason("unknown", "win32-x64")).toBeNull();
});
it("refuses to install a provider with no build for the host and reports the reason", async () => {
  const download = vi.fn(syntheticProviderDownload);
  const HOME = await realpath(await mkdtemp(join(tmpdir(), "code60-provider-runtime-")));
  homes.push(HOME);
  const runtime = createProviderRuntime({ HOME, PATH: "" }, { download, target: "win32-x64" });
  const reason = providerUnavailableReason("kiro", "win32-x64");
  expect(runtime.policies.kiro).toMatchObject({ supported: false, unavailable: reason });
  expect(runtime.policies.copilot).toMatchObject({ supported: true });
  expect(runtime.policies.copilot).not.toHaveProperty("unavailable");
  await expect(runtime.policies.kiro?.install(new AbortController().signal)).rejects.toMatchObject({
    reason: "install",
    message: reason,
  });
  expect(download).not.toHaveBeenCalled();
});
it("keeps an install valid when only another host's artifacts change", () => {
  const release = PROVIDER_RELEASES.claude;
  if (!release) throw new Error("claude is pinned");
  const identity = managedProviderIdentity(release, "linux-x64");
  const { "win32-x64": _windows, ...others } = release.archives;
  expect(managedProviderIdentity({ ...release, archives: others }, "linux-x64")).toBe(identity);
  const moved = { ...release.archives["linux-x64"], url: "https://registry.npmjs.org/other.tgz" };
  expect(
    managedProviderIdentity(
      { ...release, archives: { ...release.archives, "linux-x64": moved as never } },
      "linux-x64",
    ),
  ).not.toBe(identity);
  expect(managedProviderIdentity(release, "win32-x64")).not.toBe(identity);
});
