import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { parseContainerConfig, runContainerCommand } from "./dist/gateway/container.js";
import { ServerOperator } from "./dist/gateway/server-access.js";
import { openProjectDatabase } from "./dist/application/projects.js";
import { CODE60_VERSION } from "./dist/core/version.js";
import { capacity, check, exclusions, inventory, pack, roots, unpack } from "./bundle.mjs";
import { inspect } from "./inspect.mjs";

const CONTROL_FORMAT = 1;
const beta = "1.0.0-alpha.28";
const control = "/control/installation.json";
const marker = (root) => root + "/.code60-volume.json";
const database = roots.home + "/.local/share/code60/databases/default.sqlite";
const [command = "serve", request, argument, ...extra] = process.argv.slice(2);
const image = process.env.CODE60_SERVER_IMAGE;
const portableImage = /^sha256:[a-f0-9]{64}$/;
const volumes = Object.values(roots);
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const digest = (value) => createHash("sha256").update(value).digest("hex");
const identity = (root) => String(lstatSync(root, { bigint: true }).ino);
const recovery =
  "Check storage, image and operator key. Recover with the matching image and a verified backup.";
function save(path, data) {
  const temp = path + "." + randomUUID();
  const fd = openSync(temp, "wx", 0o600);
  try {
    writeFileSync(fd, JSON.stringify(data));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, path);
  const dir = openSync(dirname(path), "r");
  try {
    fsyncSync(dir);
  } finally {
    closeSync(dir);
  }
}
function mounts() {
  const mounts = readFileSync("/proc/self/mountinfo", "utf8")
    .split("\n")
    .map((line) => line.split(" ")[4]);
  for (const root of [...volumes, "/control"]) {
    check(
      mounts.includes(root) && !mounts.some((mount) => mount?.startsWith(root + "/")),
      "Missing or nested persistent mount at " + root,
    );
    capacity(root);
    if (root === "/control" && command === "serve") continue;
    if (root !== "/control" && ["drain", "cancel"].includes(command)) continue;
    rmdirSync(mkdtempSync(root + "/.check-"));
  }
}
function empty() {
  check(
    !readdirSync("/control").length &&
      !readdirSync(roots.projects).length &&
      readdirSync(roots.home).every((name) =>
        [".bash_logout", ".bashrc", ".profile", ".cache", ".local"].includes(name),
      ) &&
      lstatSync("/home/node/.local").isDirectory() &&
      readdirSync("/home/node/.local").every((name) => name === "bin") &&
      lstatSync("/home/node/.local/bin").isDirectory() &&
      !readdirSync("/home/node/.local/bin").length,
    "Use three new empty staging volumes. Existing data will not be overwritten.",
  );
}
function key() {
  const input = readFileSync(0, "utf8").trim();
  check(
    /^[a-f0-9]{64}$/.test(input),
    "Supply a random 32-byte recovery key as hexadecimal on stdin.",
  );
  return Buffer.from(input, "hex");
}
function verify(state, instance) {
  check(
    state.version === CONTROL_FORMAT &&
      state.instance === instance &&
      state.release === CODE60_VERSION &&
      ["active", "draining", "restored", "retired"].includes(state.mode),
    recovery,
  );
  for (const root of volumes) {
    check(
      lstatSync(marker(root)).isFile() &&
        json(marker(root)).id === state.volumes[root].id &&
        identity(root) === state.volumes[root].inode,
      "Volume identity mismatch. Restore the original mounts.",
    );
  }
  check(lstatSync(database).isFile(), recovery);
}
function details(manifest) {
  return {
    release: manifest.release,
    image: manifest.image,
    source: manifest.instance,
    files: manifest.entries.length,
    bytes: manifest.entries.reduce((n, entry) => n + (entry.length ?? 0), 0),
    inventory: manifest.inventory,
    exclusions,
  };
}
function notice(info) {
  return info
    ? info.projects.length +
        " projects, " +
        info.worktrees.length +
        " Git checkouts, " +
        info.campaigns +
        " campaigns, " +
        info.questions +
        " pending decisions, " +
        info.schedules +
        " schedules and " +
        info.unresolved.length +
        " deliveries to review. Provider and GitHub credentials need setup."
    : "Admissions are closed. Work is settling.";
}
function install(instance, restored) {
  const state = {
    version: CONTROL_FORMAT,
    release: CODE60_VERSION,
    instance,
    mode: restored ? "restored" : "active",
    volumes: {},
    receipts: {},
    ...(restored ? { restored } : {}),
  };
  for (const root of volumes) {
    const id = randomUUID();
    save(marker(root), { id });
    state.volumes[root] = { id, inode: identity(root) };
  }
  return state;
}
async function main() {
  process.umask(0o077);
  parseContainerConfig(process.env);
  const instance = new ServerOperator(process.env.CODE60_OPERATOR_PUBLIC_KEY).id;
  check(
    portableImage.test(image) &&
      process.env.HOME === roots.home &&
      process.env.CODE60_WORKSPACE_ROOTS === roots.projects &&
      process.env.CODE60_SERVER === "1",
    recovery,
  );
  check(
    !extra.length &&
      (!request || (request !== "__proto__" && /^[a-zA-Z0-9_-]{1,80}$/.test(request))),
    "Use an opaque request ID.",
  );
  mounts();
  let state = existsSync(control) ? json(control) : undefined;
  if (state) verify(state, instance);
  const response = { version: CONTROL_FORMAT, instance, command, request, release: CODE60_VERSION };
  const file = "/transfer/" + request + ".c60";
  const readBundle = (install = false) =>
    unpack(
      file,
      key(),
      (manifest) => {
        check(
          [beta, CODE60_VERSION].includes(manifest.release) && portableImage.test(manifest.image),
          recovery,
        );
        if (install)
          check(manifest.instance !== instance, "Generate a fresh destination operator key.");
      },
      install,
    );
  const scanned = (legacy = false) => {
    const manifest = inventory({
      instance,
      release: legacy ? beta : CODE60_VERSION,
      image: legacy ? argument : image,
    });
    manifest.inventory = inspect(manifest.entries);
    return manifest;
  };
  if (command === "serve") {
    check(
      state && state.mode !== "retired",
      "Storage uninitialised or retired. Check mounts before explicit installation.",
    );
    const maintenance = () => {
      try {
        const current = json(control);
        verify(current, instance);
        for (const root of volumes) capacity(root);
        return current.mode === "active" ? undefined : notice(current.restored?.inventory);
      } catch {
        return recovery;
      }
    };
    // No scheduler or application can start against an unsupported format.
    inspect(inventory({}, false).entries);
    process.exitCode = await runContainerCommand(["serve"], { maintenance });
    return;
  }
  if (command === "validate" && !state) empty();
  if (command === "validate")
    return {
      ...response,
      mode: state?.mode ?? "uninitialised",
      ...(state ? { inventory: scanned().inventory } : {}),
    };
  if (command === "verify" && request) return { ...response, bundle: details(readBundle()) };
  if (command === "report" || command === "beta-report" || command === "beta-backup") {
    const legacy = command !== "report";
    check(
      legacy
        ? !state &&
            !existsSync(roots.home + "/.local/state/code60/gateway/connection.json") &&
            volumes.every((root) => !existsSync(marker(root))) &&
            portableImage.test(argument)
        : state?.mode === "draining",
      "Drain and stop Server, or provide the stopped beta image ID on unmarked beta storage.",
    );
    const manifest = scanned(legacy);
    if (command === "beta-backup") {
      check(request, "Supply a request ID.");
      pack(file, key(), manifest);
    }
    return { ...response, bundle: details(manifest) };
  }
  check(
    request &&
      ["init", "restore", "backup", "drain", "cancel", "resume", "retire"].includes(command),
    "Supply a supported operation and request ID.",
  );
  const fingerprint = digest(JSON.stringify([command, argument, instance, image]));
  const prior = state && Object.hasOwn(state.receipts, request) && state.receipts[request];
  if (prior) {
    check(prior.fingerprint === fingerprint, "Request ID already used for another operation.");
    return { ...prior.outcome, replayed: true };
  }
  let bundle;
  if (!state) {
    check(
      command === "init" || command === "restore",
      "Initialise or restore empty storage first.",
    );
    empty();
    if (command === "restore") {
      const manifest = readBundle(true);
      const actual = inspect(manifest.entries, true);
      check(JSON.stringify(actual) === JSON.stringify(manifest.inventory));
      bundle = details(manifest);
    } else {
      mkdirSync(dirname(database), { recursive: true, mode: 0o700 });
      openProjectDatabase(database, true).close();
    }
    state = install(instance, bundle);
  } else {
    check(state.mode !== "retired", "This writer was retired. Restore into new volumes.");
    switch (command) {
      case "init":
        check(state.mode === "active", "Installation already exists in maintenance.");
        break;
      case "drain":
        check(state.mode !== "restored", "Staged data is already held.");
        state.mode = "draining";
        break;
      case "backup": {
        check(state.mode === "draining", "Drain and stop Server first.");
        const manifest = scanned();
        pack(file, key(), manifest);
        bundle = details(manifest);
        break;
      }
      case "retire":
        check(
          state.mode === "draining" && argument === "--confirm-retirement",
          "Drain, stop and explicitly confirm retirement.",
        );
        state.mode = "retired";
        break;
      case "cancel":
        check(state.mode === "draining", "Only a live drain can be cancelled.");
        state.mode = "active";
        break;
      case "resume":
        check(
          state.mode === "draining" ||
            (state.mode === "restored" && argument === "--source-retired"),
          "Retire the source writer before confirming --source-retired.",
        );
        scanned();
        state.mode = "active";
        delete state.restored;
        break;
      default:
        throw Error("Restore requires empty staging volumes.");
    }
  }
  const outcome = { ...response, mode: state.mode, ...(bundle ? { bundle } : {}) };
  state.receipts[request] = { fingerprint, outcome };
  save(control, state);
  return outcome;
}
try {
  const result = await main();
  if (result) console.log(JSON.stringify(result));
} catch (error) {
  const message =
    error.code || error.name !== "Error" || error.message.includes("\n") ? recovery : error.message;
  console.log(JSON.stringify({ version: CONTROL_FORMAT, command, error: message }));
  process.exitCode = 1;
}
