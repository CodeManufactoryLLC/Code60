import { execFile } from "node:child_process";

/**
 * Open and Open with: a file or folder opened in a program installed on this computer. The
 * program list comes from each operating system's own record of installed programs, and every
 * program runs from a fixed executable with an argument array, never from a shell string.
 */

/** A program the operating system records as able to open a file or folder. */
export interface InstalledApp {
  /** Where the program is installed, which identifies it when it is chosen. */
  readonly id: string;
  /** Its name as the operating system shows it: untrusted display text. */
  readonly name: string;
}

/** The programs that can open one file or folder, and the one that opens it by default. */
export interface AppsForPath {
  readonly apps: readonly InstalledApp[];
  /** The id of the default program, which `apps` also holds; null when there is none. */
  readonly defaultApp: string | null;
}

/**
 * What came of Other...: a program the person picked, to be opened with `open`; or, where the
 * system's own Open With dialog both picks and opens (Windows), whether it did.
 */
export type OtherApp =
  | { readonly kind: "app"; readonly app: InstalledApp }
  | { readonly kind: "opened" }
  | { readonly kind: "cancelled" };

/** Open with, on an operating system that offers it. */
export interface OpenWithHost {
  /** The programs this system records for each path, in the order given. */
  apps(paths: readonly string[]): Promise<AppsForPath[]>;
  /** Opens `path` in the program whose id is `app`. Throws when it could not. */
  open(path: string, app: string): Promise<void>;
  /** Lets the person pick any program installed on this computer for `path`. */
  other(path: string): Promise<OtherApp>;
  /** Whether `other` works for a folder as well as a file. */
  readonly otherOpensFolders: boolean;
}

/** Runs a program with an argument array and resolves with what it printed. */
export type ProgramRunner = (
  file: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<string>;

/** At most this many programs are listed for one item. */
export const APP_LIMIT = 64;
const NAME_LIMIT = 120;
const ID_LIMIT = 4096;
/** How long the system may take to list programs or to start one. */
const LIST_MS = 15_000;
const OPEN_MS = 30_000;
/** How long a person may take to pick a program in the system's chooser. */
const CHOOSE_MS = 15 * 60_000;

/** A failure a person can read: the program's own complaint, without control characters. */
function runFailure(error: unknown, stderr: string | undefined): Error {
  const detail = (stderr ?? "")
    .replace(/\p{Cc}+/gu, " ")
    .trim()
    .slice(0, 300);
  return new Error(
    detail || (error instanceof Error ? error.message : "The program could not start"),
  );
}

/** The runner the real adapters use. */
const runProgram: ProgramRunner = (file, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { encoding: "utf8", timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => (error ? reject(runFailure(error, stderr)) : resolve(stdout)),
    );
  });

/** Display text from the system: one line, bounded, never empty. */
export function displayName(value: string, id: string): string {
  const clean = value
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, NAME_LIMIT)
    .trim();
  if (clean) return clean;
  const base = id.split(/[\\/]/).filter(Boolean).at(-1) ?? id;
  return base.replace(/\.(app|exe)$/i, "").slice(0, NAME_LIMIT) || "App";
}

const unreadable = () => new Error("The system returned an unreadable list of apps");

/**
 * Parses the program lists a system query printed: one entry per path asked about, each an
 * object of `apps` (id and name) and `defaultApp`. Anything else is refused. Duplicate programs
 * are listed once, a default the list lacks is added to it, and a list is cut at the limit.
 */
