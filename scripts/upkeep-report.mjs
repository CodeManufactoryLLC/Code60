// Weekly upkeep report (KB-OPS-022). Compares Code60's pins with the newest releases, looks up
// advisories for packages Code60 installs at run time (which `npm audit` never sees), and probes
// the outside services it depends on. Read-only: it changes nothing, and it sends the optional
// GitHub token only to api.github.com. Run with tsx, which lets it read the pins from src:
//   npm run upkeep:report [-- --out report.md] [-- --repo owner/name]
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
/** Each outside request gets this long; a slow service is reported, never waited on. */
export const REQUEST_BUDGET_MS = 15_000;
/** Quarantined tests that expire within this many days are listed. */
export const QUARANTINE_NOTICE_DAYS = 7;
const GITHUB_API = "https://api.github.com";

export const STATUS = Object.freeze({
  attention: "Needs attention",
  update: "Update available",
  unknown: "Could not check",
  ok: "Current",
});
const ORDER = ["attention", "update", "unknown", "ok"];

/** The package to look up advisories for: the platform archives Code60 pins share one. */
export const ADVISORY_PACKAGES = Object.freeze({
  claude: "@anthropic-ai/claude-code",
  copilot: "@github/copilot",
  droid: "@factory/cli",
  opencode: "opencode-ai",
});

/** What the Code60 GitHub App needs for `SEC-4.5.4` (reads, comments, merges, reruns). */
export const EXPECTED_APP_PERMISSIONS = Object.freeze({
  actions: "write",
  checks: "read",
  contents: "write",
  issues: "write",
  metadata: "read",
  pull_requests: "write",
  statuses: "read",
});

/** Order dotted versions ("v1.2.3", "1.2.3-beta.1"); a prerelease sorts before its release. */
export function compareVersions(left, right) {
  const parse = (value) => {
    const [core, pre] = String(value).replace(/^v/, "").split("-", 2);
    return { parts: core.split(".").map((part) => Number(part) || 0), pre: pre ?? null };
  };
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < Math.max(a.parts.length, b.parts.length); index++) {
    const difference = (a.parts[index] ?? 0) - (b.parts[index] ?? 0);
    if (difference) return Math.sign(difference);
  }
  if (a.pre === b.pre) return 0;
  if (a.pre === null) return 1;
  if (b.pre === null) return -1;
  return a.pre < b.pre ? -1 : 1;
}

/** The npm package a registry tarball URL belongs to, or null for any other host. */
export function npmPackage(url) {
  return /^https:\/\/registry\.npmjs\.org\/((?:@[^/]+\/)?[^/@]+)\/-\//.exec(url)?.[1] ?? null;
}

/** Split "name@version" (the name may be scoped). */
export function splitPackage(spec) {
  const at = spec.lastIndexOf("@");
  return { name: spec.slice(0, at), version: spec.slice(at + 1) };
}

/** Everything the report compares, read from the code that pins it. */
export async function readPins(root = ROOT) {
  const load = (path) => import(pathToFileURL(resolve(root, path)).href);
  const [artifacts, compatibility, codex, github, desktop, secrets, tla, c4] = await Promise.all([
    load("src/application/provider-artifacts.ts"),
    load("src/contracts/compatibility.ts"),
    load("src/application/codex-provider.ts"),
    load("src/contracts/github.ts"),
    load("scripts/package-desktop.mjs"),
    load("scripts/scan-secrets.mjs"),
    load("scripts/tla.mjs"),
    load("scripts/c4.mjs"),
  ]);
  const agent = await readFile(resolve(root, "src/commuter/agent.ts"), "utf8");
  const quarantine = JSON.parse(await readFile(resolve(root, "test/quarantine.json"), "utf8"));
  return {
    providers: artifacts.PROVIDER_RELEASES,
    codex: codex.MANAGED_CODEX_VERSION,
    adapters: compatibility.ACP_ADAPTER_PINS,
    bundledMcp: Object.values(compatibility.BUNDLED_MCP_PACKAGES).map(splitPackage),
    openspec: compatibility.OPENSPEC_TESTED_VERSION,
    mcpProtocol: compatibility.MCP_PROTOCOL_VERSION,
    acpProtocols: compatibility.ACP_PROTOCOL_VERSIONS,
    githubApiVersion: compatibility.GITHUB_REST_API_VERSION,
    githubApp: github.GITHUB_APP?.slug ?? null,
    node: desktop.BACKEND_NODE.version,
    nodeArchives: desktop.DESKTOP_TARGETS.map((target) => desktop.nodeArchive(target).url),
    gitleaks: secrets.VERSION,
    tla: tla.TLC.version,
    structurizr: /:([^@]+)@/.exec(c4.DEFAULT_STRUCTURIZR_IMAGE)?.[1] ?? null,
    openRouterModel:
      /const DEFAULT_OPENROUTER_MODEL = "openrouter\/([^"]+)"/.exec(agent)?.[1] ?? null,
    quarantine: quarantine.entries ?? [],
  };
}

