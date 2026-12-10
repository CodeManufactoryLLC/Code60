import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  application: ["core", "bridge", "platform", "automation", "search", "usage", "debugger"],
  gateway: [
    "application",
    "automation",
    "bridge",
    "contracts",
    "core",
    "platform",
    "agents",
    "usage",
  ],
  management: ["gateway", "platform", "core", "contracts", "usage"],
  automation: ["core", "contracts", "platform", "search"],
  renderer: ["bridge", "core"],
  bridge: ["core", "contracts", "search"],
  core: ["agents", "git", "contracts", "platform"],
  // KB-ARCH-013 Phase 8: retrieval, usage accounting and the debugger sit beside core, never in it.
  search: ["core", "agents", "contracts"],
  usage: ["contracts", "platform"],
  debugger: ["contracts"],
  agents: ["contracts", "platform"],
  // The built-in Code60 Agent is a standalone child process; Code60 reaches it only over ACP.
  commuter: [],
  contracts: [],
  git: ["platform"],
  platform: [],
  // The Electron desktop shell: it supervises the backend and never contains application logic.
  shell: ["platform"],
};

/** Packages only one module may import, so integrations stay in their module. */
const PACKAGE_OWNERS: Readonly<Record<string, string | readonly string[]>> = {
  "@agentclientprotocol/sdk": ["agents", "commuter"],
  "@earendil-works/pi-ai": "commuter",
  // KB-ARCH-018: the script sandbox stays behind the Code Mode port in application.
  "@earendil-works/pi-codemode": "application",
  "@earendil-works/pi-coding-agent": "commuter",
  "@modelcontextprotocol/sdk": "agents",
  "@napi-rs/keyring": "platform",
  // KB-ARCH-015: Octokit stays behind the GitHub port in application.
  "@octokit/core": "application",
  react: "renderer",
  "react-dom": "renderer",
  "react-markdown": "renderer",
  "remark-gfm": "renderer",
  "@carbon/react": "renderer",
  "monaco-editor": "renderer",
  "@xterm/xterm": "renderer",
  "@xterm/addon-fit": "renderer",
};

interface SubmoduleRule {
  /** Other modules it may import, each through its index.js. */
  readonly modules: readonly string[];
  /** Packages it may import besides Node.js built-ins. */
  readonly packages?: readonly string[];
  /** Files of its own module it may import, relative to src. */
  readonly files?: readonly string[];
}

/**
 * Folders inside a module with a narrower rule: they may import only what their rule lists and
 * themselves, and the rest of their module reaches them only through their index.js.
 */
const SUBMODULES: Readonly<Record<string, SubmoduleRule>> = {
  // KB-ARCH-013: the execution kernel knows no product concept.
  "core/kernel": { modules: ["agents", "git", "contracts", "platform"] },
  // KB-ARCH-016: plugin hosts reach the application only through PluginHostPorts.
  "application/plugins": { modules: ["bridge", "platform"] },
  // KB-ARCH-016: plugin views reach the rest of the renderer only through its kit.
  "renderer/plugins": {
    modules: ["bridge", "core"],
    packages: ["react", "react-dom", "@carbon/react"],
    files: ["renderer/kit.js"],
  },
};

