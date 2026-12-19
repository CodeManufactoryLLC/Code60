// Keeps COMPATIBILITY.md in step with the code it describes (CON-7.1.3 to CON-7.1.5).
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MANAGED_CODEX_VERSION } from "../src/application/codex-provider.js";
import { PROVIDER_RELEASES } from "../src/application/provider-artifacts.js";
import { PROVIDERS } from "../src/application/provider-catalog.js";
import {
  ACP_ADAPTER_PINS,
  ACP_PROTOCOL_VERSIONS,
  CODE_MODE_SUPPORT,
  codeModeApplies,
  GITHUB_REST_API_VERSION,
  gitVersionSupported,
  MCP_PROTOCOL_VERSION,
  MCP_PROTOCOL_VERSIONS,
  MINIMUM_GIT_RELEASE,
} from "../src/contracts/index.js";
import { nodeRange } from "../src/platform/payload-descriptor.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name: string) => readFileSync(resolve(ROOT, name), "utf8");
const MATRIX = read("COMPATIBILITY.md");
const PKG = JSON.parse(read("package.json")) as {
  version: string;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};

/** Table rows as trimmed cells, keyed by the table's header row. */
function tables(markdown: string): { header: string[]; rows: string[][] }[] {
  const result: { header: string[]; rows: string[][] }[] = [];
  const lines = markdown.split("\n");
  const cells = (line: string) =>
    line
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((cell) => cell.trim());
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const divider = lines[index + 1] ?? "";
    if (!line.startsWith("|") || !/^\|(?:\s*:?-+:?\s*\|)+$/.test(divider.trim())) continue;
    const table = { header: cells(line), rows: [] as string[][] };
    index += 2;
    while ((lines[index] ?? "").startsWith("|")) table.rows.push(cells(lines[index++] ?? ""));
    result.push(table);
  }
  return result;
}

const TABLES = tables(MATRIX);

/** The single row whose first cell contains `label`. */
function row(label: string): string {
  const matches = TABLES.flatMap((table) => table.rows).filter((cells) =>
    (cells[0] ?? "").includes(label),
  );
  expect(matches, `exactly one matrix row for "${label}"`).toHaveLength(1);
  return (matches[0] ?? []).join(" | ");
}

const code = (value: string | number) => `\`${value}\``;

// Matrix row label for each catalog provider. A new provider fails until it is added here and to the page.
const PROVIDER_ROWS: Record<string, string> = {
  code60: "Code60 Agent",
  antigravity: "Antigravity",
  claude: "Claude Code",
  codex: "Codex",
  copilot: "GitHub Copilot CLI",
  droid: "Factory Droid",
  kiro: "Kiro",
  opencode: "OpenCode",
};