/** One request with a budget; the GitHub token goes only to api.github.com. */
async function request(context, url, init = {}) {
  const headers = { "User-Agent": "code60-upkeep-report", ...init.headers };
  if (url.startsWith(`${GITHUB_API}/`)) {
    headers.Accept = "application/vnd.github+json";
    if (context.token) headers.Authorization = `Bearer ${context.token}`;
  }
  return context.fetch(url, { ...init, headers, signal: AbortSignal.timeout(REQUEST_BUDGET_MS) });
}

async function json(context, url, init) {
  const response = await request(context, url, init);
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).host}`);
  return response.json();
}

const row = (status, area, item, pinned = "", latest = "", note = "") => ({
  status,
  area,
  item,
  pinned,
  latest,
  note,
});
const failed = (area, item, pinned, error) =>
  row("unknown", area, item, pinned, "", error instanceof Error ? error.message : String(error));

async function npmRelease(context, area, item, name, pinned) {
  try {
    const latest = (await json(context, `https://registry.npmjs.org/${name}/latest`)).version;
    return row(compareVersions(latest, pinned) > 0 ? "update" : "ok", area, item, pinned, latest);
  } catch (error) {
    return failed(area, item, pinned, error);
  }
}

async function githubRelease(context, item, repository, pinned) {
  try {
    const tag = (await json(context, `${GITHUB_API}/repos/${repository}/releases/latest`)).tag_name;
    const latest = String(tag).replace(/^v/, "");
    return row(
      compareVersions(latest, pinned) > 0 ? "update" : "ok",
      "Tools",
      item,
      pinned,
      latest,
    );
  } catch (error) {
    return failed("Tools", item, pinned, error);
  }
}

export function releaseChecks(context, pins) {
  const checks = Object.entries(pins.providers).map(([id, release]) => {
    const url = (release.archives["linux-x64"] ?? Object.values(release.archives)[0])?.url ?? "";
    const name = npmPackage(url);
    if (!name)
      return Promise.resolve(
        row("unknown", "Providers", id, release.version, "", "Not on npm: check the vendor's page"),
      );
    return npmRelease(context, "Providers", id, name, release.version);
  });
  checks.push(npmRelease(context, "Providers", "codex", "@openai/codex", pins.codex));
  for (const pin of Object.values(pins.adapters))
    checks.push(npmRelease(context, "ACP adapters", pin.package, pin.package, pin.version));
  for (const pin of pins.bundledMcp)
    checks.push(npmRelease(context, "Bundled MCP servers", pin.name, pin.name, pin.version));
  checks.push(npmRelease(context, "Tools", "OpenSpec", "@fission-ai/openspec", pins.openspec));
  checks.push(githubRelease(context, "gitleaks", "gitleaks/gitleaks", pins.gitleaks));
  checks.push(githubRelease(context, "TLA+ tools", "tlaplus/tlaplus", pins.tla));
  checks.push(structurizrCheck(context, pins.structurizr));
  return checks;
}

async function structurizrCheck(context, pinned) {
  try {
    const page = await json(
      context,
      "https://hub.docker.com/v2/repositories/structurizr/structurizr/tags?page_size=50&ordering=last_updated",
    );
    const latest = page.results
      .map((tag) => tag.name)
      .filter((name) => /^\d{4}\.\d{2}\.\d{2}$/.test(name))
      .sort()
      .at(-1);
    if (!latest) throw new Error("no dated tag");
    return row(latest > pinned ? "update" : "ok", "Tools", "Structurizr image", pinned, latest);
  } catch (error) {
    return failed("Tools", "Structurizr image", pinned, error);
  }
}

