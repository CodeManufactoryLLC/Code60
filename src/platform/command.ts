import { open, stat } from "node:fs/promises";
import { dirname, join, win32 } from "node:path";
import { isHostOs } from "./host.js";

// Search-path entries follow Windows rules (`;`, drive letters), while the files found are read
// with the running system's path functions, which on Windows are the same ones.

export interface ExecutableCommand {
  file: string;
  args: string[];
}

/** Extensions Windows tries for a bare program name when PATHEXT says nothing usable. */
const DEFAULT_PATHEXT = [".COM", ".EXE", ".BAT", ".CMD"];
/** The largest npm command shim read; real ones are a few hundred bytes. */
const MAX_SHIM_BYTES = 16 * 1024;
/**
 * The line npm's command shims end with: run `_prog` (node) on a script beside the shim, passing
 * every argument on. Both the current and the older cmd-shim layouts end this way.
 */
const NPM_SHIM_TARGET = /"%_prog%"\s+"%dp0%\\([^"%]+\.[cm]?js)"\s+%\*\s*$/im;
/**
 * The `npm.cmd` and `npx.cmd` that ship with Node.js itself, which set the script beside them and
 * end by running it: `"%NODE_EXE%" "%NPM_CLI_JS%" %*`. Only the bundled npm's own scripts are
 * accepted. (They prefer an npm installed into the global prefix when there is one; this runs the
 * bundled one, which is what a fresh Node.js installation has.)
 */
const NODE_NPM_SHIM =
  /^SET "(NP[MX])_CLI_JS=%~dp0\\(node_modules\\npm\\bin\\np[mx]-cli\.js)"\s*$[\s\S]*^"%NODE_EXE%"\s+"%\1_CLI_JS%"\s+%\*\s*$/im;

/**
 * An environment variable by its Windows name, which is case-insensitive. When an object holds
 * more than one spelling, as `{ ...process.env, Path }` does, the one set last is the override.
 */
function windowsVariable(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(env).findLast((candidate) => candidate.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

const isFile = (path: string) =>
  stat(path).then(
    (info) => info.isFile(),
    () => false,
  );

/**
 * The program a bare Windows name means: the first PATH directory and PATHEXT match. Discovery
 * uses it too, so `claude` finds `claude.exe` the way running it would.
 */
export async function searchWindowsPath(
  name: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const extensions = (windowsVariable(env, "PATHEXT") ?? "")
    .split(";")
    .map((extension) => extension.trim())
    .filter((extension) => /^\.[A-Za-z0-9]+$/.test(extension));
  const tries = win32.extname(name) ? [""] : extensions.length ? extensions : DEFAULT_PATHEXT;
  for (const directory of (windowsVariable(env, "PATH") ?? "").split(";")) {
    if (!directory || !win32.isAbsolute(directory)) continue;
    for (const extension of tries) {
      const candidate = join(directory, `${name}${extension}`);
      if (await isFile(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Windows runs a `.cmd` or `.bat` file only through `cmd.exe`, which parses its arguments as a
 * command line of its own and cannot be quoted safely. An npm command shim is a fixed wrapper
 * around `node <script>`, so its script runs on this process's Node directly. Any other batch
 * file is refused.
 */
/** A shim's text, read through one handle and never past the size bound. */
async function readShim(path: string): Promise<string> {
  const file = await open(path, "r");
  try {
    const bytes = Buffer.alloc(MAX_SHIM_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > MAX_SHIM_BYTES) throw new Error(`Refusing to run the batch file ${path}`);
    return bytes.subarray(0, length).toString("utf8");
  } finally {
    await file.close();
  }
}

async function unwrapBatchFile(path: string, args: string[]): Promise<ExecutableCommand> {
  const text = await readShim(path);
  const target = NPM_SHIM_TARGET.exec(text)?.[1] ?? NODE_NPM_SHIM.exec(text)?.[2];
  if (!target || target.split(/[\\/]/).includes(".."))
    throw new Error(`Refusing to run the batch file ${path}; only npm command shims are run`);
  const script = join(dirname(path), ...target.split("\\"));
  if (!(await isFile(script)))
    throw new Error(`The npm command shim ${path} names a missing script`);
  return { file: process.execPath, args: [script, ...args] };
}

/**
 * Turns a command into an executable and an argument array, so nothing is ever parsed by a
 * shell. On POSIX the command is used as it is. On Windows a bare name is looked up on PATH with
 * PATHEXT, as Windows itself would, and an npm command shim runs its script on Node.
 */
export async function resolveCommand(
  command: readonly [string, ...string[]],
  env: NodeJS.ProcessEnv = process.env,
  os: string = process.platform,
): Promise<ExecutableCommand> {
  if (!isHostOs(os)) throw new Error("Code60 supports macOS, Linux and Windows only");
  const [file, ...args] = command;
  if (os !== "win32") return { file, args };
  const bare = !file.includes("\\") && !file.includes("/");
  const program = bare ? await searchWindowsPath(file, env) : file;
  if (!program) throw new Error(`could not find '${file}' on PATH`);
  return /\.(?:cmd|bat)$/i.test(program) ? unwrapBatchFile(program, args) : { file: program, args };
}