const IMPORT_RE =
  /(?:import|export)\s+(?:[^"'`]*?\sfrom\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;

interface SourceFile {
  path: string;
  text: string;
}

function moduleOf(path: string): string | undefined {
  const [first, second] = relative(SRC, path).split(sep);
  return second === undefined ? undefined : first;
}

function submoduleOf(path: string): string | undefined {
  const parts = relative(SRC, path).split(sep);
  if (parts.length < 3) return undefined;
  const key = `${parts[0]}/${parts[1]}`;
  return key in SUBMODULES ? key : undefined;
}

function findViolations(files: readonly SourceFile[]): string[] {
  const violations: string[] = [];
  for (const file of files) {
    const from = moduleOf(file.path);
    const fromSub = submoduleOf(file.path);
    if (from === undefined) {
      violations.push(`${file.path}: files must live inside a module directory`);
      continue;
    }
    for (const match of file.text.matchAll(IMPORT_RE)) {
      const spec = match[1] ?? match[2];
      if (spec === undefined) continue;
      const where = `${relative(SRC, file.path).split(sep).join("/")} imports "${spec}"`;
      if (
        (from === "renderer" || from === "bridge" || from === "contracts") &&
        spec.startsWith("node:")
      )
        violations.push(`${where}: renderer contracts may not import Node.js`);
      if (spec === "electron" || spec === "electron-updater") {
        if (from !== "shell")
          violations.push(`${where}: only the desktop shell may import Electron`);
        // SEC-4.4.2: the update library is reached from one file, behind the ports of updater.ts.
        else if (spec === "electron-updater" && !/[\\/]shell[\\/]main\.ts$/.test(file.path))
          violations.push(`${where}: only the shell entry point may import the update library`);
        continue;
      }
      if (!spec.startsWith(".")) {
        const subPackages = fromSub === undefined ? [] : (SUBMODULES[fromSub]?.packages ?? []);
        if (
          fromSub !== undefined &&
          !spec.startsWith("node:") &&
          !subPackages.some((p) => spec === p || spec.startsWith(`${p}/`)) &&
          !(spec === "vitest" && /\.test\.tsx?$/.test(file.path))
        ) {
          violations.push(
            `${where}: ${fromSub} may import only Node.js built-ins${subPackages.length ? ` and ${subPackages.join(", ")}` : ""}`,
          );
        }
        if (
          from === "contracts" &&
          spec !== "zod" &&
          !(spec === "vitest" && file.path.endsWith(".test.ts"))
        ) {
          violations.push(`${where}: contracts may only import zod`);
        }
        const pkg = Object.keys(PACKAGE_OWNERS).find((p) => spec === p || spec.startsWith(`${p}/`));
        const owners = pkg === undefined ? [] : [PACKAGE_OWNERS[pkg] ?? []].flat();
        if (pkg !== undefined && !owners.includes(from)) {
          violations.push(`${where}: only ${owners.join(" or ")} may import ${pkg}`);
        }
        continue;
      }
      if (
        (from === "renderer" || from === "bridge") &&
        (spec.includes("core/") || spec.includes("search/")) &&
        !match[0].match(/^(?:import|export)\s+type\b/)
      ) {
        violations.push(
          `${where}: ${spec.includes("core/") ? "core" : "search"} imports must be type-only`,
        );
      }
      const target = resolve(dirname(file.path), spec);
      const to = moduleOf(target);
      const toSub = submoduleOf(target);
      if (fromSub !== undefined && toSub !== fromSub) {
        const rule = SUBMODULES[fromSub];
        const allowed = rule?.modules ?? [];
        const files = (rule?.files ?? []).map((path) => join(SRC, path));
        if (files.includes(target)) continue;
        if (to === from || to === undefined || !allowed.includes(to)) {
          violations.push(
            `${where}: ${fromSub} may import only ${[...allowed, ...(rule?.files ?? [])].join(", ")} and itself`,
          );
        } else if (target !== join(SRC, to, "index.js")) {
          violations.push(`${where}: import ${to} through its index.js`);
        }
        continue;
      }
      if (
        fromSub === undefined &&
        toSub !== undefined &&
        to === from &&
        target !== join(SRC, toSub, "index.js")
      ) {
        violations.push(`${where}: import ${toSub} through its index.js`);
      }
      if (to === undefined) {
        violations.push(`${where}: imports outside src modules are not allowed`);
      } else if (to !== from) {
        if (!ALLOWED[from]?.includes(to)) {
          violations.push(`${where}: ${from} may not depend on ${to}`);
        } else if (target !== join(SRC, to, "index.js")) {
          violations.push(`${where}: import ${to} through its index.js`);
        }
      }
    }
  }
  return violations;
}

function readSources(dir: string): SourceFile[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && /\.(?:tsx?|cts|mjs)$/.test(e.name))
    .map((e) => {
      const path = join(e.parentPath, e.name);
      return { path, text: readFileSync(path, "utf8") };
    });
}

describe("module boundaries", () => {
  it("allows gateway transport composition while keeping application and browser modules isolated from agents", () => {
    const file = (module: string, spec: string) => ({
      path: join(SRC, module, "connector.ts"),
      text: `import { createAgents } from "${spec}";`,
    });
    expect(findViolations([file("gateway", "../agents/index.js")])).toEqual([]);
    for (const module of ["application", "bridge", "renderer", "contracts"])
      expect(findViolations([file(module, "../agents/index.js")])).not.toEqual([]);
    expect(findViolations([file("gateway", "../agents/acp-client.js")])).not.toEqual([]);
  });
  it("allows only the test runner in colocated schema tests while preserving production and Node boundaries", () => {
    const file = (name: string, text: string) => ({
      path: join(SRC, "contracts", name),
      text,
    });
    expect(findViolations([file("browser.test.ts", 'import { it } from "vitest";')])).toEqual([]);
    expect(findViolations([file("browser.ts", 'import { it } from "vitest";')])).not.toEqual([]);
    expect(
      findViolations([file("browser.test.ts", 'import { readFile } from "node:fs";')]),
    ).not.toEqual([]);
  });
  it("src follows the dependency rules in ARCHITECTURE.md", () => {
    expect(findViolations(readSources(SRC))).toEqual([]);
  });

  it("keeps retrieval, usage accounting and the debugger beside core, never inside it (KB-ARCH-013)", () => {
    const f = (module: string, text: string) => ({ path: join(SRC, module, "x.ts"), text });
    expect(
      findViolations([
        f("search", 'import type { RunEvent } from "../core/index.js";'),
        f("search", 'import type { PermissionRequest } from "../agents/index.js";'),
        f("usage", 'import { PRIVATE_FILE_MODE } from "../platform/index.js";'),
        f("debugger", 'import { debugCaseSchema } from "../contracts/index.js";'),
        f("application", 'import { UsageStore } from "../usage/index.js";'),
        f("application", 'import { superviseCases } from "../debugger/index.js";'),
        f("automation", 'import { chunkText } from "../search/index.js";'),
        f("bridge", 'import type { RagSource } from "../search/index.js";'),
      ]),
    ).toEqual([]);
    for (const module of ["search", "usage", "debugger"])
      expect(
        findViolations([f("core", `import { x } from "../${module}/index.js";`)]),
        module,
      ).toEqual([`core/x.ts imports "../${module}/index.js": core may not depend on ${module}`]);
    for (const module of ["usage", "debugger"])
      expect(
        findViolations([f(module, 'import type { RunEvent } from "../core/index.js";')]),
        module,
      ).toEqual([`${module}/x.ts imports "../core/index.js": ${module} may not depend on core`]);
    expect(
      findViolations([f("bridge", 'import { chunkText } from "../search/index.js";')]),
    ).toEqual(['bridge/x.ts imports "../search/index.js": search imports must be type-only']);
  });

  it("keeps contracts browser-safe and independent of application modules", () => {
    const f = (text: string) => ({
      path: join(SRC, "contracts", "x.ts"),
      text,
    });
    expect(findViolations([f('import { z } from "zod";')])).toEqual([]);
    expect(findViolations([f('import { readFile } from "node:fs";')])).not.toEqual([]);
    expect(findViolations([f('import type { Config } from "../core/index.js";')])).not.toEqual([]);
    expect(findViolations([f('import { app } from "electron";')])).not.toEqual([]);
  });

  it("lets only the shell entry point import the update library (SEC-4.4.2)", () => {
    const f = (module: string, text: string) => ({
      path: join(SRC, module, "x.ts"),
      text,
    });
    const entry = {
      path: join(SRC, "shell", "main.ts"),
      text: 'import u from "electron-updater";',
    };
    expect(findViolations([entry])).toEqual([]);
    expect(findViolations([f("shell", 'import u from "electron-updater";')])).toEqual([
      'shell/x.ts imports "electron-updater": only the shell entry point may import the update library',
    ]);
    expect(findViolations([f("gateway", 'import u from "electron-updater";')])).toEqual([
      'gateway/x.ts imports "electron-updater": only the desktop shell may import Electron',
    ]);
  });

  it("lets only the desktop shell import Electron, and the shell only the platform module", () => {
    const f = (module: string, text: string) => ({
      path: join(SRC, module, "x.ts"),
      text,
    });
    expect(findViolations([f("shell", 'import { app } from "electron";')])).toEqual([]);
    expect(
      findViolations([f("shell", 'import { hostPlatform } from "../platform/index.js";')]),
    ).toEqual([]);
    for (const module of ["gateway", "application", "platform", "core", "management"])
      expect(findViolations([f(module, 'import { app } from "electron";')]), module).toEqual([
        `${module}/x.ts imports "electron": only the desktop shell may import Electron`,
      ]);
    for (const module of ["gateway", "application", "core", "bridge", "contracts", "renderer"])
      expect(
        findViolations([f("shell", `import { x } from "../${module}/index.js";`)]),
        module,
      ).toEqual([`shell/x.ts imports "../${module}/index.js": shell may not depend on ${module}`]);
  });

  it("keeps native capabilities out of browser modules and platform independent", () => {
    for (const module of ["renderer", "bridge", "contracts"]) {
      expect(
        findViolations([
          {
            path: join(SRC, module, "x.ts"),
            text: 'import { spawnOwnedProcess } from "../platform/index.js";',
          },
        ]),
      ).not.toEqual([]);
    }
    expect(
      findViolations([
        {
          path: join(SRC, "platform", "x.ts"),
          text: 'import { defaultDeps } from "../core/index.js";',
        },
      ]),
    ).not.toEqual([]);
  });

  it("keeps the execution kernel free of other core files and reachable only through its index (KB-ARCH-013)", () => {
    const kernel = (text: string, name = "x.ts") => ({
      path: join(SRC, "core", "kernel", name),
      text,
    });
    const core = (text: string) => ({ path: join(SRC, "core", "x.ts"), text });
    expect(
      findViolations([
        kernel('import { createAgents } from "../../agents/index.js";'),
        kernel('import type { Git } from "../../git/index.js";'),
        kernel('import { emitLog } from "../../contracts/index.js";'),
        kernel('import { hostPlatform } from "../../platform/index.js";'),
        kernel('import { sleep } from "./clock.js";'),
        kernel('import { setTimeout } from "node:timers/promises";'),
        kernel('import { it } from "vitest";', "x.test.ts"),
        core('import { sleep } from "./kernel/index.js";'),
      ]),
    ).toEqual([]);
    expect(
      findViolations([
        kernel('import { Run } from "../run.js";'),
        kernel('import { defaultDeps } from "../index.js";'),
        kernel('import { x } from "../../application/index.js";'),
        kernel('import { x } from "../../agents/acp-client.js";'),
        kernel('import { z } from "zod";'),
        core('import { sleep } from "./kernel/clock.js";'),
      ]),
    ).toEqual([
      'core/kernel/x.ts imports "../run.js": core/kernel may import only agents, git, contracts, platform and itself',
      'core/kernel/x.ts imports "../index.js": core/kernel may import only agents, git, contracts, platform and itself',
      'core/kernel/x.ts imports "../../application/index.js": core/kernel may import only agents, git, contracts, platform and itself',
      'core/kernel/x.ts imports "../../agents/acp-client.js": import agents through its index.js',
      'core/kernel/x.ts imports "zod": core/kernel may import only Node.js built-ins',
      'core/x.ts imports "./kernel/clock.js": import core/kernel through its index.js',
    ]);
  });

  it("keeps plugin hosts behind their ports and plugin views behind the renderer kit (KB-ARCH-016)", () => {
    const host = (text: string, name = "x.ts") => ({
      path: join(SRC, "application", "plugins", "tasks", name),
      text,
    });
    const view = (text: string, name = "x.tsx") => ({
      path: join(SRC, "renderer", "plugins", "tasks", name),
      text,
    });
    const application = (text: string) => ({ path: join(SRC, "application", "x.ts"), text });
    expect(
      findViolations([
        host('import { parseValue } from "../../../bridge/index.js";'),
        host('import { hostPlatform } from "../../../platform/index.js";'),
        host('import type { PluginHostPorts } from "../ports.js";'),
        host('import { DatabaseSync } from "node:sqlite";'),
        host('import { it } from "vitest";', "x.test.ts"),
        view('import type { Snapshot } from "../../../bridge/index.js";'),
        view('import { Button } from "../../kit.js";'),
        view('import { useState } from "react";'),
        view('import { renderToStaticMarkup } from "react-dom/server";', "x.test.tsx"),
        view('import { Tag } from "@carbon/react";'),
        view('import { it } from "vitest";', "x.test.tsx"),
        application('import { HostPlugins } from "./plugins/index.js";'),
      ]),
    ).toEqual([]);
    expect(
      findViolations([
        host('import { ApplicationHost } from "../../controller.js";'),
        host('import { x } from "../../../core/index.js";'),
        host('import { z } from "zod";'),
        view('import { Modal } from "../../modal.js";'),
        view('import { x } from "../../../core/run.js";'),
        view('import * as monaco from "monaco-editor";'),
        application('import { HostProjectTasks } from "./plugins/tasks/host.js";'),
      ]),
    ).toEqual([
      'application/plugins/tasks/x.ts imports "../../controller.js": application/plugins may import only bridge, platform and itself',
      'application/plugins/tasks/x.ts imports "../../../core/index.js": application/plugins may import only bridge, platform and itself',
      'application/plugins/tasks/x.ts imports "zod": application/plugins may import only Node.js built-ins',
      'renderer/plugins/tasks/x.tsx imports "../../modal.js": renderer/plugins may import only bridge, core, renderer/kit.js and itself',
      'renderer/plugins/tasks/x.tsx imports "../../../core/run.js": core imports must be type-only',
      'renderer/plugins/tasks/x.tsx imports "../../../core/run.js": import core through its index.js',
      'renderer/plugins/tasks/x.tsx imports "monaco-editor": renderer/plugins may import only Node.js built-ins and react, react-dom, @carbon/react',
      'application/x.ts imports "./plugins/tasks/host.js": import application/plugins through its index.js',
    ]);
  });

  it("detects forbidden dependencies, deep imports, and owned packages", () => {
    const f = (module: string, text: string) => ({
      path: join(SRC, module, "x.ts"),
      text,
    });
    expect(
      findViolations([
        f("automation", 'import { x } from "../agents/index.js";'),
        f("agents", 'import type { X } from "../core/index.js";'),
        f("git", 'export * from "../agents/index.js";'),
        f("automation", 'import { y } from "../core/run.js";'),
        f("core", 'import { ClientSideConnection } from "@agentclientprotocol/sdk";'),
        f("core", 'const m = await import("../git/index.js");'),
        f("core", 'import { createRoot } from "react-dom";'),
        f("renderer", 'import { useState } from "react";'),
        f("renderer", 'import { app } from "electron";'),
        f("application", 'import { render } from "react-dom";'),
        f("renderer", 'import { defaultDeps } from "../core/index.js";'),
      ]),
    ).toEqual([
      'automation/x.ts imports "../agents/index.js": automation may not depend on agents',
      'agents/x.ts imports "../core/index.js": agents may not depend on core',
      'git/x.ts imports "../agents/index.js": git may not depend on agents',
      'automation/x.ts imports "../core/run.js": import core through its index.js',
      'core/x.ts imports "@agentclientprotocol/sdk": only agents or commuter may import @agentclientprotocol/sdk',
      'core/x.ts imports "react-dom": only renderer may import react-dom',
      'renderer/x.ts imports "electron": only the desktop shell may import Electron',
      'application/x.ts imports "react-dom": only renderer may import react-dom',
      'renderer/x.ts imports "../core/index.js": core imports must be type-only',
    ]);
  });
});
