// Update journey (KB-ARCH-010, layer L2; SEC-4.4): builds an earlier and a current AppImage that
// trust a feed on this computer's loopback address, then checks that the earlier one
//   - refuses release metadata signed by another key, without downloading the package;
//   - refuses a package whose bytes differ from the signed checksum;
//   - installs the genuine package, replaces its own file, and starts the new version.
// Linux AppImage only: it is the one package that updates itself without a platform signature.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { openSync } from "node:fs";
import { chmod, copyFile, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { alive, exists, isolatedHome, until } from "./desktop-test-support.mjs";
import { packageDesktop, updatePolicy } from "./package-desktop.mjs";
import { manifestName, writeUpdateManifest } from "./update-manifest.mjs";

const repository = fileURLToPath(new URL("..", import.meta.url));
const target = `${process.platform}-${process.arch}`;
const START_MS = 120_000;
const STOP_MS = 60_000;
const UPDATE_MS = 300_000;
const RETRY_MS = 3_000;
// Earlier than any release; a prerelease when needed, because only a prerelease build moves to one.
const earlierVersion = (current) => (current.includes("-") ? "0.0.1-alpha.0" : "0.0.1");

if (process.platform !== "linux") {
  console.log(`Update journey skipped: ${target} has no self-updating unsigned package.`);
  process.exit(0);
}

const sha512 = async (path) =>
  createHash("sha512")
    .update(await readFile(path))
    .digest("base64");
const appImage = async (directory) => {
  const name = (await readdir(directory)).find((entry) => entry.endsWith(".AppImage"));
  assert.ok(name, `an AppImage was built in ${directory}`);
  return join(directory, name);
};

// The feed. `mode` chooses what an update check is served; every request is recorded.
const feed = join(repository, "release", "desktop-update", "feed");
const requests = [];
let mode = "genuine";
const release = generateKeyPairSync("ed25519");
const stranger = generateKeyPairSync("ed25519");
const server = createServer(async (request, response) => {
  const name = basename(new URL(request.url, "http://127.0.0.1").pathname);
  const entry = { name, mode, finished: false };
  requests.push(entry);
  try {
    // Only files of the feed directory, by bare name.
    let body = await readFile(join(feed, mode === "wrong-key" ? "wrong-key" : "", name)).catch(() =>
      readFile(join(feed, name)),
    );
    if (mode === "tampered" && name.endsWith(".AppImage")) {
      body = Buffer.from(body);
      body[body.length - 1] ^= 0xff;
    }
    response.writeHead(200, { "content-length": body.length });
    response.end(body, () => {
      entry.finished = true;
    });
  } catch {
    response.writeHead(404).end(() => {
      entry.finished = true;
    });
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const address = `http://127.0.0.1:${server.address().port}`;
const served = (phase, suffix) =>
  requests.filter((entry) => entry.mode === phase && entry.finished && entry.name.endsWith(suffix))
    .length;

const descriptorPath = resolve(repository, "release", "payloads", `${target}.json`);
const current = JSON.parse(await readFile(descriptorPath, "utf8")).version;
const policy = updatePolicy({
  feed: address,
  metadataKey: release.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
});
const build = async (name, version) => {
  const output = join(repository, "release", "desktop-update", name);
  await packageDesktop({
    target,
    descriptorPath,
    directoryOnly: false,
    output,
    version,
    formats: ["AppImage"],
    policy,
  });
  return output;
};

const run = await isolatedHome({ xdg: true });
const launched = [];
const appLog = join(run.home, "app.log");
let backendPid;
try {
  const earlier = await appImage(await build("earlier", earlierVersion(current)));
  const newer = await build("current", current);
  const genuine = await appImage(newer);

  // The feed holds the current release: its package, the updater's own metadata, and the signed
  // metadata. A second copy of the signed metadata carries a signature by a key the app never saw.
  await rm(feed, { recursive: true, force: true });
  await mkdir(join(feed, "wrong-key"), { recursive: true });
  for (const name of await readdir(newer))
    if (/\.AppImage$|^latest.*\.yml$/.test(name))
      await copyFile(join(newer, name), join(feed, name));
  const [os, arch] = target.split("-");
  await writeUpdateManifest(feed, { os, arch, version: current, privateKey: release.privateKey });
  const signature = `${manifestName(os, arch)}.sig`;
  await copyFile(join(feed, signature), join(feed, "genuine.sig"));
  await writeUpdateManifest(feed, { os, arch, version: current, privateKey: stranger.privateKey });
  await copyFile(join(feed, signature), join(feed, "wrong-key", signature));
  await copyFile(join(feed, "genuine.sig"), join(feed, signature));

  // The earlier release, where a user would keep it. Its name carries its version, so the update
  // takes the new package's name.
  const folder = join(run.home, "Applications");
  await mkdir(folder);
  const installed = join(folder, basename(earlier));
  const updated = join(folder, basename(genuine));
  await copyFile(earlier, installed);
  await chmod(installed, 0o755);
  const before = await sha512(installed);
  const expected = await sha512(genuine);
  assert.notEqual(before, expected, "the two builds differ");

  // A CI runner has no privileged sandbox helper and may have no FUSE; the app the updater
  // starts afterwards inherits the same settings.
  // An AppImage run by extraction is not always told its own path, which is what it replaces
  // when it updates, so the test names it as the mounted runtime would.
  const env = {
    ...run.env,
    APPIMAGE: installed,
    APPIMAGE_EXTRACT_AND_RUN: "1",
    ELECTRON_DISABLE_SANDBOX: "1",
  };
  const output = openSync(appLog, "a");
  const start = (file, args = []) => {
    const child = spawn(file, ["--no-sandbox", ...args], {
      env,
      stdio: ["ignore", output, output],
    });
    // A launch can fail while the package is being replaced; the next one is tried.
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
      if (await exists(installed)) start(installed, ["--update"]);
      const stop = Date.now() + RETRY_MS;
      while (Date.now() < stop) {
        if (await seen()) return;
        await new Promise((done) => setTimeout(done, 200));
      }
      if (Date.now() >= deadline) {
        const seenRequests = requests.map((entry) => `${entry.mode}:${entry.name}`).join(" ");
        throw new Error(`Timed out waiting for ${description}; the feed served: ${seenRequests}`);
      }
    }
  };
  const untouched = async (phase) => {
    // A second check in the same phase can only start once the first has ended in a refusal.
    await requestUntil(`a second check with ${phase}`, () => served(phase, ".yml") >= 2);
    assert.equal(app.exitCode, null, `the app keeps running after ${phase}`);
    assert.ok(alive(backendPid), `the backend keeps running after ${phase}`);
    assert.equal(await sha512(installed), before, `the installed package is unchanged by ${phase}`);
    assert.ok(!(await exists(updated)), `nothing was installed by ${phase}`);
  };

  mode = "wrong-key";
  await requestUntil("the signature to be read", () => served("wrong-key", ".sig") >= 1);
  await untouched("wrong-key");
  assert.equal(served("wrong-key", ".AppImage"), 0, "an unverified release is never downloaded");
  await until(
    "the wrong-key checks to end",
    () => served("wrong-key", ".sig") >= served("wrong-key", ".yml"),
    UPDATE_MS,
  );

  mode = "tampered";
  await requestUntil("the tampered package to be read", () => served("tampered", ".AppImage") >= 1);
  await untouched("tampered");
  await until(
    "the tampered downloads to end",
    () => served("tampered", ".AppImage") >= served("tampered", ".yml"),
    UPDATE_MS,
  );

  mode = "genuine";
  await requestUntil("the update to be installed", () => exists(updated));
  await until("the earlier release to quit", () => app.exitCode !== null, STOP_MS);
  assert.ok(!(await exists(installed)), "the earlier package is replaced");
  assert.equal(await sha512(updated), expected, "the installed package is the released one");
  await until("the earlier backend to stop", () => !alive(backendPid), STOP_MS);
  const earlierBackend = backendPid;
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

  const quit = start(updated, ["--quit"]);
  await until("the quit request to return", () => quit.exitCode !== null, STOP_MS);
  await until("the new backend to stop", () => !alive(backendPid), STOP_MS);
  console.log(
    `Desktop update journey passed for ${target}: ${earlierVersion(current)} to ${current}.`,
  );
} catch (error) {
  // What the app said, for whoever reads the failed run.
  const said = await readFile(appLog, "utf8").catch(() => "");
  // An AppImage run by extraction lists every file it unpacks; that is not what the app said.
  const lines = said.split("\n").filter((line) => !line.includes("/tmp/appimage_extracted_"));
  console.error(lines.slice(-40).join("\n"));
  const steps = [...new Set(said.match(/Update[ a-z]*: [^\n/]{0,300}/g) ?? [])];
  console.error(`Update steps the app reported:\n${steps.join("\n")}`);
  throw error;
} finally {
  for (const child of launched)
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  if (backendPid && alive(backendPid)) process.kill(backendPid, "SIGKILL");
  server.close();
  server.closeAllConnections();
  await run.remove();
}
