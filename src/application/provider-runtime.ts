import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  link,
  lstat,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, delimiter, isAbsolute, join, relative } from "node:path";
import type { SetupProviderId } from "../bridge/index.js";
import type { CoreDeps } from "../core/index.js";
import {
  code60DataChain,
  code60Paths,
  hostPlatform,
  type OwnedProcess,
  PRIVATE_FILE_MODE,
  privateDirectory,
  spawnOwnedProcess,
  userHome,
  verifyPrivatePath,
} from "../platform/index.js";
import { code60ProviderAgents, type OpenRouterKeyStore } from "./code60-provider.js";
import { codexProviderAgents } from "./codex-provider.js";
import { downloadProviderArtifact, extractProviderArchive } from "./provider-archive.js";
import {
  type ManagedProviderRelease,
  PROVIDER_RELEASES,
  providerUnavailableReason,
} from "./provider-artifacts.js";
import { commandIdentity, PROVIDERS } from "./provider-catalog.js";
import { loginProviderCli, type ProviderSpawn } from "./provider-cli-login.js";
import { loginDroid, loginOpenCode } from "./provider-protocol-login.js";
import { ProviderSetupError, type ProviderSetupPolicy } from "./provider-setup-policy.js";

const executableNames: Record<string, string> = {
  antigravity: "agy",
  claude: "claude",
  copilot: "copilot",
  droid: "droid",
  kiro: "kiro-cli",
  opencode: "opencode",
};
const updateEnvironment: Record<string, Record<string, string>> = {
  claude: { DISABLE_AUTOUPDATER: "1" },
  antigravity: { AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
  copilot: { COPILOT_AUTO_UPDATE: "false" },
  droid: { FACTORY_DROID_AUTO_UPDATE_ENABLED: "false", DROID_DISABLE_AUTO_UPDATE: "true" },
  opencode: { OPENCODE_DISABLE_AUTOUPDATE: "1" },
};
const overrideKeys: Record<string, readonly string[]> = {
  code60: ["OPENROUTER_API_KEY"],
  claude: ["CLAUDE_CODE_EXECUTABLE"],
  antigravity: [],
  copilot: ["COPILOT_GH_HOST"],
  droid: [],
  kiro: [],
  opencode: [],
};
export const managedProviderDirectory = (env: NodeJS.ProcessEnv, id: string) =>
  join(code60Paths(env).providers, id, PROVIDER_RELEASES[id]?.version ?? "unknown");
const ADAPTER_ENTRY = join(
  "adapter",
  "node_modules",
  "@agentclientprotocol",
  "claude-agent-acp",
  "dist",
  "index.js",
);
/**
 * Where an installed provider's files sit inside its directory on a host operating system.
 * POSIX hosts link `bin/<name>` to the extracted binary with a relative symbolic link. Windows
 * needs a privilege to create symbolic links, so there `bin/<name>.exe` is a hard link to it, and
 * the Claude adapter's entry point is checked where npm installed it.
 */
export function managedProviderLayout(os: string, id: string) {
  const windows = os === "win32";
  const executable = join("bin", `${executableNames[id] ?? id}${windows ? ".exe" : ""}`);
  return {
    executable,
    link: windows ? ("hard" as const) : ("symbolic" as const),
    /** Regular files that must resolve inside the provider's directory. */
    required:
      id === "claude"
        ? [executable, windows ? ADAPTER_ENTRY : join("bin", "claude-agent-acp")]
        : [executable],
  };
}
/**
 * What an install is valid for: the pinned version and this host's own artifacts, so pinning an
 * artifact for another host never invalidates an existing install.
 */
export function managedProviderIdentity(release: ManagedProviderRelease, target: string): string {
  const archive = release.archives[target];
  return createHash("sha256")
    .update(
      JSON.stringify({
        version: release.version,
        binary: archive?.binary ?? release.binary,
        archive: archive && { url: archive.url, integrity: archive.integrity },
        adapter: release.adapter ?? null,
      }),
    )
    .digest("hex");
}
/** Whether `path` lies strictly inside `parent`, on any host's path syntax. */
const inside = (parent: string, path: string) => {
  const rest = relative(parent, path);
  return rest !== "" && !rest.startsWith("..") && !isAbsolute(rest);
};
export function createProviderRuntime(
  env: NodeJS.ProcessEnv,
  options: {
    spawn?: ProviderSpawn;
    fetch?: typeof fetch | undefined;
    download?: typeof downloadProviderArtifact | undefined;
    installMs?: number;
    loginMs?: number;
    /** The host target whose artifacts are installed; this host's own unless a test names one. */
    target?: string;
  } = {},
) {
  const target = options.target ?? hostPlatform().target;
  const children = new Set<OwnedProcess>();
  const staging = new Set<string>();
  const spawn: ProviderSpawn = async (...args) => {
    const child = await (options.spawn ?? spawnOwnedProcess)(...args);
    children.add(child);
    return child;
  };
  const release = async (child: OwnedProcess) => {
    await child.stop(1_000);
    children.delete(child);
  };
  const cleanup = async () => {
    for (const child of children) {
      await release(child);
    }
    for (const path of staging) {
      await rm(path, { recursive: true, force: true });
      staging.delete(path);
    }
  };
  const valid = async (id: string) => {
    const directory = managedProviderDirectory(env, id);
    try {
      await verifyPrivatePath(directory, true);
      const receipt = JSON.parse(await readFile(join(directory, "release.json"), "utf8"));
      const releaseInfo = PROVIDER_RELEASES[id];
      if (!releaseInfo || receipt.identity !== managedProviderIdentity(releaseInfo, target))
        return false;
      const root = await realpath(directory);
      for (const name of managedProviderLayout(hostPlatform().os, id).required) {
        const file = join(directory, name);
        const resolved = await realpath(file);
        if (!inside(root, resolved) || !(await stat(resolved)).isFile()) return false;
        await access(file, constants.X_OK);
      }
      return true;
    } catch {
      return false;
    }
  };
  const environment = async (id: string) => {
    const directory = managedProviderDirectory(env, id);
    return (await valid(id))
      ? { ...env, PATH: `${join(directory, "bin")}${delimiter}${env.PATH ?? ""}` }
      : { ...env };
  };
  const executable = async (id: string) => {
    const current = await environment(id);
    for (const parent of (current.PATH ?? "").split(delimiter).filter((path) => isAbsolute(path))) {
      const file = join(parent, basename(managedProviderLayout(hostPlatform().os, id).executable));
      try {
        if ((await stat(file)).isFile()) {
          await access(file, constants.X_OK);
          return { file, env: current };
        }
      } catch {}
    }
    throw new ProviderSetupError("missing");
  };
  const install = async (id: string, signal: AbortSignal) => {
    await cleanup();
    signal.throwIfAborted();
    const releaseInfo = PROVIDER_RELEASES[id];
    const artifact = releaseInfo?.archives[target];
    const unavailable = providerUnavailableReason(id, target);
    if (unavailable) throw new ProviderSetupError("install", unavailable);
    if (hostPlatform().isSuperuser() || !releaseInfo || !artifact)
      throw new ProviderSetupError("install");
    if (await valid(id)) return;
    const timeout = AbortSignal.timeout(options.installMs ?? 10 * 60_000);
    const combined = AbortSignal.any([signal, timeout]);
    const chain = code60DataChain(env, "providers", id);
    let parent = chain.anchor;
    for (const component of chain.components) {
      parent = join(parent, component);
      await privateDirectory(parent);
      const info = await lstat(parent);
      if (
        !info.isDirectory() ||
        info.isSymbolicLink() ||
        !hostPlatform().ownedByCurrentUser(parent, info)
      )
        throw new ProviderSetupError("install");
    }
    await verifyPrivatePath(parent, true);
    const directory = managedProviderDirectory(env, id);
    try {
      await lstat(directory);
      throw new ProviderSetupError("install");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const stage = await mkdtemp(join(parent, ".install-"));
    staging.add(stage);
    let outcome: unknown;
    try {
      const archive = join(stage, "release.tgz");
      await (options.download ?? downloadProviderArtifact)(
        artifact,
        archive,
        combined,
        options.fetch,
      );
      await extractProviderArchive(archive, join(stage, "payload"), combined);
      await rm(archive);
      await privateDirectory(join(stage, "bin"));
      const layout = managedProviderLayout(hostPlatform().os, id);
      const binary = artifact.binary ?? releaseInfo.binary;
      if (layout.link === "hard")
        await link(join(stage, "payload", ...binary.split("/")), join(stage, layout.executable));
      else await symlink(`../payload/${binary}`, join(stage, layout.executable));
      if (releaseInfo.adapter) {
        const adapter = join(stage, "adapter.tgz");
        await (options.download ?? downloadProviderArtifact)(
          releaseInfo.adapter,
          adapter,
          combined,
          options.fetch,
        );
        const child = await spawn(
          [
            "npm",
            "install",
            "--prefix",
            join(stage, "adapter"),
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--registry",
            "https://registry.npmjs.org",
            adapter,
          ],
          stage,
          {
            ...Object.fromEntries(
              Object.entries(env).filter(([key]) => !/^npm_config_/i.test(key)),
            ),
            NPM_CONFIG_USERCONFIG: join(stage, ".npmrc-user"),
            NPM_CONFIG_GLOBALCONFIG: join(stage, ".npmrc-global"),
          },
        );
        child.stdout.resume();
        child.stderr.resume();
        await waitExit(child, combined);
        await release(child);
        if (layout.link === "symbolic")
          await symlink(
            "../adapter/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js",
            join(stage, "bin/claude-agent-acp"),
          );
        await rm(adapter);
      }
      await writeFile(
        join(stage, "release.json"),
        JSON.stringify({
          identity: managedProviderIdentity(releaseInfo, target),
        }),
        { mode: PRIVATE_FILE_MODE },
      );
      const root = await realpath(stage);
      for (const name of layout.required) {
        const path = join(stage, name);
        const resolved = await realpath(path);
        if (!inside(root, resolved) || !(await stat(resolved)).isFile())
          throw new ProviderSetupError("install");
        await access(path, constants.X_OK);
      }
      combined.throwIfAborted();
      await rename(stage, directory);
      staging.delete(stage);
    } catch (error) {
      outcome =
        error instanceof ProviderSetupError
          ? error
          : new ProviderSetupError(timeout.aborted ? "timeout" : "install");
    } finally {
      try {
        await cleanup();
      } catch {
        outcome = new ProviderSetupError("cleanup");
      }
    }
    if (outcome) throw outcome;
  };
  const policies: Partial<Record<SetupProviderId, ProviderSetupPolicy>> = {};
  for (const id of Object.keys(PROVIDER_RELEASES) as SetupProviderId[]) {
    const unavailable = providerUnavailableReason(id, target);
    policies[id] = {
      supported: !unavailable && !(overrideKeys[id] ?? []).some((key) => !!env[key]),
      ...(unavailable ? { unavailable } : {}),
      install: (signal) => install(id, signal),
      cleanup,
      login: async (context) => {
        await cleanup();
        context.signal.throwIfAborted();
        const timeout = AbortSignal.timeout(options.loginMs ?? 15 * 60_000);
        const signal = AbortSignal.any([context.signal, timeout]);
        let outcome: unknown;
        try {
          const current = await executable(id);
          const loginEnv = { ...current.env, ...updateEnvironment[id] };
          const version = await spawn([current.file, "--version"], userHome(env), loginEnv);
          let text = "";
          const capture = (bytes: Buffer) => {
            text += bytes.toString("utf8");
            if (text.length > 4096) text = text.slice(0, 4096);
          };
          version.stdout.on("data", capture);
          version.stderr.resume();
          // An installed program whose version check fails is the wrong copy, not a failed install.
          await waitExit(
            version,
            AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
            "unsupported",
          );
          // The exit can be known before the pipe is read to its end.
          await outputEnd(version.stdout, VERSION_OUTPUT_GRACE_MS);
          await release(version);
          if (!text.match(/\d+\.\d+\.\d+/)?.includes(PROVIDER_RELEASES[id]?.version ?? ""))
            throw new ProviderSetupError("unsupported");
          const loginContext = { ...context, signal };
          if (id === "droid")
            await loginDroid(current.file, userHome(env), loginEnv, loginContext, spawn, (path) => {
              staging.add(path);
            });
          else if (id === "opencode")
            await loginOpenCode(
              current.file,
              userHome(env),
              loginEnv,
              loginContext,
              spawn,
              options.fetch,
              (path) => {
                staging.add(path);
              },
            );
          else
            await loginProviderCli(id, current.file, userHome(env), loginEnv, loginContext, spawn);
        } catch (error) {
          outcome =
            error instanceof ProviderSetupError
              ? error
              : new ProviderSetupError(timeout.aborted ? "timeout" : "login");
        } finally {
          try {
            await cleanup();
          } catch {
            outcome = new ProviderSetupError("cleanup");
          }
        }
        if (outcome) throw outcome;
      },
    };
  }
  return { policies, environment, executable, valid };
}
/** How long an exited version check's output may stay open, as when a descendant still holds it. */
const VERSION_OUTPUT_GRACE_MS = 1_000;
/** Waits until `stream` has been read to its end, or `graceMs` has passed, whichever is first. */
function outputEnd(stream: OwnedProcess["stdout"], graceMs: number): Promise<void> {
  return new Promise((resolve) => {
    if (stream.readableEnded || stream.destroyed) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      for (const event of ["end", "close", "error"]) stream.off(event, done);
      resolve();
    };
    const timer = setTimeout(done, graceMs);
    for (const event of ["end", "close", "error"]) stream.once(event, done);
  });
}
/** Waits for `child` to exit; an exit with an error is reported as `failure`. */
async function waitExit(
  child: OwnedProcess,
  signal: AbortSignal,
  failure: ProviderSetupError["reason"] = "install",
) {
  let abort: () => void = () => {};
  try {
    const interrupted = new Promise<never>((_, reject) => {
      abort = () => reject(new ProviderSetupError("timeout"));
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
    const result = await Promise.race([child.exited, interrupted]);
    if (result.code !== 0) throw new ProviderSetupError(failure);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
/** Resolve managed tools per standard integration, preserving configured command hashes and overrides. */
export function providerAgents(
  agents: CoreDeps["agents"],
  env: NodeJS.ProcessEnv,
  openRouterKeys?: Pick<OpenRouterKeyStore, "read">,
): CoreDeps["agents"] {
  const base = codexProviderAgents(code60ProviderAgents(agents, env, openRouterKeys), env);
  const runtime = createProviderRuntime(env);
  const prepare = async (spec: Parameters<typeof agents.start>[0]) => {
    const id = spec.name;
    if (
      !PROVIDER_RELEASES[id] ||
      commandIdentity(spec.command) !==
        commandIdentity(PROVIDERS.find((provider) => provider.id === id)?.command ?? []) ||
      (overrideKeys[id] ?? []).some((key) => !!env[key] || !!spec.env?.[key])
    )
      return spec;
    if (!(await runtime.valid(id))) return spec;
    const current = await runtime.executable(id);
    const directory = managedProviderDirectory(env, id);
    return {
      ...spec,
      command:
        id === "claude"
          ? ([process.execPath, join(directory, ADAPTER_ENTRY)] as const)
          : ([current.file, ...spec.command.slice(1)] as [string, ...string[]]),
      env: {
        ...current.env,
        ...spec.env,
        PATH: current.env.PATH as string,
        ...updateEnvironment[id],
        ...(id === "claude" ? { CLAUDE_CODE_EXECUTABLE: current.file } : {}),
      } as Record<string, string>,
    };
  };
  const restore = base.restore?.bind(base);
  return {
    start: async (spec, signal) => base.start(await prepare(spec), signal),
    ...(restore
      ? {
          restore: async (spec: Parameters<typeof restore>[0], id: string, signal?: AbortSignal) =>
            restore(await prepare(spec), id, signal),
        }
      : {}),
  };
}
