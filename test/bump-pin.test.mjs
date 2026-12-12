import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  createContext,
  leftovers,
  main,
  nodeArchiveName,
  planBump,
  resolveBumps,
  TARGETS,
  trackedFiles,
  UNTOUCHED,
} from "../scripts/bump-pin.mjs";
import { BACKEND_NODE, DESKTOP_TARGETS, nodeArchive } from "../scripts/package-desktop.mjs";
import { readPins } from "../scripts/upkeep-report.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const NPM = "https://registry.npmjs.org";
const NEXT = "99.0.0";
const NEXT_NODE = "24.99.0";
const AMD64 = `sha256:${"a".repeat(64)}`;
const sha = (value) => createHash("sha256").update(value).digest("hex");
const integrity = (name) => `sha512-${Buffer.from(`fake ${name}`).toString("base64")}`;

/**
 * A registry where every package's newest release is NEXT, Node.js has a newer 24.x and a 25,
 * and Docker Hub serves an amd64 and an arm64 image. `tarballFor` can make npm disagree.
 */
function network({
  tarballFor = (name, version) => `${NPM}/${name}/-/${name.split("/").at(-1)}-${version}.tgz`,
} = {}) {
  const requested = [];
  const fetch = async (url) => {
    requested.push(url);
    const reply = (body, ok = true) => ({
      ok,
      status: ok ? 200 : 404,
      json: async () => body,
      text: async () => body,
    });
    if (url === "https://nodejs.org/dist/index.json")
      return reply([{ version: "v25.1.0" }, { version: `v${NEXT_NODE}` }, { version: "v24.22.0" }]);
    if (url === `https://nodejs.org/dist/v${NEXT_NODE}/SHASUMS256.txt`)
      return reply(
        DESKTOP_TARGETS.map((target) => nodeArchiveName(NEXT_NODE, target))
          .map((file) => `${sha(file)}  ${file}`)
          .join("\n"),
      );
    if (url.startsWith("https://hub.docker.com/"))
      return reply({
        images: [
          { os: "linux", architecture: "arm64", digest: `sha256:${"b".repeat(64)}` },
          { os: "linux", architecture: "amd64", digest: AMD64 },
        ],
      });
    const npm = /^https:\/\/registry\.npmjs\.org\/((?:@[^/]+\/)?[^/]+)\/([^/]+)$/.exec(url);
    if (npm && npm[2] === "latest") return reply({ version: NEXT });
    if (npm)
      return reply({ dist: { tarball: tarballFor(npm[1], npm[2]), integrity: integrity(npm[1]) } });
    return reply({}, false);
  };
  return { fetch, requested };
}

const target = (id, to = id === "node" ? NEXT_NODE : NEXT) => ({ target: id, to });

