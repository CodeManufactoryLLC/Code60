import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { DEFAULT_CONFIG, parseConfig } from "../core/index.js";
import {
  detectProvider,
  executableExists,
  PROVIDERS,
  ProviderMissingError,
} from "./provider-catalog.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
it("lists the built-in default first, then the catalog alphabetically, preserving overrides", () => {
  expect(PROVIDERS.map((p) => p.name)).toEqual([
    "Code60 Agent",
    "Antigravity",
    "Claude",
    "Codex",
    "Copilot",
    "Droid",
    "Kiro",
    "OpenCode",
  ]);
  // Core defaults are the catalog: same agents, same order, same standard commands.
  expect(Object.keys(DEFAULT_CONFIG.agents)).toEqual(PROVIDERS.map((p) => p.id));
  for (const provider of PROVIDERS)
    expect(DEFAULT_CONFIG.agents[provider.id]?.command).toEqual(provider.command);
  const config = parseConfig({ agents: { kiro: { command: ["/custom/kiro", "acp"] } } });
  expect(config.agents.kiro?.command).toEqual(["/custom/kiro", "acp"]);
  expect(config.agents.antigravity?.command).toEqual(["agy", "acp"]);
  expect(config.agents.copilot?.command).toEqual(["copilot", "--acp", "--stdio"]);
  expect(Object.keys(config.agents)).toEqual(PROVIDERS.map((p) => p.id));
});
it.each(["claude", "codex"])("does not detect %s from npx alone", async (id) => {
  const command = PROVIDERS.find((p) => p.id === id)?.command ?? ["missing"];
  await expect(detectProvider(id, command, {}, async (file) => file === "npx")).rejects.toThrow(
    "was not found",
  );
  await expect(
    detectProvider(id, command, {}, async (file) => file === "npx" || file === id),
  ).resolves.toBeUndefined();
  await expect(
    detectProvider(id, ["/custom/adapter", "acp"], {}, async (file) => file === "/custom/adapter"),
  ).resolves.toBeUndefined();
});
it.each(PROVIDERS.map((provider) => [provider.id, provider.name] as const))(
  "reports a missing %s launch command as a missing provider",
  async (id, name) => {
    // The built-in agent's own command needs no lookup, so its case is a command the person set.
    const standard = PROVIDERS.find((p) => p.id === id)?.command ?? ["missing"];
    const command = id === "code60" ? (["/custom/agent"] as const) : standard;
    const missing = detectProvider(id, command, {}, async () => false);
    await expect(missing).rejects.toBeInstanceOf(ProviderMissingError);
    await expect(missing).rejects.toThrow(`${name} launch command was not found.`);
  },
);
it("discovers executable absolute/PATH overrides on POSIX and rechecks newly installed tools", async () => {
  const dir = await mkdtemp(join(tmpdir(), "code60-executables-"));
  directories.push(dir);
  const file = join(dir, "agy");
  expect(await executableExists("agy", { PATH: dir }, "darwin")).toBe(false);
  await writeFile(file, "#!/bin/sh\n", { mode: 0o700 });
  for (const platform of ["darwin", "linux"] as const) {
    expect(await executableExists("agy", { PATH: dir }, platform)).toBe(true);
    expect(await executableExists(file, { PATH: "" }, platform)).toBe(true);
    expect(await executableExists("./agy", { PATH: dir }, platform)).toBe(false);
  }
  await chmod(file, 0o600);
  // Windows has no execute permission to take away: any file that exists can be run.
  if (process.platform !== "win32") expect(await executableExists(file, {}, "linux")).toBe(false);
  await mkdir(join(dir, "kiro-cli"));
  expect(await executableExists("kiro-cli", { PATH: dir }, "linux")).toBe(false);
});
it("rejects discovery on unsupported platforms", async () => {
  await expect(executableExists("node", {}, "freebsd")).rejects.toThrow(
    "macOS, Linux and Windows only",
  );
});
it("detects the bundled Code60 Agent without a PATH lookup, but not custom overrides", async () => {
  const command = PROVIDERS.find((p) => p.id === "code60")?.command ?? ["missing"];
  expect(command).toEqual(["code60-agent"]);
  expect(DEFAULT_CONFIG.defaultAgent).toBe("code60");
  expect(DEFAULT_CONFIG.agents.code60?.command).toEqual(["code60-agent"]);
  await expect(detectProvider("code60", command, {}, async () => false)).resolves.toBeUndefined();
  await expect(detectProvider("code60", ["/custom/agent"], {}, async () => false)).rejects.toThrow(
    "was not found",
  );
});
it("discovers Windows programs by PATHEXT, as running them would", async () => {
  const dir = await mkdtemp(join(tmpdir(), "code60-catalog-win32-"));
  directories.push(dir);
  await writeFile(join(dir, "claude.exe"), "");
  await writeFile(join(dir, "npx.cmd"), "");
  const env = { PATH: dir, PATHEXT: ".exe;.cmd" };
  expect(await executableExists("claude", env, "win32")).toBe(true);
  expect(await executableExists("npx", env, "win32")).toBe(true);
  expect(await executableExists("claude", { PATH: dir, PATHEXT: ".cmd" }, "win32")).toBe(false);
  expect(await executableExists("binclaude", env, "win32")).toBe(false);
  expect(await executableExists("codex", env, "win32")).toBe(false);
});
