import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { type HostPlatform, PRIVATE_DIRECTORY_MODE, PRIVATE_FILE_MODE } from "../platform/index.js";

/** The operating system's own login-item API, where it has one. */
interface NativeLoginItem {
  get(): boolean;
  set(enabled: boolean): void;
}

export interface AutostartPorts {
  host: HostPlatform;
  env: Readonly<NodeJS.ProcessEnv>;
  /** The command that starts Code60, as the login session will run it. */
  command: readonly [string, ...string[]];
  native: NativeLoginItem;
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

/** Whether Code60 starts when the user logs in. */
export async function startsAtLogin(ports: AutostartPorts): Promise<boolean> {
  const entry = ports.host.autostartEntry(ports.env, ports.command);
  if (!entry) return ports.native.get();
  try {
    return (await readFile(entry.path, "utf8")) === entry.contents;
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}

/**
 * Turns starting at login on or off. It is opt-in and happens only on the user's explicit choice
 * (SEC-1.2.7). Turning it off removes only an entry Code60 wrote: a file with other contents is
 * someone else's and is left alone.
 */
export async function setStartAtLogin(ports: AutostartPorts, enabled: boolean): Promise<void> {
  const entry = ports.host.autostartEntry(ports.env, ports.command);
  if (!entry) {
    ports.native.set(enabled);
    return;
  }
  if (enabled) {
    await mkdir(dirname(entry.path), { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
    await writeFile(entry.path, entry.contents, { mode: PRIVATE_FILE_MODE });
    return;
  }
  if (await startsAtLogin(ports)) await unlink(entry.path);
}
