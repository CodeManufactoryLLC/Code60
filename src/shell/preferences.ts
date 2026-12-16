import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import {
  atomicReplace,
  PRIVATE_FILE_MODE,
  privateDirectory,
  readPrivateJson,
  writePrivateFile,
} from "../platform/index.js";

// The shell's own preferences, chosen by the person in the shell's menu and nowhere else. The file
// sits in a private directory the shell owns; the backend, the browser, the environment and the
// command line never write or read it (SEC-4.4.2, SEC-4.4.4).

/** The format stamp of the preferences file (VER-4.1.1). */
export const SHELL_PREFERENCES_FORMAT = 1;
const FILE = "shell-preferences.json";
const MAXIMUM_BYTES = 4_096;

export interface ShellPreferences {
  /** Whether the shell looks for a newer release on its own (SEC-4.4.4). Off by default. */
  checkForUpdates: boolean;
}

const DEFAULT_SHELL_PREFERENCES: Readonly<ShellPreferences> = Object.freeze({
  checkForUpdates: false,
});

/** Reads saved preferences. Anything unreadable, unknown or malformed is the default: off. */
export function parseShellPreferences(value: unknown): ShellPreferences {
  if (typeof value !== "object" || value === null) return { ...DEFAULT_SHELL_PREFERENCES };
  const saved = value as Record<string, unknown>;
  if (saved.format !== SHELL_PREFERENCES_FORMAT) return { ...DEFAULT_SHELL_PREFERENCES };
  return { checkForUpdates: saved.checkForUpdates === true };
}

/**
 * The preferences saved in `directory`. A file that is missing, too large, or not private to
 * this user counts as the defaults, so nobody else can turn a preference on.
 */
export async function readShellPreferences(directory: string): Promise<ShellPreferences> {
  try {
    return parseShellPreferences(await readPrivateJson(join(directory, FILE), MAXIMUM_BYTES));
  } catch {
    return { ...DEFAULT_SHELL_PREFERENCES };
  }
}

/** Saves preferences in one step, in a file only this user can read or change. */
export async function writeShellPreferences(
  directory: string,
  preferences: ShellPreferences,
): Promise<void> {
  await privateDirectory(directory);
  const staged = join(directory, `.${randomUUID()}.tmp`);
  const text = `${JSON.stringify({
    format: SHELL_PREFERENCES_FORMAT,
    checkForUpdates: preferences.checkForUpdates,
  })}\n`;
  try {
    await writePrivateFile(staged, text, { mode: PRIVATE_FILE_MODE, flag: "wx" });
    await atomicReplace(staged, join(directory, FILE));
  } catch (error) {
    await rm(staged, { force: true }).catch(() => {});
    throw error;
  }
}