export function parseAppLists(output: string, count: number): AppsForPath[] {
  let value: unknown;
  try {
    value = JSON.parse(output);
  } catch {
    throw unreadable();
  }
  if (!Array.isArray(value) || value.length !== count) throw unreadable();
  return value.map((entry: unknown) => {
    const record = entry as { apps?: unknown; defaultApp?: unknown } | null;
    if (record === null || typeof record !== "object" || !Array.isArray(record.apps))
      throw unreadable();
    const fallback = record.defaultApp;
    if (fallback !== null && (typeof fallback !== "string" || !validId(fallback)))
      throw unreadable();
    const seen = new Set<string>();
    const apps: InstalledApp[] = [];
    for (const app of record.apps as unknown[]) {
      const { id, name } = (app ?? {}) as { id?: unknown; name?: unknown };
      if (typeof id !== "string" || typeof name !== "string" || !validId(id)) throw unreadable();
      if (seen.has(id) || apps.length >= APP_LIMIT) continue;
      seen.add(id);
      apps.push({ id, name: displayName(name, id) });
    }
    if (fallback !== null && !seen.has(fallback))
      apps.unshift({ id: fallback, name: displayName("", fallback) });
    return { apps, defaultApp: fallback };
  });
}

const validId = (id: string) => id.length > 0 && id.length <= ID_LIMIT && !/\p{Cc}/u.test(id);

/**
 * macOS: LaunchServices through NSWorkspace, asked by `osascript` in JavaScript for Automation.
 * `URLsForApplicationsToOpenURL` needs macOS 12; the backend runs on Node 24 (package.json
 * `engines`), whose macOS builds need 13.5 or later, so it is always there.
 * The script is fixed and each path is one of its arguments.
 */
const DARWIN_APPS = `ObjC.import("AppKit");
function run(argv) {
  var workspace = $.NSWorkspace.sharedWorkspace;
  var files = $.NSFileManager.defaultManager;
  return JSON.stringify(argv.map(function (path) {
    var url = $.NSURL.fileURLWithPath(path);
    var fallback = workspace.URLForApplicationToOpenURL(url);
    var list = workspace.URLsForApplicationsToOpenURL(url);
    var apps = [];
    for (var i = 0; i < list.count && apps.length < ${APP_LIMIT}; i++) {
      var app = list.objectAtIndex(i).path.js;
      apps.push({ id: app, name: files.displayNameAtPath(app).js });
    }
    return { apps: apps, defaultApp: fallback.isNil() ? null : fallback.path.js };
  }));
}`;

/** The system's own program chooser, which lists what LaunchServices knows is installed. */
const DARWIN_CHOOSE = `function run(argv) {
  var app = Application.currentApplication();
  app.includeStandardAdditions = true;
  app.activate();
  try {
    return app.chooseApplication({ withTitle: "Open With", withPrompt: argv[0], as: "alias" }).toString();
  } catch (error) {
    if (error.errorNumber === -128) return "";
    throw error;
  }
}`;

const OSASCRIPT = "/usr/bin/osascript";
const OPEN = "/usr/bin/open";

export function darwinOpenWith(run: ProgramRunner = runProgram): OpenWithHost {
  return {
    otherOpensFolders: true,
    async apps(paths) {
      if (paths.length === 0) return [];
      const output = await run(
        OSASCRIPT,
        ["-l", "JavaScript", "-e", DARWIN_APPS, ...paths],
        LIST_MS,
      );
      return parseAppLists(output, paths.length);
    },
    async open(path, app) {
      await run(OPEN, ["-a", app, path], OPEN_MS);
    },
    async other(path) {
      const name = path.split("/").filter(Boolean).at(-1) ?? path;
      const prompt = `Choose an app to open “${displayName(name, path)}”.`;
      const output = (
        await run(OSASCRIPT, ["-l", "JavaScript", "-e", DARWIN_CHOOSE, prompt], CHOOSE_MS)
      ).trim();
      if (!output) return { kind: "cancelled" };
      if (!validId(output) || !output.startsWith("/")) throw unreadable();
      const id = output.replace(/\/$/, "");
      return { kind: "app", app: { id, name: displayName("", id) } };
    },
  };
}

/** macOS: `open` hands the path to LaunchServices, which picks the default program. */
export const darwinOpenPath =
  (run: ProgramRunner = runProgram) =>
  async (path: string): Promise<void> => {
    await run(OPEN, [path], OPEN_MS);
  };

