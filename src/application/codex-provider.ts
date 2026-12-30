import { constants } from "node:fs";
import { access, lstat, mkdtemp, realpath, rename, rm, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, posix, win32 } from "node:path";
import type { CodexChallenge } from "../bridge/index.js";
import type { CoreDeps } from "../core/index.js";
import {
  code60DataChain,
  code60Paths,
  type HostOs,
  hostPlatform,
  installationSnapshot,
  type OwnedProcess,
  privateDirectory,
  spawnOwnedProcess,
  userHome,
  verifyPrivatePath,
} from "../platform/index.js";
import { CodexSetupError, loginCodex } from "./codex-login.js";
import { hasEarlierRelease } from "./managed-releases.js";
import { commandIdentity, PROVIDERS } from "./provider-catalog.js";

export const MANAGED_CODEX_VERSION = "0.171.0";
export async function prepareCodexEnvironment(env: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  return createCodexProvider(env).environment();
}
/** Apply the ACP adapter's documented override only to the standard Codex command. */
export function codexProviderAgents(
  agents: CoreDeps["agents"],
  env: NodeJS.ProcessEnv,
): CoreDeps["agents"] {
  const provider = createCodexProvider(env);
  const prepare = async (spec: Parameters<CoreDeps["agents"]["start"]>[0]) => {
    if (
      spec.name !== "codex" ||
      env.CODEX_PATH ||
      spec.env?.CODEX_PATH ||
      commandIdentity(spec.command) !==
        commandIdentity(PROVIDERS.find((p) => p.id === "codex")?.command ?? [])
    )
      return spec;
    const current = await provider.executable().catch(() => null);
    if (!current) return spec;
    return {
      ...spec,
      env: Object.fromEntries(
        Object.entries({
          ...current.env,
          ...spec.env,
          PATH: current.env.PATH,
          CODEX_PATH: current.file,
        }).filter((entry): entry is [string, string] => entry[1] !== undefined),
      ),
    };
  };
  const restore = agents.restore?.bind(agents);
  return {
    start: async (spec, signal) => agents.start(await prepare(spec), signal),
    ...(restore
      ? {
          restore: async (spec: Parameters<typeof restore>[0], id: string, signal?: AbortSignal) =>
            restore(await prepare(spec), id, signal),
        }
      : {}),
  };
}
export function managedCodexDirectory(env: NodeJS.ProcessEnv): string {
  return join(code60Paths(env).providers, "codex", MANAGED_CODEX_VERSION);
}

/**
 * Where `npm install --global --prefix <directory>` puts the Codex CLI on `os`, as path segments
 * below that directory. POSIX npm writes `bin/codex` and `lib/node_modules`; Windows npm writes
 * the `codex.cmd` shim and `node_modules` at the prefix itself. `commands` are the file names a
 * search-path lookup accepts, in the order the system itself tries them.
 */
export function managedCodexLayout(os: HostOs) {
  const windows = os === "win32";
  const modules = windows ? ["node_modules"] : ["lib", "node_modules"];
  return {
    bin: windows ? [] : ["bin"],
    executable: windows ? ["codex.cmd"] : ["bin", "codex"],
    packageJson: [...modules, "@openai", "codex", "package.json"],
    commands: windows ? ["codex.exe", "codex.cmd"] : ["codex"],
  };
}

/** Whether `path` lies strictly inside `parent`, in `os`'s path syntax. */
export function containedIn(os: HostOs, parent: string, path: string): boolean {
  const flavor = os === "win32" ? win32 : posix;
  const rest = flavor.relative(parent, path);
  return (
    rest !== "" && rest !== ".." && !rest.startsWith(`..${flavor.sep}`) && !flavor.isAbsolute(rest)
  );
}

/**
 * The search path in `env`. Windows names variables case-insensitively, so a copied environment
 * may spell it `Path`; every other spelling is dropped so only the returned one is inherited.
 */
function searchPath(os: HostOs, env: NodeJS.ProcessEnv) {
  if (os !== "win32") return { rest: { ...env }, value: env.PATH ?? "" };
  const keys = Object.keys(env).filter((key) => key.toUpperCase() === "PATH");
  const key = keys.includes("PATH") ? "PATH" : keys.at(-1);
  return {
    rest: Object.fromEntries(Object.entries(env).filter(([name]) => !keys.includes(name))),
    value: (key === undefined ? undefined : env[key]) ?? "",
  };
}