describe("pin bump", () => {
  it("reads every pin it can bump from the code", async () => {
    const pins = await readPins();
    for (const [id, entry] of Object.entries(TARGETS))
      expect(entry.current(pins), id).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("names Node.js archives the way the desktop packages download them", () => {
    for (const id of DESKTOP_TARGETS)
      expect(nodeArchiveName(BACKEND_NODE.version, id)).toBe(nodeArchive(id).name);
  });

  it("never rewrites lockfiles, dated plans or its own fixtures", async () => {
    const files = await trackedFiles(ROOT);
    expect(files).toContain("COMPATIBILITY.md");
    expect(files).not.toContain("package-lock.json");
    expect(files.some((file) => file.startsWith("ad-hoc-plans/"))).toBe(false);
    for (const rule of UNTOUCHED) expect(files.some((file) => rule.test(file))).toBe(false);
  });

  it("moves to the newest release, or the one asked for, and never backwards", async () => {
    const pins = await readPins();
    const { fetch } = network();
    const context = { fetch };
    expect(await resolveBumps(context, pins, ["copilot", "node", "playwright@v0.0.900"])).toEqual([
      { target: "copilot", from: pins.providers.copilot.version, to: NEXT },
      { target: "node", from: pins.node, to: NEXT_NODE },
      { target: "playwright", from: pins.bundledMcp[0].version, to: "0.0.900" },
    ]);
    const refused = (requests) => resolveBumps(context, pins, requests);
    await expect(refused([])).rejects.toThrow(/Name a target/);
    await expect(refused(["kiro"])).rejects.toThrow(/Kiro are bumped by hand/);
    await expect(refused(["codex", "codex@1.0.0"])).rejects.toThrow(/named twice/);
    await expect(refused([`codex@${pins.codex}`])).rejects.toThrow(/already at/);
    await expect(refused(["codex@0.0.1"])).rejects.toThrow(/older than/);
    await expect(refused(["codex@latest"])).rejects.toThrow(/not a release version/);
  });

  it("rewrites every copy of every pin, with hashes from the registries", async () => {
    const pins = await readPins();
    const { fetch } = network();
    const context = await createContext(ROOT, fetch);
    const bumps = Object.keys(TARGETS).map((id) => ({
      ...target(id),
      from: TARGETS[id].current(pins),
    }));
    const { changed } = await planBump(context, bumps);
    const after = Object.fromEntries(changed.map(({ file, after: text }) => [file, text]));

    for (const { file } of changed)
      expect(
        UNTOUCHED.some((rule) => rule.test(file)),
        file,
      ).toBe(false);
    const artifacts = after["src/application/provider-artifacts.ts"];
    for (const id of ["claude", "copilot", "droid", "opencode"]) {
      const release = pins.providers[id];
      for (const archive of Object.values(release.archives)) {
        const url = archive.url.replaceAll(release.version, NEXT);
        expect(artifacts).toContain(`url: "${url}"`);
        expect(artifacts).not.toContain(archive.integrity);
      }
    }
    expect(artifacts).toContain(integrity("@agentclientprotocol/claude-agent-acp"));
    // Providers that are not downloaded from npm are left alone.
    expect(artifacts).toContain(`version: "${pins.providers.kiro.version}"`);

    for (const id of DESKTOP_TARGETS)
      expect(after["scripts/package-desktop.mjs"]).toContain(
        `"${id}": "${sha(nodeArchiveName(NEXT_NODE, id))}"`,
      );
    for (const file of [
      "docker/Dockerfile",
      ".devcontainer/Dockerfile",
      "test/docker-distribution.test.mjs",
    ])
      expect(after[file]).toContain(`node:${NEXT_NODE}-bookworm-slim@${AMD64}`);

    expect(after["mcp.default.json"]).toContain(`@playwright/mcp@${NEXT}`);
    expect(after["src/contracts/compatibility.ts"]).toContain(
      `OPENSPEC_TESTED_VERSION = "${NEXT}"`,
    );
    expect(after["src/application/codex-provider.ts"]).toContain(
      `MANAGED_CODEX_VERSION = "${NEXT}"`,
    );
    // The supported minimum is a separate decision from the pinned runtime.
    expect(after["COMPATIBILITY.md"]).toContain(">=24.22.0 <25");

    for (const [name, version] of [
      ["@openai/codex", pins.codex],
      ["@agentclientprotocol/codex-acp", pins.adapters.codex.version],
      ...pins.bundledMcp.map(({ name: pkg, version: pinned }) => [pkg, pinned]),
    ])
      for (const file of context.files) {
        const text = after[file] ?? context.readText(file, { skipBinary: true });
        expect(
          text?.includes(`${name}@${version}`),
          `${file} still pins ${name}@${version}`,
        ).toBeFalsy();
      }
  });

  it("stops before writing when npm serves a different archive than the pin expects", async () => {
    const pins = await readPins();
    const { fetch } = network({
      tarballFor: (name, version) => `${NPM}/${name}/-/renamed-${version}.tgz`,
    });
    const context = await createContext(ROOT, fetch);
    await expect(
      planBump(context, [{ target: "droid", from: pins.providers.droid.version, to: NEXT }]),
    ).rejects.toThrow(/update it by hand/);

    await expect(main(["droid", "--dry-run"], { fetch, log: () => {} })).rejects.toThrow(
      /update it by hand/,
    );
  });

  it("fails when a copy it rewrites has moved", async () => {
    const pins = await readPins();
    const real = await createContext(ROOT, network().fetch);
    const context = {
      ...real,
      readText: (file, options) =>
        file === "test/fixtures/fake-provider-tools.mjs" ? "" : real.readText(file, options),
    };
    await expect(
      planBump(context, [{ target: "copilot", from: pins.providers.copilot.version, to: NEXT }]),
    ).rejects.toThrow(/fake-provider-tools\.mjs does not contain/);
  });

  it("reports a dry run without writing", async () => {
    const lines = [];
    const before = await readFile(`${ROOT}mcp.default.json`, "utf8");
    await main(["context7", "--dry-run"], {
      fetch: network().fetch,
      log: (line) => lines.push(line),
    });
    expect(lines.join("\n")).toMatch(/Would change \d+ files:\n {2}mcp\.default\.json/);
    expect(await readFile(`${ROOT}mcp.default.json`, "utf8")).toBe(before);
  });

  it("lists lines that still name an old pin, but not identifiers or minimums", () => {
    const text = {
      "a.md": "Tested with 1.14.2.\nNot 1.14.20 or v1.14.2x\n`SEC-1.14.2`\nNode `>=1.14.2 <25`\n",
    };
    expect(leftovers(["a.md"], (file) => text[file], ["1.14.2"])).toEqual([
      { file: "a.md", line: 1, text: "Tested with 1.14.2." },
    ]);
  });
});
