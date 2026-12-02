// Update journey (KB-ARCH-010, layer L2; SEC-4.4): builds an earlier and a current package that
// trust a feed on this computer's loopback address, then checks that the earlier one refuses
// every release it cannot verify and installs the genuine one.
//
//   Linux AppImage   refuses release metadata signed by another key, without downloading;
//                    refuses a package whose bytes differ from the signed checksum.
//   Windows          refuses an unsigned installer, and one signed by another publisher. Needs
//                    the store signer of scripts/sign-windows.mjs and a second certificate named
//                    by CODE60_TEST_OTHER_THUMBPRINT, both trusted on this computer: in CI they
//                    are made for the run and never leave it.
//
// macOS has no journey: an ad-hoc signed build cannot verify an update, so it never updates.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { openSync } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { alive, exists, isolatedHome, until } from "./desktop-test-support.mjs";
import { packageDesktop, updatePolicy } from "./package-desktop.mjs";
import { signatureOf, signerFromEnvironment, signFile } from "./sign-windows.mjs";
import { manifestName, writeUpdateManifest } from "./update-manifest.mjs";

const execute = promisify(execFile);
const repository = fileURLToPath(new URL("..", import.meta.url));
const target = `${process.platform}-${process.arch}`;
const [os, arch] = target.split("-");
const windows = os === "win32";
const START_MS = 120_000;
const STOP_MS = 120_000;
const UPDATE_MS = 600_000;
const INSTALL_MS = 1_500_000;
const RETRY_MS = 3_000;
// Earlier than any release; a prerelease when needed, because only a prerelease build moves to one.
const earlierVersion = (current) => (current.includes("-") ? "0.0.1-alpha.0" : "0.0.1");

const signer = windows ? signerFromEnvironment() : { kind: "none" };
const otherThumbprint = process.env.CODE60_TEST_OTHER_THUMBPRINT;
if (os === "darwin" || (windows && (signer.kind !== "store" || !otherThumbprint))) {
  console.log(
    windows
      ? "Update journey skipped: set CODE60_SIGN_MODE=store, CODE60_SIGN_THUMBPRINT and CODE60_TEST_OTHER_THUMBPRINT."
      : `Update journey skipped: an unsigned ${target} build never updates itself.`,
  );
  process.exit(0);
}

const extension = windows ? ".exe" : ".AppImage";
const sha512 = async (path) =>
  createHash("sha512")
    .update(await readFile(path))
    .digest("base64");
/** The one package of this journey's format in a build's output directory. */
const packageIn = async (directory) => {
  const name = (await readdir(directory)).find(
    (entry) => entry.endsWith(extension) && entry.startsWith("Code60-"),
  );
  assert.ok(name, `a ${extension} package was built in ${directory}`);
  return join(directory, name);
};
/** The metadata the update library reads from the feed, for one package file. */
const libraryMetadata = async (version, file) => {
  const digest = await sha512(file);
  const name = basename(file);
  return [
    `version: ${version}`,
    "files:",
    `  - url: ${name}`,
    `    sha512: ${digest}`,
    `    size: ${(await stat(file)).size}`,
    `path: ${name}`,
    `sha512: ${digest}`,
    `releaseDate: '${new Date().toISOString()}'`,
    "",
  ].join("\n");
};

