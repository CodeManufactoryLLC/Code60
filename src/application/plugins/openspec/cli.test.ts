import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { PluginHostPorts } from "../ports.js";
import type { CommandRunner } from "./cli.js";
import { HostOpenSpec } from "./host.js";

const identity = { projectId: randomUUID(), databaseEpoch: 1 };
const root = { path: "/project", source: "nearest" };

function host(run: CommandRunner, overrides: Partial<PluginHostPorts> = {}) {
  const ports: PluginHostPorts = {
    project: vi.fn(() => "/project"),
    assertDatabase: vi.fn(),
    write: (_epoch, operation) => operation(),
    storage: () => {
      throw new Error("OpenSpec has no tables");
    },
    confirm: vi.fn(async () => true),
    now: () => "2026-12-05T00:00:00.000Z",
    changed: vi.fn(),
    ...overrides,
  };
  return { openspec: new HostOpenSpec(ports, { run, env: { PATH: "/fake/bin" } }), ports };
}
const replying = (
  stdout: unknown,
  code = 0,
  stderr = "",
): CommandRunner & ReturnType<typeof vi.fn> =>
  vi.fn(async () => ({
    code,
    stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout),
    stderr,
  }));

describe("OpenSpec commands", () => {
  it("reports the installed version, and a missing or failing command as not installed", async () => {
    const run = replying("1.14.2\n");
    expect(await host(run).openspec.cli()).toEqual({
      installed: true,
      version: "1.14.2",
      tested: "1.14.2",
    });
    const [command, , env] = run.mock.calls[0] ?? [];
    expect(command).toEqual(["openspec", "--version"]);
    expect(env).toMatchObject({ PATH: "/fake/bin", NO_COLOR: "1", OPENSPEC_TELEMETRY: "0" });
    const missing = vi.fn(async () => {
      throw new Error("could not start 'openspec'");
    });
    expect(await host(missing).openspec.cli()).toMatchObject({ installed: false, version: null });
    expect(await host(replying("", 127)).openspec.cli()).toMatchObject({ installed: false });
  });

  it("validates everything or one change and keeps only the fields Code60 shows", async () => {
    const run = replying({
      items: [
        {
          id: "add-login",
          type: "change",
          valid: false,
          durationMs: 3,
          issues: [{ level: "ERROR", path: "auth/spec.md", message: "Needs a scenario" }],
        },
        { id: "auth", type: "spec", valid: true, issues: [{ level: "NOTE", message: 4 }] },
      ],
      summary: { totals: { items: 2 } },
      root,
    });
    const { openspec, ports } = host(run);
    expect(await openspec.validate(identity)).toEqual({
      items: [
        {
          id: "add-login",
          type: "change",
          valid: false,
          issues: [{ level: "error", path: "auth/spec.md", message: "Needs a scenario" }],
        },
        {
          id: "auth",
          type: "spec",
          valid: true,
          issues: [{ level: "info", path: "", message: "" }],
        },
      ],
    });
    expect(run.mock.calls[0]?.[0]).toEqual([
      "openspec",
      "validate",
      "--all",
      "--json",
      "--no-interactive",
    ]);
    expect(run.mock.calls[0]?.[1]).toBe("/project");
    await openspec.validate({ ...identity, name: "add-login" });
    expect(run.mock.calls[1]?.[0]).toEqual([
      "openspec",
      "validate",
      "add-login",
      "--type",
      "change",
      "--json",
      "--no-interactive",
    ]);
    expect(ports.changed).not.toHaveBeenCalled();
  });

  it("explains a command that printed no JSON", async () => {
    const run = replying("Error: unknown command", 1, "boom\nopenspec: unknown option '--json'\n");
    await expect(host(run).openspec.validate(identity)).rejects.toThrow(
      "The openspec validate command failed: openspec: unknown option '--json'",
    );
    await expect(host(replying("", 2)).openspec.validate(identity)).rejects.toThrow(
      "The openspec validate command failed: exit code 2",
    );
  });

  it("archives only after confirmation and reports why OpenSpec refused", async () => {
    const declined = host(replying({}), { confirm: vi.fn(async () => false) });
    expect(await declined.openspec.archive({ ...identity, name: "add-login" })).toBeNull();
    expect(declined.ports.changed).not.toHaveBeenCalled();

    const run = replying({
      archive: { change: "add-login", archivedAs: "2026-12-05-add-login" },
      root,
    });
    const { openspec, ports } = host(run);
    expect(await openspec.archive({ ...identity, name: "add-login" })).toEqual({
      archivedAs: "2026-12-05-add-login",
    });
    expect(ports.confirm).toHaveBeenCalledWith(
      "archive-openspec-change",
      expect.stringContaining("Archive add-login?"),
    );
    expect(run.mock.calls[0]?.[0]).toEqual(["openspec", "archive", "add-login", "--yes", "--json"]);
    expect(ports.changed).toHaveBeenCalledTimes(1);

    const refused = host(
      replying(
        {
          archive: null,
          status: [
            {
              severity: "error",
              message: "Validation failed for change 'add-login'.",
              fix: "Run openspec validate add-login for details.",
            },
          ],
        },
        1,
      ),
    );
    await expect(refused.openspec.archive({ ...identity, name: "add-login" })).rejects.toThrow(
      "Validation failed for change 'add-login'. Run openspec validate add-login for details.",
    );
    // The folder may have changed even when the archive failed, so the page re-reads it.
    expect(refused.ports.changed).toHaveBeenCalledTimes(1);
  });

  it("creates a change with its description as a single argument", async () => {
    const run = replying({ change: { id: "add-login", schema: "spec-driven" }, root });
    const { openspec, ports } = host(run);
    expect(
      await openspec.create({ ...identity, name: "add-login", description: "-x Let users in" }),
    ).toEqual({ name: "add-login" });
    expect(run.mock.calls[0]?.[0]).toEqual([
      "openspec",
      "new",
      "change",
      "add-login",
      "--json",
      "--description=-x Let users in",
    ]);
    expect(ports.changed).toHaveBeenCalledTimes(1);
    await expect(
      host(replying({ change: { id: "other" } })).openspec.create({
        ...identity,
        name: "add-login",
      }),
    ).rejects.toThrow("OpenSpec did not create add-login.");
  });
});
