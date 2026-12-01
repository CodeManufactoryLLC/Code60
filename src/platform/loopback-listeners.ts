import { readdir, readFile, readlink } from "node:fs/promises";

/** Loopback address that reaches a listening port. */
export type LoopbackHost = "127.0.0.1" | "::1";

const IPV4_REACHABLE = new Set(["0100007F", "00000000"]);
const IPV6_ANY = new Set(["00000000000000000000000000000000", "0000000000000000FFFF00000100007F"]);
const IPV6_LOOPBACK = "00000000000000000000000001000000";

/**
 * Pure parser for Linux `/proc/net/tcp{,6}`: LISTEN sockets reachable through container
 * loopback (127.0.0.1, or ::1 for IPv6-only listeners such as a default Vite server),
 * minus sockets whose inode belongs to `ownInodes`.
 */
export function parseProcNetTcp(
  text: string,
  version: 4 | 6,
  ownInodes: ReadonlySet<string> = new Set(),
): { port: number; host: LoopbackHost }[] {
  const found = new Map<number, LoopbackHost>();
  for (const line of text.split("\n").slice(1)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 10 || fields[3] !== "0A") continue;
    const [rawAddress, hexPort] = (fields[1] ?? "").split(":");
    const address = rawAddress?.toUpperCase();
    if (!address || !hexPort || ownInodes.has(fields[9] ?? "")) continue;
    let host: LoopbackHost;
    if (version === 4 ? IPV4_REACHABLE.has(address) : IPV6_ANY.has(address)) host = "127.0.0.1";
    else if (version === 6 && address === IPV6_LOOPBACK) host = "::1";
    else continue;
    const port = Number.parseInt(hexPort, 16);
    if (Number.isInteger(port) && found.get(port) !== "127.0.0.1") found.set(port, host);
  }
  return [...found].map(([port, host]) => ({ port, host })).sort((a, b) => a.port - b.port);
}

async function ownSocketInodes(): Promise<Set<string>> {
  const inodes = new Set<string>();
  for (const name of await readdir("/proc/self/fd")) {
    try {
      const match = /^socket:\[(\d+)\]$/.exec(await readlink(`/proc/self/fd/${name}`));
      if (match?.[1]) inodes.add(match[1]);
    } catch {
      // The descriptor closed while scanning.
    }
  }
  return inodes;
}

/** Linux only: it reads procfs. Any other host reports no listeners. */
export async function listLoopbackListeners(): Promise<{ port: number; host: LoopbackHost }[]> {
  try {
    const [v4, v6, own] = await Promise.all([
      readFile("/proc/net/tcp", "utf8"),
      readFile("/proc/net/tcp6", "utf8").catch(() => ""),
      ownSocketInodes(),
    ]);
    const merged = new Map<number, LoopbackHost>();
    for (const entry of [...parseProcNetTcp(v4, 4, own), ...parseProcNetTcp(v6, 6, own)])
      if (merged.get(entry.port) !== "127.0.0.1") merged.set(entry.port, entry.host);
    return [...merged].map(([port, host]) => ({ port, host }));
  } catch {
    return [];
  }
}