/** Linux: the desktop's own opener. There is no Open with there. */
export const linuxOpenPath =
  (run: ProgramRunner = runProgram) =>
  async (path: string): Promise<void> => {
    await run("xdg-open", [path], OPEN_MS);
  };

/**
 * Windows: the host helper asks the shell's association handlers (`SHAssocEnumHandlers`), opens
 * through them or `ShellExecuteEx`, and shows the system's own Open With dialog for Other....
 */
export type HelperRunner = (args: readonly string[], timeoutMs: number) => Promise<string>;

export function win32OpenWith(helper: HelperRunner): OpenWithHost {
  return {
    // The system's Open With dialog takes files only.
    otherOpensFolders: false,
    async apps(paths) {
      const lists: AppsForPath[] = [];
      for (const path of paths) {
        const output = await helper(["open-with-apps", path], LIST_MS);
        lists.push(...parseAppLists(`[${output}]`, 1));
      }
      return lists;
    },
    async open(path, app) {
      await helper(["open-with", path, app], OPEN_MS);
    },
    async other(path) {
      const output = (await helper(["open-with-other", path], CHOOSE_MS)).trim();
      if (output === '"opened"') return { kind: "opened" };
      if (output === '"cancelled"') return { kind: "cancelled" };
      throw unreadable();
    },
  };
}

export const win32OpenPath =
  (helper: HelperRunner) =>
  async (path: string): Promise<void> => {
    await helper(["open-default", path], OPEN_MS);
  };

/** What `stat` reports about an item that decides whether opening it runs it. */
export interface ItemEntry {
  readonly mode: number;
  isDirectory(): boolean;
}

const ANY_EXECUTE_BIT = 0o111;
const extension = (path: string) => /\.[^./\\]+$/.exec(path)?.[0].toLowerCase() ?? "";

/**
 * Types Windows runs, or hands to a script host or installer, when they are opened: programs,
 * command scripts, PowerShell, Windows Script Host, installers, HTML applications, shortcuts
 * and other launchers.
 */
export const WINDOWS_RUNNABLE = new Set([
  ".exe",
  ".com",
  ".scr",
  ".pif",
  ".bat",
  ".cmd",
  ".ps1",
  ".psm1",
  ".vbs",
  ".vbe",
  ".js",
  ".jse",
  ".wsf",
  ".wsh",
  ".msi",
  ".msp",
  ".mst",
  ".hta",
  ".cpl",
  ".msc",
  ".jar",
  ".lnk",
  ".url",
  ".reg",
  ".appref-ms",
  ".application",
  ".appx",
  ".msix",
  ".appinstaller",
  ".inf",
]);

/**
 * Types macOS runs when they are opened: applications and installers, and scripts Terminal
 * runs. Any file with an execute bit counts too.
 */
export const DARWIN_RUNNABLE = new Set([
  ".app",
  ".command",
  ".sh",
  ".tool",
  ".pkg",
  ".mpkg",
  ".terminal",
  ".workflow",
  ".action",
  ".jar",
  ".scpt",
  ".applescript",
  ".prefpane",
  ".mobileconfig",
]);

/** Linux: desktop launchers, AppImages and shell scripts, and any file with an execute bit. */
export const LINUX_RUNNABLE = new Set([".desktop", ".appimage", ".sh", ".run", ".jar"]);

/**
 * Whether opening the item in its default program runs it as a program. A folder counts only on
 * macOS, where a folder ending in `.app` (or another bundle type above) is an application.
 */
export function runsAsProgram(
  os: "darwin" | "linux" | "win32",
  path: string,
  entry: ItemEntry,
): boolean {
  const type = extension(path);
  if (os === "win32") return !entry.isDirectory() && WINDOWS_RUNNABLE.has(type);
  if (entry.isDirectory()) return os === "darwin" && DARWIN_RUNNABLE.has(type);
  const executable = (entry.mode & ANY_EXECUTE_BIT) !== 0;
  return executable || (os === "darwin" ? DARWIN_RUNNABLE : LINUX_RUNNABLE).has(type);
}