describe("COMPATIBILITY.md", () => {
  it("describes the current Code60 version and has a valid verification date", () => {
    expect(MATRIX).toContain(`describes Code60 ${code(PKG.version)}`);
    const date = /^Last verified: (\d{4}-\d{2}-\d{2})\.$/m.exec(MATRIX)?.[1];
    expect(date, "a 'Last verified: YYYY-MM-DD.' line").toBeDefined();
    expect(Number.isNaN(Date.parse(`${date}T00:00:00Z`))).toBe(false);
    expect(Date.parse(`${date}T00:00:00Z`)).toBeLessThanOrEqual(Date.now());
  });

  it("states every supported ACP and MCP protocol version", () => {
    const acp = row("Agent Client Protocol");
    for (const version of ACP_PROTOCOL_VERSIONS) expect(acp).toContain(code(version));
    const server = row("Model Context Protocol");
    for (const version of MCP_PROTOCOL_VERSIONS) expect(server).toContain(code(version));
    expect(server).toContain(`${code(MCP_PROTOCOL_VERSION)} (preferred)`);
    const sdk = PKG.dependencies["@modelcontextprotocol/sdk"]?.replace(/^[\^~]/, "");
    expect(row("MCP, connectors")).toContain(`MCP SDK ${sdk}`);
    const github = row("GitHub REST API");
    expect(github).toContain(code(GITHUB_REST_API_VERSION));
    expect(github).toContain(`Octokit core ${PKG.dependencies["@octokit/core"]}`);
  });

  it("lists every catalog provider with its pinned release and launch command", () => {
    expect(Object.keys(PROVIDER_ROWS).sort()).toEqual(PROVIDERS.map((p) => p.id).sort());
    for (const provider of PROVIDERS) {
      const text = row(PROVIDER_ROWS[provider.id] ?? provider.id);
      const release = PROVIDER_RELEASES[provider.id];
      if (release) expect(text, provider.id).toContain(code(release.version));
      if (provider.command[0] !== "npx" && provider.id !== "code60")
        expect(text, provider.id).toContain(code(provider.command.join(" ")));
    }
    expect(row("Codex")).toContain(code(`@openai/codex@${MANAGED_CODEX_VERSION}`));
    for (const [id, pin] of Object.entries(ACP_ADAPTER_PINS))
      expect(row(PROVIDER_ROWS[id] ?? id)).toContain(code(`${pin.package}@${pin.version}`));
  });

  it("states where Code Mode stands for every catalog provider", () => {
    const words = { on: "On", own: "Its own", unverified: "Not yet verified" } as const;
    expect(Object.keys(CODE_MODE_SUPPORT).sort()).toEqual(PROVIDERS.map((p) => p.id).sort());
    for (const provider of PROVIDERS) {
      const support = CODE_MODE_SUPPORT[provider.id];
      if (!support) throw new Error(`no Code Mode entry for ${provider.id}`);
      expect(codeModeApplies(provider.id), provider.id).toBe(support === "on");
      const cells = row(PROVIDER_ROWS[provider.id] ?? provider.id).split(" | ");
      expect(cells, provider.id).toContain(words[support]);
    }
    // A harness outside the catalog has had no smoke run, so it keeps direct servers.
    expect(codeModeApplies("my-own-agent")).toBe(false);
    expect(codeModeApplies("toString")).toBe(false);
    expect(row("Any other ACP agent").split(" | ")).toContain("Off");
  });

  it("states the minimum Git and compares versions against it", () => {
    expect(MATRIX).toContain(`**Git:** required, version ${code(MINIMUM_GIT_RELEASE)} or newer`);
    expect(gitVersionSupported("git version 2.34.1")).toBe(false);
    expect(gitVersionSupported("git version 2.35.9")).toBe(false);
    expect(gitVersionSupported(`git version ${MINIMUM_GIT_RELEASE}`)).toBe(true);
    expect(gitVersionSupported("git version 2.36")).toBe(true);
    expect(gitVersionSupported("git version 2.47.0.windows.1")).toBe(true);
    expect(gitVersionSupported("git version 3.0.0")).toBe(true);
    expect(gitVersionSupported("git version 1.99.9")).toBe(false);
    expect(gitVersionSupported("not a version")).toBeNull();
  });

  it("states the pinned bundled MCP servers", () => {
    const config = JSON.parse(read("mcp.default.json")) as {
      servers: Record<string, { args?: string[] }>;
    };
    const pins = Object.values(config.servers)
      .flatMap((server) => server.args ?? [])
      .map((arg) => /^(@?[^@\s]+)@(\d[^\s]*)$/.exec(arg))
      .filter((match): match is RegExpExecArray => match !== null);
    expect(pins.length).toBeGreaterThan(0);
    for (const [, name, version] of pins) {
      expect(row(code(name ?? ""))).toContain(code(version ?? ""));
    }
  });

  it("states the Docker base image and the source Node.js range", () => {
    const node = /^FROM .*node:(\d+\.\d+\.\d+)-/m.exec(read("docker/Dockerfile"))?.[1];
    expect(node).toBeDefined();
    expect(row("Docker image")).toContain(`Node ${code(node ?? "")}`);
    expect(row("Linux x64 or macOS on Apple Silicon (arm64), from source")).toContain(
      code(nodeRange),
    );
    expect(row("macOS on Apple Silicon")).toContain(code(nodeRange));
  });

  it("states the Electron release the desktop packages are built with", () => {
    const electron = PKG.devDependencies.electron;
    expect(electron, "an exact Electron pin in package.json").toMatch(/^\d+\.\d+\.\d+$/);
    const stated = [...MATRIX.matchAll(/Electron `([^`]+)`/g)].map((match) => match[1]);
    expect(stated.length).toBeGreaterThan(0);
    for (const version of stated) expect(version).toBe(electron);
  });

  it("names evidence for every Tier 1 and Tier 2 row (CON-7.1.4)", () => {
    const withEvidence = TABLES.filter(
      (table) => table.header.includes("Tier") && table.header.includes("Evidence"),
    );
    expect(withEvidence.length).toBeGreaterThan(0);
    for (const table of withEvidence) {
      const tier = table.header.indexOf("Tier");
      const evidence = table.header.indexOf("Evidence");
      for (const cells of table.rows)
        if (["1", "2"].includes(cells[tier] ?? ""))
          expect(cells[evidence], `evidence for "${cells[0]}"`).not.toBe("");
    }
  });
});
