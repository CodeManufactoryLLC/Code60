// Bump one pinned release everywhere Code60 repeats it (KB-OPS-022). Reads the current pin from
// the code, looks up the new release (the newest one unless a version is given), and rewrites
// every copy: versions, download URLs, npm integrity hashes, Node.js archive hashes and the
// Docker base image digest. It edits files only; it commits nothing and never touches a lockfile.
// Run with tsx, which lets it read the pins from src:
//   npm run upkeep:bump -- <target>[@version] [<target>[@version] ...] [--dry-run]
//   npm run upkeep:bump -- --list
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { compareVersions, npmPackage, REQUEST_BUDGET_MS, readPins } from "./upkeep-report.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const NPM = "https://registry.npmjs.org";
const execute = promisify(execFile);

/** Files a bump never rewrites: lockfiles, dated plans, and tests whose pins are made up. */
export const UNTOUCHED = Object.freeze([
  /(^|\/)package-lock\.json$/,
  /^ad-hoc-plans\//,
  /^test\/upkeep-report\.test\.mjs$/,
  /^test\/bump-pin\.test\.mjs$/,
]);

const PROVIDERS = "src/application/provider-artifacts.ts";
const COMPATIBILITY = "src/contracts/compatibility.ts";
const MATRIX = "COMPATIBILITY.md";
const FAKE_PROVIDERS = "test/fixtures/fake-provider-tools.mjs";
const FAKE_CODEX = "test/fixtures/fake-codex-tools.mjs";
const DESKTOP = "scripts/package-desktop.mjs";

/** Catalog providers installed from npm platform packages, with their row in the matrix. */
const NPM_PROVIDERS = {
  claude: { npm: "@anthropic-ai/claude-code", row: "Claude Code" },
  copilot: { npm: "@github/copilot", row: "GitHub Copilot CLI" },
  droid: { npm: "@factory/cli", row: "Factory Droid" },
  opencode: { npm: "opencode-ai", row: "OpenCode" },
};
const SIGN_IN =
  "Run `npx playwright test test/provider-login.e2e.ts test/all-provider-login.e2e.ts` and sign in to the new release by hand once.";

/**
 * Every pin this script can bump. `current` reads the pin, `latest` finds the newest release,
 * and `edit` rewrites the copies through the editor (see `planBump`).
 */
export const TARGETS = Object.freeze({
  ...Object.fromEntries(
    Object.entries(NPM_PROVIDERS).map(([id, { npm, row }]) => [
      id,
      {
        describe: `${row} (${npm} platform archives)`,
        current: (pins) => pins.providers[id]?.version,
        latest: (context) => npmLatest(context, npm),
        edit: (editor, from, to) => providerEdits(editor, id, row, from, to),
        note: SIGN_IN,
      },
    ]),
  ),
  codex: {
    describe: "Codex (@openai/codex, installed by Code60)",
    current: (pins) => pins.codex,
    latest: (context) => npmLatest(context, "@openai/codex"),
    edit: async (editor, from, to) => {
      editor.replace(
        "src/application/codex-provider.ts",
        `MANAGED_CODEX_VERSION = "${from}"`,
        `MANAGED_CODEX_VERSION = "${to}"`,
      );
      editor.everywhere(`@openai/codex@${from}`, `@openai/codex@${to}`);
      editor.everywhere(`providers/codex/${from}`, `providers/codex/${to}`);
      editor.replace(FAKE_CODEX, `version: "${from}"`, `version: "${to}"`);
      editor.replace(FAKE_CODEX, `codex-cli ${from}`, `codex-cli ${to}`);
    },
    note: `The Codex ACP adapter is built for one Codex release line: check its release notes and bump codex-acp in the same change if it needs to move. ${SIGN_IN}`,
  },
  "claude-acp": {
    describe: "Claude ACP adapter (@agentclientprotocol/claude-agent-acp)",
    current: (pins) => pins.adapters.claude.version,
    latest: (context) => npmLatest(context, "@agentclientprotocol/claude-agent-acp"),
    edit: (editor, from, to) => adapterEdits(editor, "claude", from, to),
    note: SIGN_IN,
  },
  "codex-acp": {
    describe: "Codex ACP adapter (@agentclientprotocol/codex-acp)",
    current: (pins) => pins.adapters.codex.version,
    latest: (context) => npmLatest(context, "@agentclientprotocol/codex-acp"),
    edit: (editor, from, to) => adapterEdits(editor, "codex", from, to),
    note: `Check which Codex release this adapter is built for, bump codex with it if needed, and rewrite the notes beside the pin in compatibility.ts and COMPATIBILITY.md. ${SIGN_IN}`,
  },
  playwright: mcpTarget("@playwright/mcp", "Open a chat that uses the browser tool once."),
  context7: mcpTarget(
    "@upstash/context7-mcp",
    "Add Context7 from the MCP templates and call it once.",
  ),
  openspec: {
    describe: "OpenSpec release the plugin is tested with (@fission-ai/openspec)",
    current: (pins) => pins.openspec,
    latest: (context) => npmLatest(context, "@fission-ai/openspec"),
    edit: async (editor, from, to) => {
      editor.replace(
        COMPATIBILITY,
        `OPENSPEC_TESTED_VERSION = "${from}"`,
        `OPENSPEC_TESTED_VERSION = "${to}"`,
      );
      editor.row("`@fission-ai/openspec`", from, to);
    },
    note: "Only a release you have tried: validate, archive and create a change with it before you merge.",
  },
  node: {
    describe: "Node.js the backend, desktop packages and Docker image run on",
    current: (pins) => pins.node,
    latest: (context, from) => nodeLatest(context, from),
    edit: nodeEdits,
    note: "The from-source minimum (nodeRange in src/platform/payload-descriptor.mjs and the `>=… <25` ranges in the docs) is not moved; raise it by hand when older releases are unsafe. Run `npm run test:docker`, and let the Docker and desktop CI jobs check the new runtime.",
  },
});

