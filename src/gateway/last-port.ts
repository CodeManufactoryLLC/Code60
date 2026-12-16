import { rm } from "node:fs/promises";
import { join } from "node:path";
import { LAST_PORT_FORMAT, lastPortFileSchema } from "../bridge/index.js";
import { fileCode, readPrivateJson, writePrivateJson } from "../platform/index.js";

const FILE_NAME = "last-port.json";
const FILE_BYTES = 256;

/** What the last start left behind: a port to try first, and how to replace the file. */
export interface LastPort {
  port: number | null;
  /** The file as read, for a compare-and-swap write; undefined when absent or unusable. */
  previous: unknown;
  /** The file exists but is not a readable owner-only file of this format; it is replaced. */
  unusable: boolean;
}

/**
 * The loopback port this backend listened on last time (SEC-1.1.1). An absent, damaged or
 * not owner-only file gives no port, so the backend binds an ephemeral one as before.
 */
export async function readLastPort(root: string): Promise<LastPort> {
  let value: unknown;
  try {
    value = await readPrivateJson(join(root, FILE_NAME), FILE_BYTES);
  } catch (error) {
    return { port: null, previous: undefined, unusable: fileCode(error) !== "ENOENT" };
  }
  const parsed = lastPortFileSchema.safeParse(value);
  if (!parsed.success) {
    // A newer Code60 may write another format: leave its file alone (VER-4.2.1).
    const format = (value as { format?: unknown } | null)?.format;
    const newer = typeof format === "number" && format > LAST_PORT_FORMAT;
    return { port: null, previous: newer ? value : undefined, unusable: !newer };
  }
  return { port: parsed.data.port, previous: parsed.data, unusable: false };
}

/** Records the port the backend now listens on, so the next start can offer the same origin. */
export async function saveLastPort(root: string, port: number, last: LastPort): Promise<void> {
  if (port === last.port || port < 1024) return;
  if (last.previous !== undefined && last.port === null) return;
  const path = join(root, FILE_NAME);
  if (last.unusable) await rm(path, { force: true });
  await writePrivateJson(
    path,
    lastPortFileSchema.parse({ format: LAST_PORT_FORMAT, port }),
    last.unusable ? undefined : last.previous,
    FILE_BYTES,
  );
}
