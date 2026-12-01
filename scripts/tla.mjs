import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_STRUCTURIZR_IMAGE } from "./c4.mjs";

const repository = fileURLToPath(new URL("..", import.meta.url));
const specDirectory = join(repository, "architecture/tla");

// Official TLA+ tools release asset. The digest is verified on every run, cached or not.
export const TLC = {
  version: "1.7.4",
  sha256: "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88",
};
const tlcUrl = `https://github.com/tlaplus/tlaplus/releases/download/v${TLC.version}/tla2tools.jar`;

/**
 * `expect` is "holds", or the invariant TLC must report as violated. The violated entries are
 * kept counterexamples: if one stops failing, the model no longer describes the old race.
 */
export const CHECKS = [
  { spec: "WriterLock", config: "WriterLock_fix", expect: "holds" },
  { spec: "WriterLock", config: "WriterLock_timed", expect: "holds" },
  { spec: "WriterLock", config: "WriterLock_stall", expect: "MutualExclusion" },
  { spec: "WriterLock", config: "WriterLock_orphan", expect: "MutualExclusion" },
];

/** Returns "holds", the violated invariant's name, or "error" for anything else. */
export function tlcOutcome(status, output) {
  const violated = /^Error: Invariant (\w+) is violated\.$/m.exec(output)?.[1];
  if (violated) return violated;
  if (status === 0 && output.includes("Model checking completed. No error has been found."))
    return "holds";
  return "error";
}

const matchesPin = (bytes) => createHash("sha256").update(bytes).digest("hex") === TLC.sha256;

/** Reuses the cached jar only when its bytes still match the pin; never runs unverified bytes. */
async function verifiedJar() {
  const directory = join(repository, "test-results/tla");
  const path = join(directory, `tla2tools-${TLC.version}.jar`);
  const cached = await readFile(path).catch(() => null);
  if (cached && matchesPin(cached)) return path;
  const response = await fetch(tlcUrl, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`TLC download failed (HTTP ${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!matchesPin(bytes))
    throw new Error("Downloaded TLC does not match its pinned SHA-256; nothing was run");
  // Only bytes that already matched the pin reach the disk, at a fixed path under the
  // repository, through a private file created exclusively and renamed into place.
  await mkdir(directory, { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, bytes, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
  return path;
}

const works = (command, args) => spawnSync(command, args, { stdio: "ignore" }).status === 0;

/** Prefers a local Java; otherwise borrows the JRE in the pinned Structurizr image, offline. */
function tlcCommand(jar, work) {
  const tlc = (jarPath, workPath, specPath) => (check) => [
    "-XX:+UseParallelGC",
    "-cp",
    jarPath,
    "tlc2.TLC",
    "-metadir",
    `${workPath}/states`,
    "-workers",
    "auto",
    "-config",
    `${specPath}/${check.config}.cfg`,
    `${specPath}/${check.spec}.tla`,
  ];
  if (works("java", ["-version"])) {
    const args = tlc(jar, work, specDirectory);
    return (check) => ["java", args(check)];
  }
  if (works("docker", ["info"])) {
    const image = process.env.CODE60_STRUCTURIZR_IMAGE?.trim() || DEFAULT_STRUCTURIZR_IMAGE;
    const args = tlc("/tlc/tla2tools.jar", "/work", "/spec");
    const user = process.getuid ? ["--user", `${process.getuid()}:${process.getgid()}`] : [];
    return (check) => [
      "docker",
      [
        "run",
        "--rm",
        "--network",
        "none",
        ...user,
        "--entrypoint",
        "java",
        "-v",
        `${jar}:/tlc/tla2tools.jar:ro`,
        "-v",
        `${specDirectory}:/spec:ro`,
        "-v",
        `${work}:/work`,
        "-w",
        "/work",
        image,
        ...args(check),
      ],
    ];
  }
  throw new Error("TLC needs Java 11 or newer on PATH, or a running Docker engine");
}

async function runChecks() {
  const jar = await verifiedJar();
  const work = await realpath(await mkdtemp(join(tmpdir(), "code60-tla-")));
  let failures = 0;
  try {
    const command = tlcCommand(jar, work);
    for (const check of CHECKS) {
      const [executable, args] = command(check);
      const started = Date.now();
      const result = spawnSync(executable, args, {
        cwd: work,
        encoding: "utf8",
        timeout: 10 * 60_000,
        maxBuffer: 64 * 1024 * 1024,
      });
      const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
      const outcome = tlcOutcome(result.status, output);
      const states = [...output.matchAll(/(\d+) distinct states found/g)].at(-1)?.[1] ?? "?";
      const seconds = Math.round((Date.now() - started) / 1000);
      const expected =
        check.expect === "holds" ? "all invariants hold" : `${check.expect} counterexample found`;
      if (outcome === check.expect) {
        console.log(`ok   ${check.config}: ${expected} (${states} states, ${seconds}s)`);
      } else {
        failures++;
        console.error(`FAIL ${check.config}: expected ${expected}, got ${outcome}`);
        console.error(output.trimEnd().split("\n").slice(-40).join("\n"));
      }
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  return failures;
}

if (
  process.argv[1] &&
  (await realpath(resolve(process.argv[1])).catch(() => null)) === fileURLToPath(import.meta.url)
) {
  const [command = "check"] = process.argv.slice(2);
  try {
    if (command !== "check") throw new Error("Usage: node scripts/tla.mjs check");
    if (await runChecks()) process.exitCode = 1;
    else console.log("TLA+ models passed.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