function mcpTarget(name, check) {
  const key = name === "@playwright/mcp" ? "playwright" : "context7";
  return {
    describe: `Bundled MCP server ${name}`,
    current: (pins) => pins.bundledMcp.find((entry) => entry.name === name)?.version,
    latest: (context) => npmLatest(context, name),
    edit: async (editor, from, to) => {
      editor.everywhere(`${name}@${from}`, `${name}@${to}`);
      editor.row(`\`${name}\``, from, to);
      if (!editor.read(COMPATIBILITY).includes(`${key}: "${name}@${to}"`))
        throw new Error(`${COMPATIBILITY} no longer pins ${name} as BUNDLED_MCP_PACKAGES.${key}`);
    },
    note: check,
  };
}

/** One request with a budget. */
async function json(context, url) {
  const response = await context.fetch(url, {
    headers: { "User-Agent": "code60-upkeep-bump" },
    signal: AbortSignal.timeout(REQUEST_BUDGET_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
  return response.json();
}

async function text(context, url) {
  const response = await context.fetch(url, {
    headers: { "User-Agent": "code60-upkeep-bump" },
    signal: AbortSignal.timeout(REQUEST_BUDGET_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
  return response.text();
}

async function npmLatest(context, name) {
  return (await json(context, `${NPM}/${name}/latest`)).version;
}

/** The newest Node.js release in the pinned major line; a major upgrade is not a pin bump. */
async function nodeLatest(context, from) {
  const major = `v${from.split(".")[0]}.`;
  const release = (await json(context, "https://nodejs.org/dist/index.json")).find((entry) =>
    entry.version.startsWith(major),
  );
  if (!release) throw new Error(`nodejs.org lists no ${major}x release`);
  return release.version.slice(1);
}

/**
 * The npm integrity for the archive at `url`, which must be the tarball npm serves for that
 * release: a package that renamed its archive needs a person, not a substitution.
 */
async function npmIntegrity(context, url, version) {
  const name = npmPackage(url);
  if (!name) throw new Error(`${url} is not an npm registry archive`);
  const { dist } = await json(context, `${NPM}/${name}/${version}`);
  if (dist?.tarball !== url)
    throw new Error(
      `npm serves ${name}@${version} as ${dist?.tarball}, not ${url}; update it by hand`,
    );
  if (!/^sha512-/.test(dist.integrity ?? ""))
    throw new Error(`npm has no sha512 integrity for ${name}@${version}`);
  return dist.integrity;
}

/** Bounds of one `PROVIDER_RELEASES` entry, from `  id: {` to its closing `  },`. */
function entryBounds(source, id, file) {
  const table = source.indexOf("export const PROVIDER_RELEASES");
  const start = table < 0 ? -1 : source.indexOf(`\n  ${id}: {\n`, table);
  const end = start < 0 ? -1 : source.indexOf("\n  },\n", start);
  if (end < 0) throw new Error(`${file} has no "${id}" entry`);
  return [start, end + "\n  },\n".length];
}

async function providerEdits(editor, id, row, from, to) {
  await editor.entry(PROVIDERS, id, async (entry) => {
    if (!entry.includes(`version: "${from}",`))
      throw new Error(`${PROVIDERS}: ${id} is not at ${from}`);
    let next = entry.replace(`version: "${from}",`, `version: "${to}",`);
    const archives = [...next.matchAll(/url: "([^"]+)",\s*integrity:\s*"[^"]+"/g)];
    if (!archives.length) throw new Error(`${PROVIDERS}: ${id} has no archives`);
    for (const [whole, url] of archives) {
      if (!url.includes(from)) throw new Error(`${PROVIDERS}: ${url} does not name ${from}`);
      const moved = url.replaceAll(from, to);
      const integrity = await npmIntegrity(editor.context, moved, to);
      next = next.replace(
        whole,
        whole.replace(url, moved).replace(/"sha\d+-[^"]+"$/, `"${integrity}"`),
      );
    }
    return next;
  });
  editor.row(row, from, to);
  editor.replace(FAKE_PROVIDERS, `  ${id}: "${from}",`, `  ${id}: "${to}",`);
}

async function adapterEdits(editor, id, from, to) {
  const name = `@agentclientprotocol/${id === "claude" ? "claude-agent-acp" : "codex-acp"}`;
  editor.replace(
    COMPATIBILITY,
    `package: "${name}", version: "${from}" }`,
    `package: "${name}", version: "${to}" }`,
  );
  editor.everywhere(`${name}@${from}`, `${name}@${to}`);
  if (id !== "claude") return;
  // The Claude adapter is also downloaded as an archive; its URL follows the pin, its hash does not.
  const url = `${NPM}/${name}/-/${name.split("/")[1]}-${to}.tgz`;
  const integrity = await npmIntegrity(editor.context, url, to);
  const archive = /(adapter: \{[\s\S]*?integrity:\s*)"sha512-[^"]+"/;
  await editor.entry(PROVIDERS, "claude", async (entry) => {
    if (!archive.test(entry)) throw new Error(`${PROVIDERS}: claude has no adapter archive`);
    return entry.replace(archive, `$1"${integrity}"`);
  });
  editor.replace(
    FAKE_PROVIDERS,
    `JSON.stringify({ type: "module", version: "${from}" })`,
    `JSON.stringify({ type: "module", version: "${to}" })`,
  );
}

/** The official archive name for a desktop target (the drift tests hold `nodeArchive` to it). */
export function nodeArchiveName(version, target) {
  const [os, arch] = target.split("-");
  return os === "win32" ? `node-v${version}-win-${arch}.zip` : `node-v${version}-${target}.tar.gz`;
}

async function nodeEdits(editor, from, to) {
  const sums = await text(editor.context, `https://nodejs.org/dist/v${to}/SHASUMS256.txt`);
  const hashes = new Map(
    sums
      .split("\n")
      .map((line) => line.trim().split(/\s+/))
      .filter(([hash, file]) => /^[0-9a-f]{64}$/.test(hash ?? "") && file)
      .map(([hash, file]) => [file, hash]),
  );
  const desktop = await import(pathToFileURL(resolve(editor.root, DESKTOP)).href);
  editor.replace(DESKTOP, `  version: "${from}",`, `  version: "${to}",`);
  for (const [target, old] of Object.entries(desktop.BACKEND_NODE.sha256)) {
    const hash = hashes.get(nodeArchiveName(to, target));
    if (!hash) throw new Error(`nodejs.org lists no ${nodeArchiveName(to, target)} for ${target}`);
    editor.replace(DESKTOP, `"${target}": "${old}"`, `"${target}": "${hash}"`);
  }

  const tag = `${to}-bookworm-slim`;
  const image = (
    await json(editor.context, `https://hub.docker.com/v2/repositories/library/node/tags/${tag}`)
  ).images?.find((entry) => entry.os === "linux" && entry.architecture === "amd64");
  if (!/^sha256:[0-9a-f]{64}$/.test(image?.digest ?? ""))
    throw new Error(`Docker Hub has no linux/amd64 node:${tag}`);
  const base = new RegExp(`node:${literal(from)}-bookworm-slim@sha256:[0-9a-f]{64}`, "g");
  for (const file of ["docker/Dockerfile", ".devcontainer/Dockerfile"]) {
    editor.pattern(file, base, `node:${tag}@${image.digest}`);
    editor.replace(file, `# Node ${from},`, `# Node ${to},`);
  }
  // Tests repeat the whole base image reference: its tag and digest move together everywhere.
  editor.everywhere(base, `node:${tag}@${image.digest}`, { optional: true });

  editor.replace(
    "scripts/package-docker.mjs",
    `versions: { node: "${from}" }`,
    `versions: { node: "${to}" }`,
  );
  editor.everywhere(`node-version: "${from}"`, `node-version: "${to}"`);
  editor.everywhere(`node:${from}-bookworm-slim`, `node:${tag}`);
  editor.everywhere(`Node \`${from}\``, `Node \`${to}\``);
  editor.everywhere(`Node ${from}`, `Node ${to}`);
  editor.everywhere(`Node.js ${from}`, `Node.js ${to}`, { optional: true });
}

const literal = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Tracked text files a bump may rewrite. */
export async function trackedFiles(root = ROOT) {
  const { stdout } = await execute("git", ["ls-files", "-z"], {
    cwd: root,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.split("\0").filter((file) => file && !UNTOUCHED.some((rule) => rule.test(file)));
}

/**
 * Collects every rewrite in memory. Each rule must find what it replaces, so a pin that moved
 * fails the whole bump before anything is written.
 */
function createEditor(context) {
  const contents = new Map();
  const load = (file) => {
    if (!contents.has(file)) {
      const source = context.readText(file);
      contents.set(file, { before: source, after: source });
    }
    return contents.get(file);
  };
  const editor = {
    context,
    root: context.root,
    read: (file) => load(file).after,
    replace(file, from, to, { optional = false } = {}) {
      const entry = load(file);
      if (!entry.after.includes(from)) {
        if (optional) return 0;
        throw new Error(`${file} does not contain ${JSON.stringify(from)}`);
      }
      const count = entry.after.split(from).length - 1;
      entry.after = entry.after.replaceAll(from, to);
      return count;
    },
    pattern(file, regex, to) {
      const entry = load(file);
      const next = entry.after.replace(regex, to);
      if (next === entry.after) throw new Error(`${file} does not match ${regex}`);
      entry.after = next;
    },
    /** Replace `from`, a string or a global pattern, in every tracked text file holding it. */
    everywhere(from, to, { optional = false } = {}) {
      let count = 0;
      for (const file of context.files) {
        const source = contents.get(file)?.after ?? context.readText(file, { skipBinary: true });
        if (typeof from === "string" ? !source?.includes(from) : !(source?.search(from) >= 0))
          continue;
        if (typeof from === "string") count += editor.replace(file, from, to);
        else {
          editor.pattern(file, from, to);
          count += 1;
        }
      }
      if (!count && !optional) throw new Error(`No tracked file contains ${String(from)}`);
    },
    /** A COMPATIBILITY.md table row: the first row naming `marker` states `from` in backticks. */
    row(marker, from, to) {
      const entry = load(MATRIX);
      const lines = entry.after.split("\n");
      const index = lines.findIndex((line) => line.startsWith("|") && line.includes(marker));
      if (index < 0 || !lines[index].includes(`\`${from}\``))
        throw new Error(`${MATRIX} has no row for ${marker} stating \`${from}\``);
      lines[index] = lines[index].replace(`\`${from}\``, `\`${to}\``);
      entry.after = lines.join("\n");
    },
    async entry(file, id, change) {
      const entry = load(file);
      const [start, end] = entryBounds(entry.after, id, file);
      const next = await change(entry.after.slice(start, end));
      entry.after = entry.after.slice(0, start) + next + entry.after.slice(end);
    },
    changed: () =>
      [...contents]
        .filter(([, { before, after }]) => before !== after)
        .map(([file, entry]) => ({ file, ...entry })),
  };
  return editor;
}

/**
 * Lines that still name an old pin after the rewrite: prose and tests a person should read. A
 * version inside an identifier (`SEC-4.5.1`) or after `>=` (a supported minimum) is not a pin.
 */
export function leftovers(files, readText, versions) {
  const found = [];
  const patterns = versions.map(
    (version) => new RegExp(`(?<![\\w.\\-]|>=)${literal(version)}(?![\\w.]*\\d)`),
  );
  for (const file of files) {
    const source = readText(file, { skipBinary: true });
    if (!source) continue;
    source.split("\n").forEach((line, index) => {
      if (patterns.some((pattern) => pattern.test(line)))
        found.push({ file, line: index + 1, text: line.trim().slice(0, 160) });
    });
  }
  return found;
}

/**
 * Plan a bump of each `{ target, from, to }`: the changed files with their new contents, and
 * the lines that still name an old pin. Writes nothing.
 */
export async function planBump(context, bumps) {
  const editor = createEditor(context);
  for (const { target, from, to } of bumps) await TARGETS[target].edit(editor, from, to);
  const changed = editor.changed();
  const after = new Map(changed.map(({ file, after }) => [file, after]));
  const readAfter = (file, options) =>
    after.has(file) ? after.get(file) : context.readText(file, options);
  return {
    changed,
    leftovers: leftovers(
      context.files,
      readAfter,
      bumps.map(({ from }) => from),
    ),
  };
}

/** A context that reads the checkout from disk, caching each file, and fetches for real. */
export async function createContext(root = ROOT, fetch = globalThis.fetch) {
  const files = await trackedFiles(root);
  const cache = new Map();
  return {
    root,
    fetch,
    files,
    readText(file, { skipBinary = false } = {}) {
      if (!cache.has(file)) {
        let source = null;
        try {
          source = readFileSync(resolve(root, file), "utf8");
        } catch {
          source = null;
        }
        cache.set(file, source);
      }
      const source = cache.get(file);
      if (source === null && !skipBinary) throw new Error(`Cannot read ${file}`);
      return skipBinary && source?.includes("\0") ? null : source;
    },
  };
}

/** Parse `target[@version]` requests and settle the version each moves to. */
export async function resolveBumps(context, pins, requests) {
  if (!requests.length) throw new Error(`Name a target: ${Object.keys(TARGETS).join(", ")}`);
  const seen = new Set();
  const bumps = [];
  for (const request of requests) {
    const at = request.indexOf("@");
    const target = at < 0 ? request : request.slice(0, at);
    const wanted = at < 0 ? null : request.slice(at + 1).replace(/^v/, "");
    if (!Object.hasOwn(TARGETS, target))
      throw new Error(
        `Unknown target "${target}"; one of ${Object.keys(TARGETS).join(", ")}. Antigravity and Kiro are bumped by hand.`,
      );
    if (seen.has(target)) throw new Error(`"${target}" is named twice`);
    seen.add(target);
    const from = TARGETS[target].current(pins);
    if (!from) throw new Error(`Cannot read the current ${target} pin`);
    const to = wanted || (await TARGETS[target].latest(context, from));
    if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(to)) throw new Error(`"${to}" is not a release version`);
    const order = compareVersions(to, from);
    if (order === 0) throw new Error(`${target} is already at ${from}`);
    if (order < 0) throw new Error(`${target} ${to} is older than the pinned ${from}`);
    bumps.push({ target, from, to });
  }
  return bumps;
}

export async function main(
  args,
  { root = ROOT, fetch = globalThis.fetch, log = console.log } = {},
) {
  const pins = await readPins(root);
  if (args.includes("--list")) {
    for (const [id, target] of Object.entries(TARGETS))
      log(`${id.padEnd(11)} ${String(target.current(pins)).padEnd(10)} ${target.describe}`);
    return;
  }
  const dryRun = args.includes("--dry-run");
  const context = await createContext(root, fetch);
  const bumps = await resolveBumps(
    context,
    pins,
    args.filter((arg) => !arg.startsWith("--")),
  );
  const { changed, leftovers: lines } = await planBump(context, bumps);
  if (!dryRun)
    await Promise.all(changed.map(({ file, after }) => writeFile(resolve(root, file), after)));

  for (const { target, from, to } of bumps) log(`${target}: ${from} -> ${to}`);
  log(`\n${dryRun ? "Would change" : "Changed"} ${changed.length} files:`);
  for (const { file } of changed) log(`  ${file}`);
  if (lines.length) {
    log("\nStill naming an old pin (rewrite by hand where it describes the new release):");
    for (const { file, line, text: content } of lines) log(`  ${file}:${line}  ${content}`);
  }
  log("\nNext:");
  for (const { target } of bumps) log(`  - ${target}: ${TARGETS[target].note}`);
  log("  - Run `npm run generate:capabilities && npm run kb:check`, then `npm run check`.");
  log(
    '  - After checking the release by hand, update the "Last verified" date in COMPATIBILITY.md.',
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : "pin bump failed");
    process.exitCode = 1;
  });
}