export async function nodeCheck(context, pinned) {
  try {
    const major = pinned.split(".")[0];
    const releases = (await json(context, "https://nodejs.org/dist/index.json")).filter((release) =>
      release.version.startsWith(`v${major}.`),
    );
    const newer = releases.filter((release) => compareVersions(release.version, pinned) > 0);
    if (!newer.length) return row("ok", "Runtimes", `Node.js ${major}`, pinned, pinned);
    const latest = newer
      .map((release) => release.version.slice(1))
      .sort(compareVersions)
      .at(-1);
    const security = newer.filter((release) => release.security).map((release) => release.version);
    return security.length
      ? row(
          "attention",
          "Runtimes",
          `Node.js ${major}`,
          pinned,
          latest,
          `Security releases: ${security.join(", ")}`,
        )
      : row("update", "Runtimes", `Node.js ${major}`, pinned, latest);
  } catch (error) {
    return failed("Runtimes", "Node.js", pinned, error);
  }
}

export async function protocolChecks(context, pins) {
  const mcp = (async () => {
    try {
      const tags = await json(
        context,
        `${GITHUB_API}/repos/modelcontextprotocol/modelcontextprotocol/tags?per_page=100`,
      );
      const latest = tags
        .map((tag) => tag.name)
        .filter((name) => /^\d{4}-\d{2}-\d{2}$/.test(name))
        .sort()
        .at(-1);
      if (!latest) throw new Error("no dated revision tag");
      return row(
        latest > pins.mcpProtocol ? "update" : "ok",
        "Protocols",
        "MCP revision",
        pins.mcpProtocol,
        latest,
      );
    } catch (error) {
      return failed("Protocols", "MCP revision", pins.mcpProtocol, error);
    }
  })();
  const acp = (async () => {
    const supported = Math.max(...pins.acpProtocols);
    try {
      const releases = await json(
        context,
        `${GITHUB_API}/repos/agentclientprotocol/agent-client-protocol/releases?per_page=50`,
      );
      const schemas = releases
        .map((release) => /^schema-v(\d+\.\d+\.\d+(?:-[\w.]+)?)$/.exec(release.tag_name)?.[1])
        .filter(Boolean)
        .sort(compareVersions);
      const stable = schemas.filter((version) => !version.includes("-")).at(-1) ?? "";
      const newest = schemas.at(-1) ?? "";
      const major = (version) => Number(version.split(".")[0]);
      if (stable && major(stable) > supported)
        return row(
          "attention",
          "Protocols",
          "ACP version",
          String(supported),
          `schema ${stable}`,
          `ACP ${major(stable)} is released`,
        );
      const note =
        newest && major(newest) > supported
          ? `ACP ${major(newest)} in preview (schema ${newest})`
          : "";
      return row(
        "ok",
        "Protocols",
        "ACP version",
        String(supported),
        stable ? `schema ${stable}` : "",
        note,
      );
    } catch (error) {
      return failed("Protocols", "ACP version", String(supported), error);
    }
  })();
  const github = (async () => {
    try {
      const versions = (await json(context, `${GITHUB_API}/versions`)).sort();
      const latest = versions.at(-1) ?? "";
      return row(
        latest > pins.githubApiVersion ? "update" : "ok",
        "Protocols",
        "GitHub REST API version",
        pins.githubApiVersion,
        latest,
      );
    } catch (error) {
      return failed("Protocols", "GitHub REST API version", pins.githubApiVersion, error);
    }
  })();
  return Promise.all([mcp, acp, github]);
}

/** Packages Code60 installs while it runs; the lockfile audit never sees them. */
export function runtimePackages(pins) {
  const packages = Object.entries(pins.providers)
    .filter(([id]) => ADVISORY_PACKAGES[id])
    .map(([id, release]) => ({ name: ADVISORY_PACKAGES[id], version: release.version }));
  packages.push({ name: "@openai/codex", version: pins.codex });
  for (const pin of Object.values(pins.adapters))
    packages.push({ name: pin.package, version: pin.version });
  packages.push(...pins.bundledMcp, { name: "@fission-ai/openspec", version: pins.openspec });
  return packages;
}

