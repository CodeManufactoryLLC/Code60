import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  ADVISORY_PACKAGES,
  collectRows,
  compareVersions,
  EXPECTED_APP_PERMISSIONS,
  npmPackage,
  quarantineChecks,
  readPins,
  renderReport,
  runtimePackages,
  splitPackage,
} from "../scripts/upkeep-report.mjs";

const NOW = Date.parse("2026-12-12T00:00:00Z");
const tarball = (name) =>
  `https://registry.npmjs.org/${name}/-/${name.split("/").at(-1)}-1.0.0.tgz`;

/** Pins small enough to read at a glance; the shapes match `readPins`. */
const PINS = {
  providers: {
    claude: {
      version: "2.0.0",
      archives: { "linux-x64": { url: tarball("@anthropic-ai/claude-code-linux-x64") } },
      adapter: { url: tarball("@agentclientprotocol/claude-agent-acp") },
    },
    kiro: { version: "3.5.0", archives: { "linux-x64": { url: "https://kiro.example/cli.tgz" } } },
  },
  codex: "0.171.0",
  adapters: { claude: { package: "@agentclientprotocol/claude-agent-acp", version: "0.110.1" } },
  bundledMcp: [{ name: "@playwright/mcp", version: "0.0.84" }],
  openspec: "1.14.2",
  mcpProtocol: "2025-11-25",
  acpProtocols: [1],
  githubApiVersion: "2022-11-28",
  githubApp: "code60-github-plugin",
  node: "24.22.0",
  nodeArchives: ["https://nodejs.org/dist/v24.22.0/node-v24.22.0-linux-x64.tar.gz"],
  gitleaks: "8.30.1",
  tla: "1.7.4",
  structurizr: "2026.10.26",
  openRouterModel: "anthropic/claude-haiku-5.5",
  quarantine: [{ file: "test/a.test.ts", issue: "#1", expires: "2026-12-30" }],
};

/** A fake network: each route answers a JSON body or a status; anything else is a 404. */
function network(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    const match = Object.entries(routes).find(([prefix]) => url.startsWith(prefix));
    const answer = match?.[1];
    if (answer instanceof Error) throw answer;
    if (typeof answer === "number") return new Response(null, { status: answer });
    if (answer === undefined)
      return new Response(null, { status: init.method === "HEAD" ? 200 : 404 });
    return Response.json(typeof answer === "function" ? answer(init) : answer);
  };
  return { fetch, calls };
}

const NPM = "https://registry.npmjs.org/";
const GH = "https://api.github.com/";
const healthy = {
  [`${NPM}@anthropic-ai/claude-code-linux-x64/latest`]: { version: "2.0.0" },
  [`${NPM}@openai/codex/latest`]: { version: "0.171.0" },
  [`${NPM}@agentclientprotocol/claude-agent-acp/latest`]: { version: "0.110.1" },
  [`${NPM}@playwright/mcp/latest`]: { version: "0.0.84" },
  [`${NPM}@fission-ai/openspec/latest`]: { version: "1.14.2" },
  [`${GH}repos/gitleaks/gitleaks/releases/latest`]: { tag_name: "v8.30.1" },
  [`${GH}repos/tlaplus/tlaplus/releases/latest`]: { tag_name: "v1.7.4" },
  "https://hub.docker.com/v2/repositories/structurizr/": {
    results: [{ name: "latest" }, { name: "2026.10.26" }, { name: "2026.10.26-noble" }],
  },
  "https://nodejs.org/dist/index.json": [
    { version: "v24.22.0", security: false },
    { version: "v22.99.0", security: true },
  ],
  [`${GH}repos/modelcontextprotocol/`]: [{ name: "2025-11-25" }, { name: "2026-01-01-RC" }],
  [`${GH}repos/agentclientprotocol/`]: [{ tag_name: "schema-v1.38.0" }, { tag_name: "v1.25.0" }],
  [`${GH}versions`]: ["2022-11-28"],
  "https://api.osv.dev/v1/querybatch": { results: [] },
  [`${GH}apps/code60-github-plugin`]: { permissions: { ...EXPECTED_APP_PERMISSIONS }, events: [] },
  "https://openrouter.ai/api/v1/models": { data: [{ id: "anthropic/claude-haiku-5.5" }] },
  "https://hub.docker.com/v2/repositories/mjholliday/code60/": {
    last_updated: "2026-12-10T01:00:00Z",
  },
  [`${GH}repos/owner/repo/git/matching-refs/heads/next/`]: [],
};
const context = (fetch, extra = {}) => ({
  fetch,
  token: "",
  repo: "owner/repo",
  now: NOW,
  ...extra,
});
const statuses = (rows) => Object.fromEntries(rows.map((entry) => [entry.item, entry.status]));

