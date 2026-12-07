import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { managementRequest, startGateway } from "./server.js";

const onWindows = process.platform === "win32";
/**
 * Where the second case keeps its state: `/tmp` on POSIX, so that a socket file inside stays
 * within the length a socket address allows. Windows has no `/tmp` and names its liveness
 * endpoint as a pipe, so the run's own temporary folder serves there.
 */
const shortTemporaryRoot = onWindows ? tmpdir() : "/tmp";

it("replaces dead-owner connection metadata after a crash and preserves a live or unverifiable owner", async () => {
  const directory = await mkdtemp(join(tmpdir(), "code60-connection-recovery-"));
  const env = {
    ...process.env,
    HOME: directory,
    XDG_CONFIG_HOME: join(directory, "config"),
    XDG_STATE_HOME: join(directory, "state"),
  };
  const root = join(directory, "state/code60/gateway");
  const path = join(root, "connection.json");
  const assets = join(directory, "assets");
  await mkdir(root, { recursive: true, mode: 0o700 });
  await mkdir(assets);
  await writeFile(join(assets, "index.html"), "<!doctype html>");
  let gateway: Awaited<ReturnType<typeof startGateway>> | undefined;
  try {
    const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    await once(child, "exit");
    const stale = {
      version: 1,
      origin: "http://127.0.0.1:43160",
      token: "a".repeat(64),
      pid: child.pid,
    };
    await writeFile(path, JSON.stringify(stale), { mode: 0o600 });
    gateway = await startGateway({ env, assets });
    const current = JSON.parse(await readFile(path, "utf8"));
    expect(current).toMatchObject({ pid: process.pid, origin: gateway.origin });
    expect(current.token).not.toBe(stale.token);
    await gateway.stop();
    gateway = undefined;
    const live = JSON.stringify({ ...stale, pid: process.pid });
    await writeFile(path, live, { mode: 0o600 });
    await expect(startGateway({ env, assets })).rejects.toThrow("ownership could not be verified");
    expect(await readFile(path, "utf8")).toBe(live);
    const invalid = JSON.stringify({ ...stale, origin: "http://192.168.0.16:43160" });
    await writeFile(path, invalid, { mode: 0o600 });
    await expect(startGateway({ env, assets })).rejects.toThrow("connection is invalid");
    expect(await readFile(path, "utf8")).toBe(invalid);
  } finally {
    await gateway?.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

it("recovers gateway, scheduler, and subsystem locks after a wedged legacy self-PID container crash and via ECONNREFUSED dead sockets", async () => {
  const directory = await realpath(await mkdtemp(join(shortTemporaryRoot, "c60-gw-")));
  const env = {
    ...process.env,
    HOME: directory,
    SHELL: "/bin/sh",
    XDG_DATA_HOME: join(directory, "d"),
    XDG_CONFIG_HOME: join(directory, "c"),
    XDG_STATE_HOME: join(directory, "s"),
  };
  const stateRoot = join(directory, "s/code60");
  const assets = join(directory, "assets");
  await mkdir(assets, { recursive: true });
  await writeFile(join(assets, "index.html"), "<!doctype html>");

  // Plant legacy 1.0.0-alpha.2 wedged self-PID locks across all 7 subsystem roots + connection.json.
  const past = new Date(Date.now() - 3_600_000);
  const lockedRoots = [
    "gateway",
    "automations",
    "relay",
    "workflows",
    "custom-agents",
    "mcp-configuration",
    "mcp-runtime",
  ];
  await mkdir(stateRoot, { recursive: true, mode: 0o700 });
  for (const name of lockedRoots) {
    const lockDir = join(stateRoot, name, ".writer");
    await mkdir(lockDir, { recursive: true, mode: 0o700 });
    const ownerFile = join(lockDir, `owner-${process.pid}-${randomUUID()}`);
    await writeFile(ownerFile, "", { mode: 0o600 });
    await utimes(ownerFile, past, past);
  }
  const connectionPath = join(stateRoot, "gateway", "connection.json");
  await writeFile(
    connectionPath,
    JSON.stringify({
      version: 1,
      origin: "http://127.0.0.1:6060",
      token: "b".repeat(64),
      pid: process.pid,
    }),
    { mode: 0o600 },
  );
  await utimes(connectionPath, past, past);

  let gateway: Awaited<ReturnType<typeof startGateway>> | undefined;
  let holder: ReturnType<typeof spawn> | undefined;
  try {
    gateway = await startGateway({ env, assets });
    const status = await managementRequest(env, "status");
    expect(status.schedulerError).toBeNull();
    expect(status.database).toEqual({ state: "ready" });
    expect((await fetch(`${gateway.origin}/api/connection`)).status).toBe(200);
    await gateway.stop();
    gateway = undefined;

    // Now test a structured connection.json backed by a live vs SIGKILL-dead Unix socket
    // with pid === process.pid (simulating cross-container PID collision).
    const liveDir = join(stateRoot, ".live");
    await mkdir(liveDir, { recursive: true, mode: 0o700 });
    const socketName = `${randomBytes(8).toString("hex")}.sock`;
    // The owner record keeps the same name either way; on Windows it names a pipe, not a file.
    const socketPath = onWindows
      ? `\\\\.\\pipe\\code60-live-${socketName}`
      : join(liveDir, socketName);
    holder = spawn(
      process.execPath,
      [
        "-e",
        `const net = require("node:net"); const fs = require("node:fs");
         const server = net.createServer((s) => s.end());
         server.listen(${JSON.stringify(socketPath)}, () => {
           if (${JSON.stringify(!onWindows)}) fs.chmodSync(${JSON.stringify(socketPath)}, 0o600);
           process.stdout.write("READY\\n");
         });
         setInterval(() => {}, 60_000);`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    await new Promise<void>((resolve, reject) => {
      holder?.once("error", reject);
      holder?.once("exit", (code) => reject(new Error(`Holder exited early (${code})`)));
      holder?.stdout?.on("data", (chunk) => {
        if (String(chunk).includes("READY")) resolve();
      });
    });

    const structuredConnection = {
      version: 1,
      origin: "http://127.0.0.1:43160",
      token: "c".repeat(64),
      pid: process.pid,
      owner: {
        v: 1 as const,
        pid: process.pid,
        instance: randomUUID(),
        socket: socketName,
        // A killed owner's pipe leaves nothing behind to refuse a connection, so Windows records
        // when the owner was created instead: a stamp this process does not have proves that
        // its process ID belongs to someone else now.
        ...(onWindows ? { created: "1" } : {}),
      },
    };
    await writeFile(connectionPath, JSON.stringify(structuredConnection), { mode: 0o600 });

    // Live socket owner must block startup even though pid === process.pid.
    await expect(startGateway({ env, assets })).rejects.toThrow("ownership could not be verified");

    // SIGKILL the holder -> ECONNREFUSED -> dead socket remains on disk even after an interrupted
    // startup attempt, so a follow-up startup still recovers cleanly.
    holder.kill("SIGKILL");
    await once(holder, "exit");
    holder = undefined;

    // Plant a matching crashed gateway writer pointing to the same dead socket, then verify
    // reclaiming the writer preserves the dead socket on disk for connection.json recovery.
    const gwWriterDir = join(stateRoot, "gateway", ".writer");
    await mkdir(gwWriterDir, { recursive: true, mode: 0o700 });
    await writeFile(
      join(gwWriterDir, `owner-${process.pid}-${randomUUID()}`),
      `${JSON.stringify(structuredConnection.owner)}\n`,
      { mode: 0o600 },
    );
    gateway = await startGateway({ env, assets });
    expect((await managementRequest(env, "status")).database).toEqual({ state: "ready" });
  } finally {
    if (holder && holder.exitCode === null && holder.signalCode === null) holder.kill("SIGKILL");
    await gateway?.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
