import { constants } from "node:fs";
import { access, mkdir, mkdtemp, realpath, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Resolve a runnable host tool like a shell would: skip directories and non-executable files. */
export async function findHostTool(name: string, searchPath = process.env.PATH ?? "") {
  for (const directory of searchPath.split(":")) {
    const found = await realpath(join(directory || ".", name)).catch(() => null);
    if (!found || !(await stat(found).catch(() => null))?.isFile()) continue;
    if (
      await access(found, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return found;
  }
  throw new Error(
    `Hermetic test environment needs "${name}" on PATH but found no runnable one; install it or drop it from tools.`,
  );
}

export interface HermeticEnvironment {
  /** Real path of the private home directory. */
  home: string;
  /** Environment for spawned processes: private HOME, XDG_*, TMPDIR and a minimal PATH. */
  env: Record<string, string>;
  cleanup(): Promise<void>;
}

/**
 * A private HOME, XDG_* directories and PATH for a test, so it never reads or writes the
 * developer's real configuration or finds an unrelated command (such as a global code60) on PATH.
 * PATH holds only symlinks to the named host tools plus the system directories. A missing tool
 * fails here with a clear message instead of deep inside the test.
 */
export async function createHermeticEnvironment(
  options: { tools?: string[]; prefix?: string } = {},
): Promise<HermeticEnvironment> {
  const { tools = ["node"], prefix = "code60 hermetic " } = options;
  const resolved = await Promise.all(
    tools.map(async (name) => [name, await findHostTool(name)] as const),
  );
  const home = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  const toolBin = join(home, ".tool-bin");
  const directories = {
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local/share"),
    XDG_STATE_HOME: join(home, ".local/state"),
    XDG_CACHE_HOME: join(home, ".cache"),
    TMPDIR: join(home, "tmp"),
  };
  for (const directory of [toolBin, ...Object.values(directories)])
    await mkdir(directory, { recursive: true });
  for (const [name, path] of resolved) await symlink(path, join(toolBin, name));
  return {
    home,
    env: {
      HOME: home,
      SHELL: "/bin/bash",
      ...directories,
      PATH: `${join(home, ".local/bin")}:${toolBin}:/usr/bin:/bin`,
    },
    cleanup: () => rm(home, { recursive: true, force: true }),
  };
}
