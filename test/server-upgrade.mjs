// Rehearse the last beta with two local immutable images. No network or published ports.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const [oldImage, newImage] = process.argv.slice(2);
for (const image of [oldImage, newImage]) assert.match(image, /^sha256:[a-f0-9]{64}$/);
const prefix = `code60-upgrade-${randomUUID()}`;
const transfer = mkdtempSync(join(tmpdir(), prefix));
const recovery = randomBytes(32).toString("hex");
const admin = () => generateKeyPairSync("ed25519");
let key = admin();
const run = (input, ...args) =>
  execFileSync("docker", args, {
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 90000,
  }).trim();
const docker = (...args) => run("", ...args);
const names = [];
let mounts;
function allocate(name) {
  const set = [];
  for (const [suffix, dir] of [
    ["home", "/home/node"],
    ["projects", "/workspaces"],
    ["control", "/control"],
  ]) {
    const id = `${prefix}-${name}-${suffix}`;
    docker("volume", "create", id);
    names.push(id);
    set.push("-v", `${id}:${dir}`);
  }
  mounts = set;
}
function options(image, volumes = mounts) {
  return [
    "run",
    "--platform",
    "linux/amd64",
    "--pull",
    "never",
    "--network",
    "none",
    "-e",
    "CODE60_SERVER=1",
    "-e",
    `CODE60_SERVER_IMAGE=${image}`,
    "-e",
    "CODE60_ORIGIN=https://upgrade.test:8443",
    "-e",
    "CODE60_OPERATOR_PUBLIC_KEY=" +
      key.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    ...volumes,
  ];
}
function storage(...args) {
  return JSON.parse(
    run(
      recovery,
      ...options(newImage),
      "--rm",
      "-i",
      "-v",
      `${transfer}:/transfer`,
      newImage,
      ...args,
    ),
  );
}
function inside(...args) {
  return docker("exec", prefix, ...args);
}
async function start(image) {
  const volumes = mounts.slice(0, 4);
  if (image === newImage) volumes.push("-v", `${mounts[5]}:ro`);
  docker(...options(image, volumes), "-d", "--name", prefix, image);
  const deadline = Date.now() + 45000;
  while (true) {
    try {
      inside("/usr/local/bin/code60-gateway", "health");
      break;
    } catch (error) {
      if (
        Date.now() >= deadline ||
        docker("inspect", "--format", "{{.State.Status}}", prefix) !== "running"
      )
        throw new Error(docker("logs", prefix), { cause: error });
      await wait(250);
    }
  }
  return JSON.parse(
    run(
      key.privateKey.export({ type: "pkcs8", format: "pem" }),
      "exec",
      "-i",
      prefix,
      "/usr/local/bin/code60-gateway",
      "inspect",
    ),
  );
}
function stop() {
  docker("stop", prefix);
  assert.equal(docker("inspect", "--format", "{{.State.ExitCode}}", prefix), "0");
  docker("rm", prefix);
}
try {
  allocate("beta");
  assert.equal((await start(oldImage)).release, "1.0.0-alpha.28");
  assert.throws(() => storage("beta-backup", "live", oldImage));
  inside(
    "sh",
    "-ec",
    "git init -b main demo && git -C demo -c user.name=Test -c user.email=test@example.test commit --allow-empty -m Prior && echo saved > demo/uncommitted",
  );
  stop();
  assert.equal(storage("beta-report", "report", oldImage).bundle.image, oldImage);
  storage("beta-backup", "before", oldImage);
  allocate("upgrade");
  key = admin();
  assert.equal(storage("restore", "before").mode, "restored");
  // A missing, full, read-only or replaced project mount must fail before boot.
  const intact = mounts;
  const partial = [...intact.slice(0, 2), ...intact.slice(4)];
  allocate("replacement");
  for (const overlay of [
    [],
    ["--tmpfs", "/workspaces:rw,size=1m,uid=1000,gid=1000"],
    ["-v", `${intact[3]}:ro`],
    mounts.slice(2, 4),
  ]) {
    assert.throws(() =>
      docker(...options(newImage, [...partial, ...overlay]), "--rm", newImage, "validate"),
    );
  }
  mounts = intact;
  assert.equal((await start(newImage)).ready, false);
  assert.equal(inside("cat", "demo/uncommitted"), "saved");
  stop();
  // Simulate a failed later migration on this disposable copy.
  docker(
    ...options(newImage),
    "--rm",
    "--entrypoint",
    "/usr/local/bin/node",
    newImage,
    "-e",
    `new (require("node:sqlite").DatabaseSync)("/home/node/.local/share/code60/databases/default.sqlite").exec("UPDATE code60_meta SET value='999' WHERE key='schema'")`,
  );
  assert.throws(() => storage("resume", "failed", "--source-retired"));
  assert.throws(() => docker(...options(newImage), "--rm", newImage, "serve"));
  allocate("rollback");
  key = admin();
  assert.equal(storage("restore", "before").bundle.image, oldImage);
  storage("resume", "rollback", "--source-retired");
  assert.equal((await start(oldImage)).ready, true);
  assert.equal(inside("cat", "demo/uncommitted"), "saved");
  assert.equal(inside("git", "-C", "demo", "log", "-1", "--format=%s"), "Prior");
  stop();
  console.log("Beta export, staged upgrade, migration refusal and recovery passed.");
} finally {
  try {
    docker("rm", "-f", prefix);
  } catch {}
  for (const name of names) docker("volume", "rm", name);
  rmSync(transfer, { recursive: true, force: true });
}
