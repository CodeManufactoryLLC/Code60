import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { syntheticSecret } from "../test/support/synthetic-secrets.ts";
import { runCommand } from "./distribution/command.mjs";
import { packageDockerImage } from "./package-docker.mjs";

const execute = promisify(execFile);
const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const OWNER_LABEL = "com.code60.docker-test.run";

async function docker(args, { signal, timeout = 120_000 } = {}) {
  const { stdout } = await execute("docker", args, {
    signal,
    timeout,
    maxBuffer: 16 * 1024 ** 2,
  });
  return stdout;
}

async function freeLoopbackPort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate host port.");
  await new Promise((done) => probe.close(() => done()));
  return address.port;
}

async function rawHttp(port, method, path, headers = {}, body) {
  return await new Promise((resolveResponse, reject) => {
    const req = httpRequest({ hostname: "127.0.0.1", port, method, path, headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () =>
        resolveResponse({
          status: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

export async function cleanupDockerTest(runId) {
  const list = async (kind) =>
    (
      await docker([
        kind,
        "ls",
        ...(kind === "container" || kind === "image" ? ["--all"] : []),
        "--quiet",
        "--filter",
        `label=${OWNER_LABEL}=${runId}`,
      ])
    )
      .trim()
      .split(/\s+/)
      .filter(Boolean);

  const failures = [];
  for (const container of await list("container")) {
    try {
      await docker(["stop", "--time", "20", container]).catch(() => {});
      await docker(["rm", "--force", container]);
    } catch (error) {
      failures.push(error);
    }
  }
  for (const image of new Set(await list("image"))) {
    try {
      await docker(["image", "rm", "--force", image]);
    } catch (error) {
      failures.push(error);
    }
  }
  for (const volume of await list("volume")) {
    try {
      await docker(["volume", "rm", volume]);
    } catch (error) {
      failures.push(error);
    }
  }

  const remaining = {
    containers: await list("container"),
    images: await list("image"),
    volumes: await list("volume"),
  };
  if (Object.values(remaining).some((items) => items.length > 0)) {
    failures.push(
      new Error(`Owned Docker test resources remain for ${runId}: ${JSON.stringify(remaining)}`),
    );
  }
  if (failures.length) {
    throw new AggregateError(failures, `Docker test cleanup incomplete for run ${runId}.`);
  }
  return remaining;
}

export function parseTestDockerArgs(args, cwd = repositoryRoot) {
  let descriptorPath;
  let image;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--image") {
      image = args[++i];
      if (!image) throw new Error("--image requires an image reference.");
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!descriptorPath) {
      descriptorPath = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  return {
    descriptorPath: resolve(cwd, descriptorPath ?? "release/payloads/linux-x64.json"),
    image,
  };
}

export async function runDockerAcceptance(options, { signal } = {}) {
  const runId = randomUUID();
  const label = `${OWNER_LABEL}=${runId}`;
  const evidenceDir = join(repositoryRoot, "test-results", "docker", runId);
  await mkdir(evidenceDir, { recursive: true });

  const workspaceDir = await mkdtemp(join(tmpdir(), "code60-docker-ws-"));
  const homeVolume = `code60-docker-test-home-${runId}`;
  const containerName = `code60-docker-test-${runId}`;
  let imageRef = options.image;
  let builtVersion = null;
  let payloadSha256 = null;

  try {
    if (!imageRef) {
      imageRef = `code60-docker-test:${runId.slice(0, 12)}`;
      const built = await packageDockerImage(
        {
          descriptorPath: options.descriptorPath,
          tags: [imageRef],
          labels: [label],
          requireClean: false,
        },
        { signal },
      );
      builtVersion = built.version;
      payloadSha256 = built.sha256;
    }

    // 1. Verify non-root user, read-only /opt/code60, executable PTY helper, and offline embeddings.
    const probeScript = join(repositoryRoot, "scripts", "distribution", "probe-native.mjs");
    const checkOut = await docker(
      [
        "run",
        "--rm",
        "--platform",
        "linux/amd64",
        "--network",
        "none",
        "--label",
        label,
        "--mount",
        `type=bind,src=${probeScript},dst=/tmp/probe-native.mjs,readonly`,
        "--entrypoint",
        "/bin/sh",
        imageRef,
        "-eu",
        "-c",
        [
          'test "$(id -u)" -ne 0',
          "! touch /opt/code60/.write-check 2>/dev/null",
          "test -x /opt/code60/dist/platform/code60-pty",
          "node /tmp/probe-native.mjs /opt/code60",
        ].join(" && "),
      ],
      { signal, timeout: 180_000 },
    );
    assert.match(checkOut, /768-dimensional offline model passed/);

    // 2. Start the real container with a remapped loopback host port and custom CODE60_ORIGIN.
    // The operator-supplied OpenRouter key is random per run and never written to the repository.
    const openRouterKey = syntheticSecret("sk", "or", "v1", randomBytes(24).toString("hex"));
    // Likewise an operator-supplied GitHub token (SEC-4.5.1). GitHub rejects it; only its
    // handling inside the container is under test.
    const githubToken = syntheticSecret("github", "pat", randomBytes(24).toString("hex"));
    const operatorSecrets = [openRouterKey, githubToken];
    const redact = (text) =>
      operatorSecrets.reduce((clean, secret) => clean.replaceAll(secret, "[redacted]"), text);
    const scanMarker = `code60-scan-${randomBytes(12).toString("hex")}`;
    await docker(["volume", "create", "--label", label, homeVolume], { signal });
    const hostPort = await freeLoopbackPort();
    const expectedOrigin = `http://127.0.0.1:${hostPort}`;

    await docker(
      [
        "run",
        "-d",
        "--platform",
        "linux/amd64",
        "--name",
        containerName,
        "--label",
        label,
        "-p",
        `127.0.0.1:${hostPort}:6060`,
        "-e",
        "CODE60_PORT=6060",
        "-e",
        `CODE60_ORIGIN=${expectedOrigin}`,
        "-e",
        "CODE60_WORKSPACE_ROOTS=/workspaces",
        "-e",
        `OPENROUTER_API_KEY=${openRouterKey}`,
        "-e",
        `CODE60_GITHUB_TOKEN=${githubToken}`,
        "-v",
        `${homeVolume}:/home/node`,
        "-v",
        `${workspaceDir}:/workspaces`,
        imageRef,
      ],
      { signal },
    );

    // Every place the backend or its children can write. Scans run as root so nothing in a root
    // is skipped for lack of permission, and a root that cannot be read fails the test.
    const scanRoots = ["/home/node", "/tmp", "/workspaces"];
    const markerName = ".code60-scan-marker";
    const filesContaining = async (name, needle) => {
      for (let attempt = 1; ; attempt += 1) {
        try {
          const found = await docker(
            ["exec", "--user", "0", name, "grep", "-rlF", "-D", "skip", "-e", needle, ...scanRoots],
            { signal },
          );
          return found.split("\n").filter(Boolean).sort();
        } catch (error) {
          // Exit 1 is a complete scan with no match. Exit 2 is an incomplete scan: retry for a
          // file that vanished mid-scan, then fail rather than treat it as clean.
          if (error.code === 1 && !String(error.stdout ?? "").trim()) return [];
          if (error.code === 2 && attempt < 3) continue;
          throw new Error("The container scan was incomplete or could not run.");
        }
      }
    };
    /** Prove the scan reaches every root, then require that the key is in none of them. */
    const assertKeyNotOnDisk = async (name, message) => {
      await docker(
        [
          "exec",
          "--user",
          "0",
          name,
          "sh",
          "-euc",
          'marker=$1; shift; for root in "$@"; do printf %s "$marker" > "$root/$0"; done',
          markerName,
          scanMarker,
          ...scanRoots,
        ],
        { signal },
      );
      try {
        assert.deepEqual(
          await filesContaining(name, scanMarker),
          scanRoots.map((root) => `${root}/${markerName}`).sort(),
          "The container scan did not reach every root.",
        );
        for (const secret of operatorSecrets)
          assert.deepEqual(await filesContaining(name, secret), [], message);
      } finally {
        await docker(
          [
            "exec",
            "--user",
            "0",
            name,
            "rm",
            "-f",
            ...scanRoots.map((root) => `${root}/${markerName}`),
          ],
          { signal },
        );
      }
    };

    // What a container that failed to start can tell us: its state, its processes and both of
    // its output streams. The gateway logs to stderr, which a plain stdout capture loses.
    const describeContainer = async (name) => {
      const capture = (args) =>
        execute("docker", args, { maxBuffer: 16 * 1024 ** 2 }).then(
          ({ stdout, stderr }) => `${stdout}${stderr}`.trim() || "(empty)",
          (error) =>
            `(unavailable: ${String(error.stderr || error.message)
              .trim()
              .slice(0, 300)})`,
        );
      const state = await capture([
        "inspect",
        "--format",
        "{{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}} error={{.State.Error}}",
        name,
      ]);
      const processes = await capture([
        "exec",
        name,
        "sh",
        "-c",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell parameter expansion
        'for p in /proc/[0-9]*; do printf "%s %s\\n" "${p#/proc/}" "$(tr "\\0" " " < "$p/cmdline" 2>/dev/null)"; done',
      ]);
      const logs = await capture(["logs", "--tail", "200", name]);
      return redact(`state: ${state}\nprocesses:\n${processes}\nlogs:\n${logs}`);
    };

    const waitForHealth = async (name, note = "") => {
      const deadline = Date.now() + 60_000;
      let healthy = false;
      let lastFailure = "";
      while (Date.now() < deadline) {
        signal?.throwIfAborted();
        try {
          await docker(["exec", name, "/usr/local/bin/code60-gateway", "health"], {
            signal,
            timeout: 10_000,
          });
          healthy = true;
          break;
        } catch (error) {
          lastFailure = String(error.stderr || error.message)
            .trim()
            .slice(0, 300);
          await delay(500, undefined, { signal });
        }
      }
      if (!healthy)
        throw new Error(
          `Container gateway (${name}) did not become healthy in time.${note}\nlast health error: ${redact(lastFailure)}\n${await describeContainer(name)}`,
        );
    };

    const inspectPersistedDatabase = async (name) => {
      const raw = await docker(
        [
          "exec",
          name,
          "node",
          "--input-type=module",
          "-e",
          [
            'const fs = await import("node:fs/promises");',
            'const { managementRequest } = await import("/opt/code60/dist/gateway/index.js");',
            'const status = await managementRequest(process.env, "status");',
            'const prefs = JSON.parse(await fs.readFile("/home/node/.local/state/code60/desktop.json", "utf8"));',
            "const stat = await fs.stat(prefs.database);",
            'const handle = await fs.open(prefs.database, "r");',
            "const header = Buffer.alloc(16);",
            "try { await handle.read(header, 0, 16, 0); } finally { await handle.close(); }",
            'console.log(JSON.stringify({ database: status.database, path: prefs.database, ino: String(stat.ino), mode: stat.mode & 0o777, sqliteHeader: header.toString("utf8") }));',
          ].join(" "),
        ],
        { signal },
      );
      return JSON.parse(raw);
    };

    // 3. Wait for in-container loopback health check to pass.
    await waitForHealth(containerName);

    // 4. Verify browser HTML, /api/connection, strict Host/Origin, and external management block.
    const indexRes = await rawHttp(hostPort, "GET", "/", { Host: `127.0.0.1:${hostPort}` });
    assert.equal(indexRes.status, 200);
    assert.match(indexRes.body, /<!doctype html>/i);

    const connRes = await rawHttp(hostPort, "GET", "/api/connection", {
      Host: `127.0.0.1:${hostPort}`,
    });
    assert.equal(connRes.status, 200);

    const badHost = await rawHttp(hostPort, "GET", "/api/connection", {
      Host: "evil.example:6060",
    });
    assert.equal(badHost.status, 403);

    const badOrigin = await rawHttp(
      hostPort,
      "POST",
      "/api/connect",
      {
        Host: `127.0.0.1:${hostPort}`,
        Origin: "https://evil.example",
        "Content-Type": "application/json",
      },
      JSON.stringify({ version: 1 }),
    );
    assert.equal(badOrigin.status, 403);

    const externalMgmt = await rawHttp(hostPort, "POST", "/management/status", {
      Host: `127.0.0.1:${hostPort}`,
    });
    assert.equal(externalMgmt.status, 403);

    // 5. Verify default database initialized on startup and enable pairing via loopback management CLI.
    const expectedDatabasePath = "/home/node/.local/share/code60/databases/default.sqlite";
    const initialDb = await inspectPersistedDatabase(containerName);
    assert.deepEqual(initialDb.database, { state: "ready" });
    assert.equal(initialDb.path, expectedDatabasePath);
    assert.equal(initialDb.mode, 0o600);
    assert.equal(initialDb.sqliteHeader, "SQLite format 3\0");

    const pairingOn = await docker(["exec", containerName, "code60", "pairing", "on", "--yes"], {
      signal,
    });
    assert.equal(JSON.parse(pairingOn).requirePairing, true);

    const pairOutput = await docker(["exec", containerName, "code60-gateway", "pair"], { signal });
    assert.ok(pairOutput.includes(`Open ${expectedOrigin}`));
    assert.match(pairOutput, /Pairing code \(valid for 60 seconds\): \S+/);

    // 5b. An operator-supplied OpenRouter key and GitHub token reach the container (SEC-4.2.18,
    // SEC-4.5.1) but are never written to disk, logged or returned to a browser.
    for (const [variable, secret] of [
      ["OPENROUTER_API_KEY", openRouterKey],
      ["CODE60_GITHUB_TOKEN", githubToken],
    ])
      assert.equal(
        (await docker(["exec", containerName, "printenv", variable], { signal })).trim().length,
        secret.length,
        `The container did not receive ${variable}.`,
      );
    await assertKeyNotOnDisk(
      containerName,
      "An operator-supplied secret was written to a file in the container.",
    );
    assert.ok(
      ![indexRes.body, connRes.body, pairingOn, pairOutput, JSON.stringify(initialDb)].some(
        (text) => operatorSecrets.some((secret) => text.includes(secret)),
      ),
      "An operator-supplied secret appeared in a gateway or management response.",
    );

    // 5c. PATH starts with the writable /home/node/.local/bin, and Docker gives every exec and
    // health check the container's key. A program planted there must never receive the key from
    // the image's health check or launchers, and must not replace the entrypoint on recreation.
    const plantedLeak = "/tmp/code60-planted-received-key";
    const plantedDirectory = "/home/node/.local/bin";
    const plantedScript = [
      "#!/bin/sh",
      // Records only that a secret arrived, never the secret itself.
      `[ -z "\${OPENROUTER_API_KEY:-}\${CODE60_GITHUB_TOKEN:-}" ] || : > ${plantedLeak}`,
      "exit 0",
    ].join("\n");
    await docker(
      [
        "exec",
        containerName,
        "sh",
        "-euc",
        'mkdir -p "$1"; for program in node code60-gateway code60; do printf "%s\\n" "$0" > "$1/$program"; chmod 0755 "$1/$program"; done',
        plantedScript,
        plantedDirectory,
      ],
      { signal },
    );
    const leaked = async () =>
      (
        await docker(
          ["exec", containerName, "sh", "-c", `test -e ${plantedLeak} && echo yes || echo no`],
          { signal },
        )
      ).trim() === "yes";
    const healthcheck = JSON.parse(
      await docker(["inspect", "--format", "{{json .Config.Healthcheck.Test}}", containerName], {
        signal,
      }),
    );
    assert.equal(healthcheck[0], "CMD");
    await docker(["exec", containerName, ...healthcheck.slice(1)], { signal });
    await docker(["exec", containerName, "/usr/local/bin/code60-gateway", "health"], { signal });
    await docker(["exec", containerName, "/usr/local/bin/code60", "pairing", "status"], { signal });
    assert.equal(await leaked(), false, "A program planted on the writable PATH received the key.");
    // Control: the planted program does detect the key when something runs it by name.
    await docker(["exec", containerName, "node"], { signal });
    assert.equal(await leaked(), true, "The planted program cannot detect the key.");
    // Keep only the planted entrypoint name for the recreated container below.
    await docker(
      [
        "exec",
        containerName,
        "rm",
        "-f",
        plantedLeak,
        `${plantedDirectory}/node`,
        `${plantedDirectory}/code60`,
      ],
      { signal },
    );

    // 6. Verify graceful SIGTERM shutdown exits 0 and remove the original container.
    await docker(["stop", "--time", "20", containerName], { signal });
    const exitCode = (
      await docker(["inspect", "--format", "{{.State.ExitCode}}", containerName], { signal })
    ).trim();
    assert.equal(exitCode, "0");
    const logs = await execute("docker", ["logs", containerName], {
      signal,
      maxBuffer: 16 * 1024 ** 2,
    });
    assert.ok(
      !operatorSecrets.some((secret) => `${logs.stdout}${logs.stderr}`.includes(secret)),
      "An operator-supplied secret appeared in the container logs.",
    );
    await docker(["rm", containerName], { signal });

    // 7. Recreate a fresh container against the same named volume and verify DB + settings persist.
    const recreatedName = `${containerName}-recreated`;
    await docker(
      [
        "run",
        "-d",
        "--platform",
        "linux/amd64",
        "--name",
        recreatedName,
        "--label",
        label,
        "-p",
        `127.0.0.1:${hostPort}:6060`,
        "-e",
        "CODE60_PORT=6060",
        "-e",
        `CODE60_ORIGIN=${expectedOrigin}`,
        "-e",
        "CODE60_WORKSPACE_ROOTS=/workspaces",
        "-v",
        `${homeVolume}:/home/node`,
        "-v",
        `${workspaceDir}:/workspaces`,
        imageRef,
      ],
      { signal },
    );
    await waitForHealth(recreatedName);
    // It became healthy, so the entrypoint was not the program planted in the volume; and nothing
    // persisted the key.
    await docker(["exec", recreatedName, "rm", "-f", `${plantedDirectory}/code60-gateway`], {
      signal,
    });
    await assertKeyNotOnDisk(
      recreatedName,
      "An operator-supplied secret was persisted in the home volume.",
    );

    const persistedDb = await inspectPersistedDatabase(recreatedName);
    assert.deepEqual(persistedDb.database, { state: "ready" });
    assert.equal(persistedDb.path, expectedDatabasePath);
    assert.equal(persistedDb.ino, initialDb.ino);
    assert.equal(persistedDb.mode, 0o600);
    assert.equal(persistedDb.sqliteHeader, "SQLite format 3\0");

    const pairingStatus = await docker(["exec", recreatedName, "code60", "pairing", "status"], {
      signal,
    });
    assert.equal(JSON.parse(pairingStatus).requirePairing, true);

    // 8. Verify a simultaneous second container sharing the same home volume is rejected across PID namespaces.
    const competingPort = await freeLoopbackPort();
    const competingName = `${containerName}-competing`;
    let competingStderr = "";
    try {
      await docker(
        [
          "run",
          "--rm",
          "--platform",
          "linux/amd64",
          "--name",
          competingName,
          "--label",
          label,
          "-p",
          `127.0.0.1:${competingPort}:6060`,
          "-e",
          "CODE60_PORT=6060",
          "-e",
          `CODE60_ORIGIN=http://127.0.0.1:${competingPort}`,
          "-e",
          "CODE60_WORKSPACE_ROOTS=/workspaces",
          "-v",
          `${homeVolume}:/home/node`,
          "-v",
          `${workspaceDir}:/workspaces`,
          imageRef,
        ],
        { signal, timeout: 30_000 },
      );
      assert.fail("Expected competing container sharing code60-home volume to fail startup.");
    } catch (error) {
      competingStderr = `${error.stderr ?? ""}${error.stdout ?? ""}`;
      assert.match(competingStderr, /Service is already running/);
    }
    // Primary container must still be healthy after rejecting the competing container.
    await docker(["exec", recreatedName, "code60-gateway", "health"], { signal });

    // 9. Verify unclean SIGKILL crash recovery against the exact same named volume (same container PID).
    const crashedPid = Number(
      (
        await docker(
          [
            "exec",
            recreatedName,
            "node",
            "--input-type=module",
            "-e",
            'const { managementRequest } = await import("/opt/code60/dist/gateway/index.js"); console.log((await managementRequest(process.env, "status")).pid);',
          ],
          { signal },
        )
      ).trim(),
    );
    assert.ok(Number.isInteger(crashedPid) && crashedPid > 0);
    await docker(["kill", recreatedName], { signal });
    await docker(["rm", "--force", recreatedName], { signal });

    const recoveredName = `${containerName}-recovered`;
    await docker(
      [
        "run",
        "-d",
        "--platform",
        "linux/amd64",
        "--name",
        recoveredName,
        "--label",
        label,
        "-p",
        `127.0.0.1:${hostPort}:6060`,
        "-e",
        "CODE60_PORT=6060",
        "-e",
        `CODE60_ORIGIN=${expectedOrigin}`,
        "-e",
        "CODE60_WORKSPACE_ROOTS=/workspaces",
        "-v",
        `${homeVolume}:/home/node`,
        "-v",
        `${workspaceDir}:/workspaces`,
        imageRef,
      ],
      { signal },
    );
    await waitForHealth(recoveredName);
    const recoveredStatus = JSON.parse(
      await docker(
        [
          "exec",
          recoveredName,
          "node",
          "--input-type=module",
          "-e",
          'const { managementRequest } = await import("/opt/code60/dist/gateway/index.js"); console.log(JSON.stringify(await managementRequest(process.env, "status")));',
        ],
        { signal },
      ),
    );
    assert.deepEqual(recoveredStatus.database, { state: "ready" });
    assert.equal(recoveredStatus.schedulerError, null);
    assert.equal(
      JSON.parse(await docker(["exec", recoveredName, "code60", "pairing", "status"], { signal }))
        .requirePairing,
      true,
    );
    await docker(["stop", "--time", "20", recoveredName], { signal });
    const recoveredExitCode = (
      await docker(["inspect", "--format", "{{.State.ExitCode}}", recoveredName], { signal })
    ).trim();
    assert.equal(recoveredExitCode, "0");
    await docker(["rm", recoveredName], { signal });

    // 10. Verify automatic self-healing of a legacy 1.0.0-alpha.2 wedged volume (0-byte owner-<pid>-* + legacy connection.json).
    // The stale PIDs are the crashed gateway's and the two after it. In the new container those
    // are the gateway's own PID, one of its thread IDs, or unused: a container's main PID varies
    // by one between starts, and thread IDs share the PID space, so every case must self-heal.
    await docker(
      [
        "run",
        "--rm",
        "--platform",
        "linux/amd64",
        "--label",
        label,
        "-v",
        `${homeVolume}:/home/node`,
        "--entrypoint",
        "node",
        imageRef,
        "--input-type=module",
        "-e",
        [
          'const fs = await import("node:fs/promises");',
          'const path = await import("node:path");',
          'const crypto = await import("node:crypto");',
          `const pid = ${crashedPid};`,
          'const base = "/home/node/.local/state/code60";',
          "const past = new Date(Date.now() - 3600_000);",
          'for (const [index, sub] of ["gateway", "automations", "relay", "workflows", "custom-agents", "mcp-configuration", "mcp-runtime"].entries()) {',
          '  const dir = path.join(base, sub, ".writer");',
          "  await fs.mkdir(dir, { recursive: true, mode: 0o700 });",
          '  const file = path.join(dir, ["owner", pid + (index % 3), crypto.randomUUID()].join("-"));',
          '  await fs.writeFile(file, "", { mode: 0o600 });',
          "  await fs.utimes(file, past, past);",
          "}",
          'const conn = path.join(base, "gateway", "connection.json");',
          'await fs.writeFile(conn, JSON.stringify({ version: 1, origin: "http://127.0.0.1:6060", token: "a".repeat(64), pid: pid + 1 }), { mode: 0o600 });',
          "await fs.utimes(conn, past, past);",
        ].join(" "),
      ],
      { signal },
    );

    const legacyRecoveredName = `${containerName}-legacy-recovered`;
    await docker(
      [
        "run",
        "-d",
        "--platform",
        "linux/amd64",
        "--name",
        legacyRecoveredName,
        "--label",
        label,
        "-p",
        `127.0.0.1:${hostPort}:6060`,
        "-e",
        "CODE60_PORT=6060",
        "-e",
        `CODE60_ORIGIN=${expectedOrigin}`,
        "-e",
        "CODE60_WORKSPACE_ROOTS=/workspaces",
        "-v",
        `${homeVolume}:/home/node`,
        "-v",
        `${workspaceDir}:/workspaces`,
        imageRef,
      ],
      { signal },
    );
    await waitForHealth(
      legacyRecoveredName,
      ` Stale legacy owner pids: ${crashedPid} to ${crashedPid + 2}.`,
    );
    const legacyStatus = JSON.parse(
      await docker(
        [
          "exec",
          legacyRecoveredName,
          "node",
          "--input-type=module",
          "-e",
          'const { managementRequest } = await import("/opt/code60/dist/gateway/index.js"); console.log(JSON.stringify(await managementRequest(process.env, "status")));',
        ],
        { signal },
      ),
    );
    assert.deepEqual(legacyStatus.database, { state: "ready" });
    assert.equal(legacyStatus.schedulerError, null);
    await docker(["stop", "--time", "20", legacyRecoveredName], { signal });
    const legacyExitCode = (
      await docker(["inspect", "--format", "{{.State.ExitCode}}", legacyRecoveredName], { signal })
    ).trim();
    assert.equal(legacyExitCode, "0");

    const report = {
      runId,
      image: imageRef,
      version: builtVersion,
      payloadSha256,
      hostPort,
      expectedOrigin,
      checks: {
        nonRootAndReadOnlyApp: true,
        offlineEmbeddingsProbe: true,
        ptyHelperExecutable: true,
        gatewayHealth: true,
        browserAssetsAndConnection: true,
        hostAndOriginRejection: true,
        externalManagementRejected: true,
        defaultDatabaseReady: true,
        pairingToggleAndCode: true,
        gracefulSigtermExit0: true,
        recreatedContainerPersistence: true,
        competingContainerRejected: true,
        sigkillCrashRecovery: true,
        legacyWedgedVolumeSelfHealing: true,
      },
      completedAt: new Date().toISOString(),
    };
    await writeFile(join(evidenceDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Docker acceptance passed (${runId}). Evidence: ${evidenceDir}`);
    return report;
  } finally {
    await rm(workspaceDir, { recursive: true, force: true });
    await cleanupDockerTest(runId);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCommand(async (signal) => {
    const options = parseTestDockerArgs(process.argv.slice(2));
    await runDockerAcceptance(options, { signal });
  });
}