export async function advisoryChecks(context, pins) {
  const packages = runtimePackages(pins);
  try {
    const answer = await json(context, "https://api.osv.dev/v1/querybatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        queries: packages.map((pin) => ({
          package: { name: pin.name, ecosystem: "npm" },
          version: pin.version,
        })),
      }),
    });
    const rows = packages.flatMap((pin, index) => {
      const ids = (answer.results?.[index]?.vulns ?? []).map((vuln) => vuln.id);
      return ids.length
        ? [row("attention", "Advisories", pin.name, pin.version, "", ids.join(", "))]
        : [];
    });
    return rows.length
      ? rows
      : [
          row(
            "ok",
            "Advisories",
            `${packages.length} run-time packages`,
            "",
            "",
            "No known advisories",
          ),
        ];
  } catch (error) {
    return [failed("Advisories", "Run-time packages", "", error)];
  }
}

export async function serviceChecks(context, pins) {
  const app = (async () => {
    if (!pins.githubApp) return row("ok", "Services", "GitHub App", "", "", "No app configured");
    try {
      const response = await request(context, `${GITHUB_API}/apps/${pins.githubApp}`);
      if (response.status === 404 || response.status === 401)
        return row(
          "unknown",
          "Services",
          `GitHub App ${pins.githubApp}`,
          "",
          "",
          "The app is private; this token cannot read it",
        );
      if (!response.ok) throw new Error(`HTTP ${response.status} from api.github.com`);
      const found = await response.json();
      const keys = new Set([
        ...Object.keys(EXPECTED_APP_PERMISSIONS),
        ...Object.keys(found.permissions ?? {}),
      ]);
      const differences = [...keys]
        .filter((key) => EXPECTED_APP_PERMISSIONS[key] !== found.permissions?.[key])
        .map(
          (key) =>
            `${key}: ${found.permissions?.[key] ?? "none"} (expected ${EXPECTED_APP_PERMISSIONS[key] ?? "none"})`,
        );
      if (found.events?.length) differences.push(`webhook events: ${found.events.join(", ")}`);
      return differences.length
        ? row(
            "attention",
            "Services",
            `GitHub App ${pins.githubApp}`,
            "",
            "",
            differences.join("; "),
          )
        : row(
            "ok",
            "Services",
            `GitHub App ${pins.githubApp}`,
            "",
            "",
            "Permissions match SEC-4.5.4",
          );
    } catch (error) {
      return failed("Services", `GitHub App ${pins.githubApp}`, "", error);
    }
  })();
  const downloads = (async () => {
    const urls = [
      ...Object.values(pins.providers).flatMap((release) => [
        ...Object.values(release.archives).map((archive) => archive.url),
        ...(release.adapter ? [release.adapter.url] : []),
      ]),
      ...pins.nodeArchives,
      `https://github.com/tlaplus/tlaplus/releases/download/v${pins.tla}/tla2tools.jar`,
    ];
    const results = await Promise.all(
      urls.map(async (url) => {
        try {
          const response = await request(context, url, { method: "HEAD" });
          return response.ok ? null : `${url} (HTTP ${response.status})`;
        } catch (error) {
          return `${url} (${error instanceof Error ? error.message : String(error)})`;
        }
      }),
    );
    const broken = results.filter(Boolean);
    return broken.length
      ? broken.map((note) => row("attention", "Services", "Pinned download", "", "", note))
      : [row("ok", "Services", `${urls.length} pinned downloads`, "", "", "All answer")];
  })();
  const openRouter = (async () => {
    const item = "OpenRouter default model";
    if (!pins.openRouterModel)
      return row(
        "unknown",
        "Services",
        item,
        "",
        "",
        "Default model not found in src/commuter/agent.ts",
      );
    try {
      const models = await json(context, "https://openrouter.ai/api/v1/models");
      const listed = models.data?.some((model) => model.id === pins.openRouterModel);
      return listed
        ? row("ok", "Services", item, pins.openRouterModel)
        : row(
            "attention",
            "Services",
            item,
            pins.openRouterModel,
            "",
            "No longer listed by OpenRouter",
          );
    } catch (error) {
      return failed("Services", item, pins.openRouterModel, error);
    }
  })();
  const dockerHub = (async () => {
    try {
      const repository = await json(
        context,
        "https://hub.docker.com/v2/repositories/mjholliday/code60/",
      );
      return row(
        "ok",
        "Services",
        "Docker Hub mjholliday/code60",
        "",
        "",
        `Last push ${String(repository.last_updated ?? "unknown").slice(0, 10)}`,
      );
    } catch (error) {
      return failed("Services", "Docker Hub mjholliday/code60", "", error);
    }
  })();
  return [await app, ...(await downloads), await openRouter, await dockerHub];
}