/** Private provider policy. Browser callers cannot select a package, command or location. */
export function createCodexProvider(
  env: NodeJS.ProcessEnv,
  options: { spawn?: typeof spawnOwnedProcess; installMs?: number } = {},
) {
  const processes = new Set<OwnedProcess>();
  const stagingPaths = new Set<string>();
  const spawn: typeof spawnOwnedProcess = async (...args) => {
    const child = await (options.spawn ?? spawnOwnedProcess)(...args);
    processes.add(child);
    return child;
  };
  const release = async (child: OwnedProcess) => {
    await child.stop(1_000);
    processes.delete(child);
  };
  const cleanup = async () => {
    for (const child of processes) {
      await child.stop(0);
      processes.delete(child);
    }
    for (const path of stagingPaths) {
      await rm(path, { recursive: true, force: true });
      stagingPaths.delete(path);
    }
  };
  const directory = managedCodexDirectory(env);
  const os = hostPlatform().os;
  const layout = managedCodexLayout(os);
  const binDirectory = join(directory, ...layout.bin);
  /** The pinned package's executable inside `root`, or null when the layout there is not valid. */
  const verifiedExecutable = async (root: string, version = MANAGED_CODEX_VERSION) => {
    const manifest = join(root, ...layout.packageJson);
    const resolved = await realpath(root);
    // Verify the directory chain and read the manifest through a single no-follow handle.
    const snapshot = await installationSnapshot(manifest);
    if (!snapshot) return null;
    const pkg = JSON.parse(snapshot.text);
    if (pkg.name !== "@openai/codex" || pkg.version !== version) return null;
    const file = join(root, ...layout.executable);
    const target = await realpath(file);
    if (!containedIn(os, resolved, target) || !(await stat(target)).isFile()) return null;
    await access(file, constants.X_OK);
    return file;
  };
  const validManaged = async () => {
    try {
      await verifyPrivatePath(directory, true);
      return (await verifiedExecutable(directory)) !== null;
    } catch {
      return false;
    }
  };
  const environment = async (): Promise<NodeJS.ProcessEnv> => {
    const { rest, value } = searchPath(os, env);
    const PATH = value
      .split(delimiter)
      .filter((path) => path !== binDirectory)
      .join(delimiter);
    if (!(await validManaged())) return { ...rest, PATH };
    return { ...rest, PATH: [binDirectory, PATH].join(delimiter) };
  };
  const executable = async (): Promise<{ file: string; env: NodeJS.ProcessEnv }> => {
    const current = await environment();
    for (const path of (current.PATH ?? "").split(delimiter).filter((path) => isAbsolute(path))) {
      for (const name of layout.commands) {
        const file = join(path, name);
        try {
          if ((await stat(file)).isFile()) {
            await access(file, constants.X_OK);
            return { file, env: current };
          }
        } catch {}
      }
    }
    throw new CodexSetupError("missing");
  };
  const install = async (signal: AbortSignal) => {
    await cleanup();
    signal.throwIfAborted();
    if (hostPlatform().isSuperuser()) throw new CodexSetupError("install");
    if (await validManaged()) return;
    const parent = join(directory, "..");
    // Check each private managed component; never redirect installation through a symlink.
    const chain = code60DataChain(env, "providers", "codex");
    let path = chain.anchor;
    for (const component of chain.components) {
      path = join(path, component);
      await privateDirectory(path);
      const info = await lstat(path);
      if (
        !info.isDirectory() ||
        info.isSymbolicLink() ||
        !hostPlatform().ownedByCurrentUser(path, info)
      )
        throw new CodexSetupError("install");
    }
    await verifyPrivatePath(parent, true);
    try {
      await lstat(directory);
      throw new CodexSetupError("install");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const staging = await mkdtemp(join(parent, ".install-"));
    stagingPaths.add(staging);
    let child: OwnedProcess | undefined;
    const timeout = AbortSignal.timeout(options.installMs ?? 10 * 60_000);
    const combined = AbortSignal.any([signal, timeout]);
    let interrupt: (() => void) | undefined;
    const interrupted = new Promise<never>((_, reject) => {
      interrupt = () => reject(new CodexSetupError(timeout.aborted ? "timeout" : "install"));
    });
    let outcome: Error | undefined;
    let clean = true;
    try {
      child = await spawn(
        [
          "npm",
          "install",
          "--global",
          "--prefix",
          staging,
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
          "--registry",
          "https://registry.npmjs.org",
          `@openai/codex@${MANAGED_CODEX_VERSION}`,
        ],
        staging,
        {
          ...Object.fromEntries(Object.entries(env).filter(([key]) => !/^npm_config_/i.test(key))),
          NPM_CONFIG_USERCONFIG: join(staging, ".npmrc-user"),
          NPM_CONFIG_GLOBALCONFIG: join(staging, ".npmrc-global"),
        },
      );
      child.stdout.resume();
      child.stderr.resume();
      const stop = interrupt as () => void;
      combined.addEventListener("abort", stop, { once: true });
      if (combined.aborted) stop();
      const result = await Promise.race([child.exited, interrupted]);
      combined.throwIfAborted();
      if (result.code !== 0) throw new CodexSetupError("install");
      try {
        await release(child);
        child = undefined;
      } catch {
        throw new CodexSetupError("cleanup");
      }
      combined.throwIfAborted();
      // Verify staged layout before publishing; never overwrite a pre-existing installation.
      if ((await verifiedExecutable(staging)) === null) throw new CodexSetupError("install");
      combined.throwIfAborted();
      try {
        await rename(staging, directory);
      } catch (error) {
        if (!(await validManaged())) throw error;
      }
    } catch (error) {
      outcome = error instanceof CodexSetupError ? error : new CodexSetupError("install");
    } finally {
      if (interrupt) combined.removeEventListener("abort", interrupt);
      if (child) {
        try {
          await release(child);
        } catch {
          clean = false;
          outcome = new CodexSetupError("cleanup");
        }
      }
      if (clean) {
        try {
          await rm(staging, { recursive: true, force: true });
          stagingPaths.delete(staging);
        } catch {
          outcome = new CodexSetupError("cleanup");
        }
      }
    }
    if (outcome) throw outcome;
  };
  const login = async (signal: AbortSignal, challenge: (value: CodexChallenge) => void) => {
    await cleanup();
    signal.throwIfAborted();
    const current = await executable();
    await loginCodex(current.file, userHome(env), current.env, signal, challenge, {
      spawn,
      release,
    });
  };
  const upgrade = async (signal: AbortSignal) => {
    if (env.CODEX_PATH) return false;
    if (await validManaged()) return true;
    const managed = await hasEarlierRelease(
      env,
      "codex",
      MANAGED_CODEX_VERSION,
      async (root, version) => (await verifiedExecutable(root, version)) !== null,
    );
    if (managed) await install(signal);
    return managed;
  };
  return { environment, install, login, cleanup, executable, upgrade, supported: !env.CODEX_PATH };
}