// The feed. `mode` chooses what an update check is served: files in the folder of that name take
// the place of the genuine ones. Every request is recorded.
const feed = join(repository, "release", "desktop-update", "feed");
const requests = [];
let mode = "genuine";
const server = createServer(async (request, response) => {
  const name = basename(new URL(request.url, "http://127.0.0.1").pathname);
  const entry = { name, mode, finished: false };
  requests.push(entry);
  const done = () => {
    entry.finished = true;
  };
  try {
    // Only files of the feed directory, by bare name.
    let body = await readFile(join(feed, mode, name)).catch(() => readFile(join(feed, name)));
    if (mode === "tampered" && name.endsWith(extension)) {
      body = Buffer.from(body);
      body[body.length - 1] ^= 0xff;
    }
    response.writeHead(200, { "content-length": body.length });
    response.end(body, done);
  } catch {
    response.writeHead(404).end(done);
  }
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const address = `http://127.0.0.1:${server.address().port}`;
const served = (phase, suffix) =>
  requests.filter((entry) => entry.mode === phase && entry.finished && entry.name.endsWith(suffix))
    .length;

const descriptorPath = resolve(repository, "release", "payloads", `${target}.json`);
const current = JSON.parse(await readFile(descriptorPath, "utf8")).version;
const release = generateKeyPairSync("ed25519");
const stranger = generateKeyPairSync("ed25519");
const policy = updatePolicy({
  feed: address,
  ...(windows
    ? {}
    : {
        metadataKey: release.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
      }),
});
const build = async (name, version) => {
  const output = join(repository, "release", "desktop-update", name);
  await packageDesktop({
    target,
    descriptorPath,
    directoryOnly: false,
    output,
    version,
    formats: [windows ? "nsis" : "AppImage"],
    policy,
    signer,
  });
  return output;
};

const run = await isolatedHome({ xdg: !windows });
const launched = [];
const appLog = join(run.home, "app.log");
let backendPid;
let uninstall = async () => {};
try {
  const earlierOutput = await build("earlier", earlierVersion(current));
  const earlier = await packageIn(earlierOutput);
  const newer = await build("current", current);
  const genuine = await packageIn(newer);

  // The feed holds the current release: its package and the update library's own metadata.
  await rm(feed, { recursive: true, force: true });
  await mkdir(feed, { recursive: true });
  for (const name of await readdir(newer))
    if (name === basename(genuine) || /^latest.*\.yml$/.test(name))
      await copyFile(join(newer, name), join(feed, name));
  const metadata = (await readdir(feed)).find((name) => name.endsWith(".yml"));
  assert.ok(metadata, "the build wrote the update library's metadata");

  /** A folder of files served in place of the genuine ones during one phase. */
  const variant = async (name) => {
    await mkdir(join(feed, name));
    return join(feed, name);
  };
  let phases;
  if (windows) {
    // The unsigned installer of the same version is the one the packaging step built before this
    // test; the other publisher's is a copy of it, signed with the second certificate.
    const unsigned = await packageIn(join(repository, "release", "desktop", target));
    assert.equal((await signatureOf(unsigned)).status, "NotSigned", "the plain build is unsigned");
    const mine = await signatureOf(genuine);
    assert.equal(mine.status, "Valid", "the journey's build is signed and trusted here");
    assert.ok(mine.publisher, "its signature names a publisher");
    assert.equal((await signatureOf(earlier)).publisher, mine.publisher);
    for (const [name, thumbprint] of [
      ["unsigned", null],
      ["wrong-publisher", otherThumbprint],
    ]) {
      const folder = await variant(name);
      const file = join(folder, basename(genuine));
      await copyFile(unsigned, file);
      if (thumbprint) {
        await signFile(
          { kind: "store", thumbprint: thumbprint.toUpperCase(), timestampUrl: null },
          file,
        );
        const theirs = await signatureOf(file);
        assert.equal(theirs.status, "Valid", "the other publisher's signature is trusted here too");
        assert.notEqual(theirs.publisher, mine.publisher, "and names someone else");
      }
      await writeFile(join(folder, metadata), await libraryMetadata(current, file));
    }
    phases = ["unsigned", "wrong-publisher"];
  } else {
    // Signed release metadata, and a copy whose signature was made by a key the app never saw.
    const signature = `${manifestName(os, arch)}.sig`;
    await writeUpdateManifest(feed, {
      os,
      arch,
      version: current,
      privateKey: stranger.privateKey,
    });
    await copyFile(join(feed, signature), join(await variant("wrong-key"), signature));
    await writeUpdateManifest(feed, { os, arch, version: current, privateKey: release.privateKey });
    phases = ["wrong-key", "tampered"];
  }

  // The earlier release, where a user would have it, and what proves which version is installed.
  let installed;
  let identity;
  let expected;
  let updatedFile;
  // A CI runner has no privileged sandbox helper and may have no FUSE; the app the updater starts
  // afterwards inherits the same settings.
  const env = windows
    ? run.env
    : { ...run.env, APPIMAGE_EXTRACT_AND_RUN: "1", ELECTRON_DISABLE_SANDBOX: "1" };
  // An AppImage run by extraction is not always told its own path, which is what it replaces
  // when it updates, so the test names it as the mounted runtime would.
  const named = () => (windows ? env : { ...env, APPIMAGE: installed });
  const output = openSync(appLog, "a");
  if (windows) {
    const directory = join(run.home, "Code60");
    await execute(earlier, ["/S", `/D=${directory}`], {
      env,
      timeout: INSTALL_MS,
      windowsVerbatimArguments: true,
    });
    installed = join(directory, "Code60.exe");
    uninstall = () =>
      execute(join(directory, "Uninstall Code60.exe"), ["/S", `_?=${directory}`], {
        env,
        timeout: INSTALL_MS,
        windowsVerbatimArguments: true,
      }).catch((error) => console.warn(`Could not uninstall the test install: ${error.message}`));
    // The installed program itself must carry the signature: it is what an update is held to.
    const program = await signatureOf(installed);
    assert.equal(program.status, "Valid", "the installed program's signature is accepted");
    // The app asks the same question of itself, from the private environment it runs in; its
    // answer decides whether it can update at all, so the answer given there is checked too.
    const askedAt = Date.now();
    const asked = await execute(
      join(env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$s = Get-AuthenticodeSignature -LiteralPath '${installed.replaceAll("'", "''")}'; "$($s.Status): $($s.StatusMessage)"`,
      ],
      { env, timeout: INSTALL_MS, windowsHide: true },
    ).then(
      ({ stdout, stderr }) => `${stdout.trim()} ${stderr.trim()}`.trim(),
      (error) => `failed: ${error.message}`,
    );
    console.log(`Signature check in the app's environment: ${Date.now() - askedAt} ms`);
    assert.match(asked, /^Valid:/, "the app's own environment accepts its signature");
    const archive = join(directory, "resources", "app.asar");
    identity = () => sha512(archive).catch(() => null);
    const unpacked = (await readdir(newer)).find((name) => name.endsWith("-unpacked"));
    expected = await sha512(join(newer, unpacked, "resources", "app.asar"));
    updatedFile = installed;
  } else {
    // Its name carries its version, so the update takes the new package's name.
    const folder = join(run.home, "Applications");
    await mkdir(folder);
    installed = join(folder, basename(earlier));
    updatedFile = join(folder, basename(genuine));
    await copyFile(earlier, installed);
    await chmod(installed, 0o755);
    identity = async () =>
      (await exists(updatedFile)) ? sha512(updatedFile) : sha512(installed).catch(() => null);
    expected = await sha512(genuine);
  }
  const before = await identity();
  assert.ok(before, "the earlier release is installed");
  assert.notEqual(before, expected, "the two builds differ");

  const start = (file, args = []) => {
    const child = spawn(file, [...(windows ? [] : ["--no-sandbox"]), ...args], {
      env: named(),
      stdio: ["ignore", output, output],
    });
    // A launch can fail while the installer is replacing the program; the next one is tried.
    child.on("error", () => {});
    launched.push(child);
    return child;
  };
  const connection = () =>
    readFile(join(run.state, "gateway", "connection.json"), "utf8").then(JSON.parse, () => null);
  const app = start(installed);
  backendPid = (await until("the earlier release to start", connection, START_MS)).pid;

  /** Asks for an update, again and again, until `seen` holds: a request made mid-update is dropped. */
  const requestUntil = async (description, seen, budgetMs = UPDATE_MS) => {
    const deadline = Date.now() + budgetMs;
    for (;;) {
      if (app.exitCode === null && (await exists(installed))) start(installed, ["--update"]);
      const stop = Date.now() + RETRY_MS;
      while (Date.now() < stop) {
        if (await seen()) return;
        await new Promise((wait) => setTimeout(wait, 200));
      }
      if (Date.now() >= deadline) {
        const seenRequests = requests.map((entry) => `${entry.mode}:${entry.name}`).join(" ");
        throw new Error(`Timed out waiting for ${description}; the feed served: ${seenRequests}`);
      }
    }
  };

  // Every phase but the last serves something the app must refuse. A refusal is over when the
  // phase's last file has been read and a later check has started: only one request runs at a time.
  for (const phase of phases) {
    mode = phase;
    const last = phase === "wrong-key" ? ".sig" : extension;
    await requestUntil(`the ${phase} release to be read`, () => served(phase, last) >= 1);
    await requestUntil(`a second check with ${phase}`, () => served(phase, ".yml") >= 2);
    assert.equal(app.exitCode, null, `the app keeps running after ${phase}`);
    assert.ok(alive(backendPid), `the backend keeps running after ${phase}`);
    assert.equal(await identity(), before, `the installed version is unchanged by ${phase}`);
    if (phase === "wrong-key")
      assert.equal(served(phase, extension), 0, "an unverified release is never downloaded");
    await until(
      `the ${phase} checks to end`,
      () => served(phase, last) >= served(phase, ".yml"),
      UPDATE_MS,
    );
  }

  mode = "genuine";
  await requestUntil(
    "the genuine update to be installed",
    async () => (await identity()) === expected,
  );
  await until("the earlier release to quit", () => app.exitCode !== null, STOP_MS);
  await until("the earlier backend to stop", () => !alive(backendPid), STOP_MS);
  if (updatedFile !== installed)
    assert.ok(!(await exists(installed)), "the earlier package is replaced");
  assert.equal(await identity(), expected, "the installed version is the released one");
  const earlierBackend = backendPid;
  if (windows) {
    // The installer starts the new version through the desktop shell, so it runs as the signed-in
    // user would run it, not in this test's private environment: it is found by its program
    // file, and asked to quit both ways.
    const directory = join(run.home, "Code60");
    const places = [directory, await realpath(directory).catch(() => directory)].map((place) =>
      `${place}\\`.toLowerCase(),
    );
    const programs = async () => {
      const { stdout } = await execute(
        join(env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath } | ForEach-Object { $_.ExecutablePath }",
        ],
        { env, timeout: STOP_MS, windowsHide: true },
      );
      return stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => places.some((place) => line.toLowerCase().startsWith(place)));
    };
    await until(
      "the new version to start",
      async () => (await programs()).some((program) => basename(program) === "Code60.exe"),
      START_MS,
    );
    const record = await connection();
    const kept = record && record.pid !== earlierBackend && alive(record.pid);
    console.log(`The new version runs in ${kept ? "this test's" : "the user's own"} environment.`);
    for (const environment of [env, process.env]) {
      const quit = spawn(installed, ["--quit"], { env: environment, stdio: "ignore" });
      quit.on("error", () => {});
      launched.push(quit);
      await until("the quit request to return", () => quit.exitCode !== null, STOP_MS);
    }
    await until(
      "the new version and its backend to stop",
      async () => (await programs()).length === 0,
      STOP_MS,
    );
  } else {
    backendPid = (
      await until(
        "the new version to start",
        async () => {
          const record = await connection();
          return record && record.pid !== earlierBackend && alive(record.pid) ? record : null;
        },
        START_MS,
      )
    ).pid;

    const quit = start(updatedFile, ["--quit"]);
    await until("the quit request to return", () => quit.exitCode !== null, STOP_MS);
    await until("the new backend to stop", () => !alive(backendPid), STOP_MS);
  }
  console.log(
    `Desktop update journey passed for ${target}: ${earlierVersion(current)} to ${current}, after refusing ${phases.join(" and ")}.`,
  );
} catch (error) {
  // What the app said, for whoever reads the failed run.
  const said = await readFile(appLog, "utf8").catch(() => "");
  // An AppImage run by extraction lists every file it unpacks; that is not what the app said.
  const lines = said.split("\n").filter((line) => !line.includes("/tmp/appimage_extracted_"));
  console.error(lines.slice(-40).join("\n"));
  const steps = [...new Set(said.match(/Update[ a-z]*: [^\n/]{0,300}/g) ?? [])];
  console.error(`Update steps the app reported:\n${steps.join("\n")}`);
  if (windows) {
    // Which Code60 programs were left running, and from where.
    const running = await execute(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -match 'Code60' } | ForEach-Object { \"$($_.ProcessId) $($_.ExecutablePath)\" }",
      ],
      { timeout: STOP_MS, windowsHide: true },
    ).then(
      ({ stdout }) => stdout.trim(),
      (failure) => `not known: ${failure.message}`,
    );
    console.error(`Code60 programs still running:\n${running || "none"}`);
  }
  throw error;
} finally {
  for (const child of launched)
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  if (backendPid && alive(backendPid)) process.kill(backendPid, "SIGKILL");
  server.close();
  server.closeAllConnections();
  await uninstall();
  await run.remove();
}