export function quarantineChecks(entries, now) {
  const soon = entries.filter(
    (entry) => Date.parse(`${entry.expires}T00:00:00Z`) - now <= QUARANTINE_NOTICE_DAYS * 864e5,
  );
  return soon.length
    ? soon.map((entry) =>
        row(
          "attention",
          "Repository",
          `Quarantine: ${entry.file}`,
          "",
          "",
          `Expires ${entry.expires} (${entry.issue})`,
        ),
      )
    : [
        row(
          "ok",
          "Repository",
          "Quarantined tests",
          "",
          "",
          `${entries.length} entries, none expiring within ${QUARANTINE_NOTICE_DAYS} days`,
        ),
      ];
}

export async function branchChecks(context) {
  if (!context.repo)
    return [
      row(
        "unknown",
        "Repository",
        "next/* branches",
        "",
        "",
        "No repository named (--repo or GITHUB_REPOSITORY)",
      ),
    ];
  try {
    const branches = (
      await json(context, `${GITHUB_API}/repos/${context.repo}/git/matching-refs/heads/next/`)
    ).map((ref) => ref.ref.replace(/^refs\/heads\//, ""));
    if (!branches.length) return [row("ok", "Repository", "next/* branches", "", "", "None open")];
    return Promise.all(
      branches.map(async (name) => {
        try {
          const compare = await json(
            context,
            `${GITHUB_API}/repos/${context.repo}/compare/${encodeURIComponent(name)}...main`,
          );
          return compare.ahead_by > 0
            ? row(
                "update",
                "Repository",
                name,
                "",
                "",
                `${compare.ahead_by} commits on main not merged in (KB-OPS-016)`,
              )
            : row("ok", "Repository", name, "", "", "Up to date with main");
        } catch (error) {
          return failed("Repository", name, "", error);
        }
      }),
    );
  } catch (error) {
    return [failed("Repository", "next/* branches", "", error)];
  }
}

/** Every check, in parallel; one failing service never stops the others. */
export async function collectRows(context, pins) {
  const groups = await Promise.all([
    Promise.all(releaseChecks(context, pins)),
    nodeCheck(context, pins.node).then((result) => [result]),
    protocolChecks(context, pins),
    advisoryChecks(context, pins),
    serviceChecks(context, pins),
    Promise.resolve(quarantineChecks(pins.quarantine, context.now)),
    branchChecks(context),
  ]);
  return groups.flat().sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
}

/** A Markdown table cell: backslashes first, so an escaped pipe cannot be undone by the input. */
const cell = (value) =>
  String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/\s+/g, " ")
    .trim();

export function renderReport(rows, now) {
  const count = (status) => rows.filter((entry) => entry.status === status).length;
  const lines = [
    "# Upkeep report",
    "",
    `Generated ${new Date(now).toISOString().slice(0, 10)} by \`npm run upkeep:report\`. It reads and changes nothing; the checklist is \`knowledge/operations/runbooks/project-upkeep.md\` (KB-OPS-022).`,
    "",
    `**${count("attention")} need attention, ${count("update")} have an update, ${count("unknown")} could not be checked, ${count("ok")} are current.**`,
    "",
    "| Status | Area | Item | Pinned | Latest | Note |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows.map(
      (entry) =>
        `| ${[STATUS[entry.status], entry.area, entry.item, entry.pinned, entry.latest, entry.note].map(cell).join(" | ")} |`,
    ),
    "",
  ];
  return lines.join("\n");
}

function option(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

export async function main(args, environment = process.env) {
  const now = Date.now();
  const context = {
    fetch: globalThis.fetch,
    token: environment.GH_TOKEN || environment.GITHUB_TOKEN || "",
    repo: option(args, "--repo") ?? environment.GITHUB_REPOSITORY ?? "",
    now,
  };
  const text = renderReport(await collectRows(context, await readPins()), now);
  const out = option(args, "--out");
  if (out) await writeFile(resolve(out), text);
  else process.stdout.write(text);
  if (environment.GITHUB_STEP_SUMMARY) await appendFile(environment.GITHUB_STEP_SUMMARY, text);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : "upkeep report failed");
    process.exitCode = 1;
  });
}
