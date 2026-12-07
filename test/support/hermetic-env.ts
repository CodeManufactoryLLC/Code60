import { constants } from "node:fs";
import {
  access,
  copyFile,
  link,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, extname, join } from "node:path";

const onWindows = process.platform === "win32";
const WINDOWS_EXTENSIONS = [".COM", ".EXE", ".BAT", ".CMD"];

/**
 * File names a command may have in one directory. POSIX runs the bare name; Windows runs only a
 * name with one of the executable extensions, so a bare name stands for each of them in turn.
 */
function commandNames(name: string) {
  if (!onWindows) return [name];
  return WINDOWS_EXTENSIONS.includes(extname(name).toUpperCase())
    ? [name]
    : WINDOWS_EXTENSIONS.map((extension) => `${name}${extension.toLowerCase()}`);
}

/** The system directories every hermetic PATH ends with. */
export function hermeticSystemDirectories(): string[] {
  if (!onWindows) return ["/usr/bin", "/bin"];
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows";
  return [join(systemRoot, "System32"), systemRoot];
}

/** Resolve a runnable host tool like a shell would: skip directories and non-executable files. */
export async function findHostTool(name: string, searchPath = process.env.PATH ?? "") {
  for (const directory of searchPath.split(delimiter)) {
    for (const candidate of commandNames(name)) {
      const found = await realpath(join(directory || ".", candidate)).catch(() => null);
      if (!found || !(await stat(found).catch(() => null))?.isFile()) continue;
      if (
        await access(found, constants.X_OK).then(
          () => true,
          () => false,
        )
      )
        return found;
    }
  }
  throw new Error(
    `Hermetic test environment needs "${name}" on PATH but found no runnable one; install it or drop it from tools.`,
  );
}

/**
 * Put a host tool in the private tool directory. POSIX links it. On Windows a program is linked
 * under its own file name (a hard link or a copy where the account may not create symbolic
 * links), and a command script gets a script that calls the real one, because a linked script
 * would look for its neighbours beside the link.
 */
async function provideTool(toolBin: string, name: string, path: string) {
  if (!onWindows) return symlink(path, join(toolBin, name));
  if (/\.(?:bat|cmd)$/i.test(path))
    return writeFile(join(toolBin, `${name}.cmd`), `@echo off\r\n"${path}" %*\r\n`);
  const target = join(toolBin, basename(path));
  await symlink(path, target, "file")
    .catch(() => link(path, target))
    .catch(() => copyFile(path, target));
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
 * fails here with a clear message instead of deep inside the test. On Windows the environment
 * also names the private profile directories and the few system variables a process needs there.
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
  const profile: Record<string, string> = onWindows
    ? {
        USERPROFILE: home,
        APPDATA: join(home, "AppData", "Roaming"),
        LOCALAPPDATA: join(home, "AppData", "Local"),
        TEMP: directories.TMPDIR,
        TMP: directories.TMPDIR,
      }
    : {};
  for (const directory of [toolBin, ...Object.values(directories), ...Object.values(profile)])
    await mkdir(directory, { recursive: true });
  for (const [name, path] of resolved) await provideTool(toolBin, name, path);
  const system: Record<string, string> = {};
  if (onWindows)
    for (const name of ["SystemRoot", "SystemDrive", "ComSpec", "PATHEXT"]) {
      const value = process.env[name];
      if (value) system[name] = value;
    }
  return {
    home,
    env: {
      HOME: home,
      SHELL: "/bin/bash",
      ...directories,
      ...profile,
      ...system,
      PATH: [join(home, ".local/bin"), toolBin, ...hermeticSystemDirectories()].join(delimiter),
    },
    cleanup: () => rm(home, { recursive: true, force: true }),
  };
}
