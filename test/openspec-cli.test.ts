import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostOpenSpec } from "../src/application/plugins/openspec/host.js";
import { createHermeticEnvironment, type HermeticEnvironment } from "./support/hermetic-env.js";

const identity = { projectId: randomUUID(), databaseEpoch: 1 };

describe("running the openspec command", () => {
  let hermetic: HermeticEnvironment;
  beforeEach(async () => {
    hermetic = await createHermeticEnvironment({ prefix: "code60 openspec " });
  });
  afterEach(async () => {
    await hermetic.cleanup();
  });

  it("finds openspec on PATH, runs it in the project and reads its whole output", async () => {
    const bin = join(hermetic.home, ".local", "bin");
    const log = join(hermetic.home, "calls.json");
    const big = "x".repeat(200_000);
    await mkdir(bin, { recursive: true });
    await writeFile(
      join(bin, "openspec"),
      `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv[2] === "--version") { process.stdout.write("1.14.2\\n"); process.exit(0); }
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), telemetry: process.env.OPENSPEC_TELEMETRY }));
process.stdout.write(JSON.stringify({ items: [{ id: "a", type: "change", valid: true, issues: [{ level: "INFO", path: "p", message: ${JSON.stringify(big)}.slice(0, 10) }] }], padding: ${JSON.stringify(big)} }));
`,
    );
    await chmod(join(bin, "openspec"), 0o755);
    const project = join(hermetic.home, "project");
    await mkdir(project);
    const openspec = new HostOpenSpec(
      {
        project: () => project,
        knownProjects: () => [],
        assertDatabase: () => undefined,
        write: (_epoch, operation) => operation(),
        storage: () => {
          throw new Error("unused");
        },
        confirm: async () => true,
        now: () => "",
        readProjectText: () => Promise.reject(new Error("Not used here")),
        changed: () => undefined,
      },
      { env: hermetic.env },
    );
    expect(await openspec.validate(identity)).toEqual({
      items: [
        {
          id: "a",
          type: "change",
          valid: true,
          issues: [{ level: "info", path: "p", message: "xxxxxxxxxx" }],
        },
      ],
    });
    const call = JSON.parse(await readFile(log, "utf8")) as Record<string, unknown>;
    expect(call).toEqual({
      argv: ["validate", "--all", "--json", "--no-interactive"],
      cwd: await realpath(project),
      telemetry: "0",
    });
    expect(await openspec.cli()).toMatchObject({ installed: true, version: "1.14.2" });
  });
});
