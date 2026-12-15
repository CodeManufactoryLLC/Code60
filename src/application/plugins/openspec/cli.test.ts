import { randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginHostPorts } from "../ports.js";
import { COMMAND_TIMEOUT_MS, type CommandRunner, commandRunner, OUTPUT_BYTES } from "./cli.js";
import { HostOpenSpec } from "./host.js";

const identity = { projectId: randomUUID(), databaseEpoch: 1 };
const root = { path: "/project", source: "nearest" };

function host(run: CommandRunner, overrides: Partial<PluginHostPorts> = {}) {
  const ports: PluginHostPorts = {
    project: vi.fn(() => "/project"),
    knownProjects: () => [],
    assertDatabase: vi.fn(),
    write: (_epoch, operation) => operation(),
    storage: () => {
      throw new Error("OpenSpec has no tables");
    },
    confirm: vi.fn(async () => true),
    now: () => "2026-12-05T00:00:00.000Z",
    readProjectText: () => Promise.reject(new Error("Not used here")),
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

type Spawn = NonNullable<Parameters<typeof commandRunner>[0]>;
type Exit = Awaited<Awaited<ReturnType<Spawn>>["exited"]>;

/** A program that runs until the test finishes it, or until it is stopped. */
function fakeProgram() {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let exit: (value: Exit) => void = () => undefined;
  const exited = new Promise<Exit>((resolve) => {
    exit = resolve;
  });
  const finish = (value: Exit) => {
    stdout.end();
    stderr.end();
    exit(value);
  };
  const stop = vi.fn(async () => finish({ code: null, signal: "SIGTERM" }));
  const child = { pid: 1, stdin, stdout, stderr, exited, hasExited: () => false, stop };
  const spawn: Spawn = vi.fn(async () => child);
  return { child, spawn, finish };
}

describe("running a command", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("closes input at once and stops a command that runs too long", async () => {
    vi.useFakeTimers();
    const program = fakeProgram();
    const outcome = commandRunner(program.spawn)(["openspec", "validate"], "/project", {}).then(
      () => "finished",
      (error: Error) => error.message,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(program.child.stdin.writableEnded).toBe(true);
    await vi.advanceTimersByTimeAsync(COMMAND_TIMEOUT_MS - 1);
    expect(program.child.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toBe(
      `openspec did not finish within ${COMMAND_TIMEOUT_MS / 1000} seconds`,
    );
    expect(program.child.stop).toHaveBeenCalledOnce();
  });

  it("keeps at most the output limit from each stream and drops the rest", async () => {
    const program = fakeProgram();
    const running = commandRunner(program.spawn)(["openspec", "validate"], "/project", {});
    await vi.waitFor(() => expect(program.spawn).toHaveBeenCalled());
    // The second chunk crosses the limit, so only its first part is kept.
    program.child.stdout.write("a".repeat(OUTPUT_BYTES - 10));
    program.child.stdout.write("b".repeat(100));
    program.child.stdout.write("c".repeat(50));
    program.child.stderr.write("e".repeat(OUTPUT_BYTES + 1));
    program.finish({ code: 0, signal: null });
    const result = await running;
    expect(result.code).toBe(0);
    expect(result.stdout).toHaveLength(OUTPUT_BYTES);
    expect(result.stdout.endsWith("a".concat("b".repeat(10)))).toBe(true);
    expect(result.stdout).not.toContain("c");
    expect(result.stderr).toHaveLength(OUTPUT_BYTES);
  });
});
