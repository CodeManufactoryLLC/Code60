import { join } from "node:path";
import { code60Paths } from "./code60-paths.js";
import { type LockOwnerRecord, parseLockOwnerRecord, readPrivateJson } from "./private-state.js";

/** What a running backend records about itself in its private state directory. */
export interface BackendConnection {
  version: number;
  origin: string;
  token: string;
  pid: number;
  owner?: LockOwnerRecord;
}

const fileCode = (error: unknown) => (error as NodeJS.ErrnoException)?.code;

/**
 * Reads the private connection record of the running backend (SEC-1.2.6). A missing record keeps
 * its `ENOENT` code, so a caller can tell "no backend" from "unsafe or invalid record".
 */
export async function readBackendConnection(
  env: Readonly<NodeJS.ProcessEnv>,
  version: number,
): Promise<BackendConnection> {
  const path = join(code60Paths(env).gateway, "connection.json");
  const value = (await readPrivateJson(path, 4096).catch((error: unknown) => {
    if (fileCode(error) === "ENOENT") throw error;
    throw Error(
      "Backend connection metadata is unavailable or invalid. Existing state was preserved.",
    );
  })) as BackendConnection;
  if (
    !value ||
    typeof value !== "object" ||
    value.version !== version ||
    !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(value.origin) ||
    !/^[a-f0-9]{64}$/.test(value.token) ||
    !Number.isSafeInteger(value.pid) ||
    value.pid <= 0
  )
    throw new Error("Backend connection is invalid. Restart Code60.");
  if (value.owner !== undefined) {
    try {
      parseLockOwnerRecord(value.owner, value.pid);
    } catch {
      throw new Error("Backend connection is invalid. Restart Code60.");
    }
  }
  return value;
}

/**
 * Sends one private management request to the running backend over loopback, authenticated by the
 * token in its connection record. Browsers never hold that token.
 */
export async function requestBackendManagement(
  env: Readonly<NodeJS.ProcessEnv>,
  version: number,
  action: string,
  options: { body?: unknown; timeoutMs?: number } = {},
): Promise<Record<string, unknown>> {
  if (!/^[a-z][a-z-]{0,40}$/.test(action)) throw new Error("Unknown management operation.");
  const connection = await readBackendConnection(env, version);
  const sendsBody = "body" in options;
  const response = await fetch(`${connection.origin}/management/${action}`, {
    method: "POST",
    redirect: "error",
    headers: {
      "X-Code60-Management": connection.token,
      ...(sendsBody ? { "Content-Type": "application/json" } : {}),
    },
    ...(sendsBody ? { body: JSON.stringify(options.body ?? null) } : {}),
    signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
  });
  const result = (await response.json()) as Record<string, unknown>;
  if (!response.ok)
    throw new Error(typeof result.error === "string" ? result.error : "Backend operation failed.");
  return result;
}