describe("upkeep report", () => {
  it("orders versions, prereleases before their release", () => {
    expect(compareVersions("v1.10.0", "1.9.9")).toBe(1);
    expect(compareVersions("2.0.0-beta.7", "2.0.0")).toBe(-1);
    expect(compareVersions("2.0.0", "2.0.0-beta.7")).toBe(1);
    expect(compareVersions("2.0.0-beta.2", "2.0.0-beta.7")).toBe(-1);
    expect(compareVersions("1.2", "1.2.0")).toBe(0);
    expect(splitPackage("@playwright/mcp@0.0.84")).toEqual({
      name: "@playwright/mcp",
      version: "0.0.84",
    });
    expect(npmPackage(tarball("@factory/cli-linux-x64"))).toBe("@factory/cli-linux-x64");
    expect(npmPackage(tarball("opencode-linux-x64"))).toBe("opencode-linux-x64");
    expect(npmPackage("https://storage.googleapis.com/a/b.tgz")).toBeNull();
  });

  it("reports everything current when nothing changed", async () => {
    const rows = await collectRows(context(network(healthy).fetch), PINS);
    const notCurrent = rows.filter((entry) => entry.status !== "ok").map((entry) => entry.item);
    // A provider outside npm can only be checked by hand.
    expect(notCurrent).toEqual(["kiro"]);
    expect(statuses(rows)["next/* branches"]).toBe("ok");
  });

  it("flags newer releases, protocol revisions, Node.js security releases and stale branches", async () => {
    const { fetch } = network({
      ...healthy,
      [`${NPM}@anthropic-ai/claude-code-linux-x64/latest`]: { version: "2.0.1" },
      [`${GH}repos/tlaplus/tlaplus/releases/latest`]: { tag_name: "v1.8.0" },
      "https://hub.docker.com/v2/repositories/structurizr/": { results: [{ name: "2026.12.01" }] },
      "https://nodejs.org/dist/index.json": [
        { version: "v24.23.0", security: false },
        { version: "v24.22.3", security: true },
      ],
      [`${GH}repos/modelcontextprotocol/`]: [{ name: "2026-07-28" }],
      [`${GH}versions`]: ["2026-03-10", "2022-11-28"],
      [`${GH}repos/owner/repo/git/matching-refs/heads/next/`]: [{ ref: "refs/heads/next/1.0" }],
      [`${GH}repos/owner/repo/compare/next%2F1.0...main`]: { ahead_by: 12 },
    });
    const rows = await collectRows(context(fetch), PINS);
    const by = statuses(rows);
    expect(by.claude).toBe("update");
    expect(by["TLA+ tools"]).toBe("update");
    expect(by["Structurizr image"]).toBe("update");
    expect(by["MCP revision"]).toBe("update");
    expect(by["GitHub REST API version"]).toBe("update");
    expect(by["next/1.0"]).toBe("update");
    const node = rows.find((entry) => entry.item === "Node.js 24");
    expect(node).toMatchObject({ status: "attention", latest: "24.23.0" });
    expect(node.note).toContain("v24.22.3");
    // Attention sorts first.
    expect(rows[0].status).toBe("attention");
  });

  it("treats a released ACP major as attention and a preview as a note", async () => {
    const preview = await collectRows(
      context(
        network({
          ...healthy,
          [`${GH}repos/agentclientprotocol/`]: [
            { tag_name: "schema-v2.0.0-beta.7" },
            { tag_name: "schema-v1.38.0" },
          ],
        }).fetch,
      ),
      PINS,
    );
    expect(preview.find((entry) => entry.item === "ACP version")).toMatchObject({
      status: "ok",
      note: "ACP 2 in preview (schema 2.0.0-beta.7)",
    });
    const released = await collectRows(
      context(
        network({
          ...healthy,
          [`${GH}repos/agentclientprotocol/`]: [{ tag_name: "schema-v2.0.0" }],
        }).fetch,
      ),
      PINS,
    );
    expect(statuses(released)["ACP version"]).toBe("attention");
  });

  it("flags advisories, app permission drift, broken downloads and a retired model", async () => {
    const { fetch, calls } = network({
      ...healthy,
      "https://api.osv.dev/v1/querybatch": (init) => ({
        results: JSON.parse(init.body).queries.map((query) =>
          query.package.name === "@playwright/mcp"
            ? { vulns: [{ id: "GHSA-1" }, { id: "GHSA-2" }] }
            : {},
        ),
      }),
      [`${GH}apps/code60-github-plugin`]: {
        permissions: { ...EXPECTED_APP_PERMISSIONS, administration: "write" },
        events: ["push"],
      },
      "https://nodejs.org/dist/v24.22.0/": 404,
      "https://openrouter.ai/api/v1/models": { data: [{ id: "anthropic/claude-haiku-6" }] },
    });
    const rows = await collectRows(context(fetch), PINS);
    expect(rows.find((entry) => entry.area === "Advisories")).toMatchObject({
      status: "attention",
      item: "@playwright/mcp",
      note: "GHSA-1, GHSA-2",
    });
    const app = rows.find((entry) => entry.item === "GitHub App code60-github-plugin");
    expect(app.status).toBe("attention");
    expect(app.note).toContain("administration: write (expected none)");
    expect(app.note).toContain("webhook events: push");
    expect(rows.find((entry) => entry.item === "Pinned download")?.note).toContain("HTTP 404");
    expect(statuses(rows)["OpenRouter default model"]).toBe("attention");
    // The OSV query covers every package installed at run time.
    const osv = JSON.parse(calls.find((call) => call.url.includes("osv.dev")).init.body);
    expect(osv.queries.map((query) => query.package.name)).toEqual(
      runtimePackages(PINS).map((pin) => pin.name),
    );
  });

  it("reports what it could not check and keeps going", async () => {
    const { fetch } = network({
      ...healthy,
      "https://nodejs.org/dist/index.json": new Error("network down"),
      [`${NPM}@openai/codex/latest`]: 503,
      "https://api.osv.dev/v1/querybatch": 500,
      [`${GH}apps/code60-github-plugin`]: 404,
      [`${GH}repos/owner/repo/git/matching-refs/heads/next/`]: 403,
    });
    const rows = await collectRows(context(fetch), PINS);
    const by = statuses(rows);
    expect(by["Node.js"]).toBe("unknown");
    expect(by.codex).toBe("unknown");
    expect(by["Run-time packages"]).toBe("unknown");
    expect(by["GitHub App code60-github-plugin"]).toBe("unknown");
    expect(by["next/* branches"]).toBe("unknown");
    expect(rows.find((entry) => entry.item === "codex")?.note).toBe(
      "HTTP 503 from registry.npmjs.org",
    );
    const unnamed = await collectRows(context(fetch, { repo: "" }), PINS);
    expect(statuses(unnamed)["next/* branches"]).toBe("unknown");
  });

  it("sends the GitHub token only to api.github.com", async () => {
    const { fetch, calls } = network(healthy);
    await collectRows(context(fetch, { token: "secret-token" }), PINS);
    for (const call of calls) {
      const authorized = call.init.headers?.Authorization === "Bearer secret-token";
      expect(authorized, call.url).toBe(call.url.startsWith("https://api.github.com/"));
    }
  });

  it("lists quarantined tests close to expiry", () => {
    const entries = [
      { file: "a.test.ts", issue: "#1", expires: "2026-12-17" },
      { file: "b.test.ts", issue: "#2", expires: "2026-12-30" },
    ];
    expect(quarantineChecks(entries, NOW).map((entry) => entry.item)).toEqual([
      "Quarantine: a.test.ts",
    ]);
    expect(quarantineChecks(entries.slice(1), NOW)[0].status).toBe("ok");
  });

  it("renders one table with counts and escaped cells", () => {
    const text = renderReport(
      [
        {
          status: "attention",
          area: "A",
          item: "x|y\\",
          pinned: "1",
          latest: "2",
          note: "two\nlines",
        },
        { status: "ok", area: "B", item: "z", pinned: "", latest: "", note: "" },
      ],
      NOW,
    );
    expect(text).toContain("Generated 2026-12-12");
    expect(text).toContain(
      "**1 need attention, 0 have an update, 0 could not be checked, 1 are current.**",
    );
    expect(text).toContain("| Needs attention | A | x\\|y\\\\ | 1 | 2 | two lines |");
  });

  it("reads the real pins from the code that defines them", async () => {
    const pins = await readPins();
    expect(Object.keys(pins.providers).length).toBeGreaterThan(3);
    for (const [id, release] of Object.entries(pins.providers)) {
      const url = (release.archives["linux-x64"] ?? Object.values(release.archives)[0]).url;
      // Every npm-hosted provider needs a package to look advisories up under.
      if (npmPackage(url)) expect(ADVISORY_PACKAGES[id], id).toBeDefined();
    }
    expect(pins.bundledMcp.map((pin) => pin.name)).toContain("@playwright/mcp");
    expect(pins.node).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pins.nodeArchives.every((url) => url.includes(`v${pins.node}`))).toBe(true);
    expect(pins.structurizr).toMatch(/^\d{4}\.\d{2}\.\d{2}$/);
    expect(pins.openRouterModel).toMatch(/^[\w-]+\/[\w.-]+$/);
    expect(pins.githubApp).toBe("code60-github-plugin");
  });

  it("runs weekly with read access and writes only its issue", async () => {
    const workflow = parse(
      await readFile(new URL("../.github/workflows/upkeep-report.yml", import.meta.url), "utf8"),
    );
    expect(workflow.permissions).toEqual({ contents: "read", issues: "write" });
    expect(workflow.on.schedule).toHaveLength(1);
    expect(workflow.on).toHaveProperty("workflow_dispatch");
    const steps = workflow.jobs.report.steps;
    expect(steps[0].with["persist-credentials"]).toBe(false);
    expect(steps.map((step) => step.run ?? "").join("\n")).toContain("npm run upkeep:report");
    expect(JSON.stringify(steps)).not.toMatch(/secrets\./);
  });
});
