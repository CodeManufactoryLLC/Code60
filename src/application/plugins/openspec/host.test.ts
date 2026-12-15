import { createHash, randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPENSPEC_FILE_BYTES } from "../../../bridge/index.js";
import type { PluginHostPorts } from "../ports.js";
import { HostOpenSpec } from "./host.js";

let root: string;
let project: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-openspec-"));
  project = join(root, "project");
  await cp(join(process.cwd(), "test", "fixtures", "openspec"), project, { recursive: true });
  // Folder times decide the change order; set them so the order does not depend on the copy.
  const changes = join(project, "openspec", "changes");
  await utimes(join(changes, "add-two-factor"), new Date(2026, 10, 5), new Date(2026, 10, 5));
  await utimes(join(changes, "rename-plans"), new Date(2026, 10, 4), new Date(2026, 10, 4));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const identity = { projectId: randomUUID(), databaseEpoch: 1 };
function host(overrides: Partial<PluginHostPorts> = {}) {
  const ports: PluginHostPorts = {
    project: vi.fn(() => project),
    knownProjects: () => [],
    assertDatabase: vi.fn(),
    write: (_epoch, operation) => operation(),
    storage: () => {
      throw new Error("OpenSpec has no tables");
    },
    confirm: async () => true,
    now: () => "2026-12-05T00:00:00.000Z",
    readProjectText: () => Promise.reject(new Error("Not used here")),
    changed: vi.fn(),
    ...overrides,
  };
  return { openspec: new HostOpenSpec(ports), ports };
}

/**
 * Every entry below `dir` with its kind, size, change time and content hash, sorted by path.
 * Kinds come from the parent's listing and a file's size and time from its open handle, so no
 * entry is checked by path and then read by path.
 */
async function tree(dir: string): Promise<string[]> {
  const entries: string[] = [];
  const record = (name: string, kind: string, stats: Stats, hash = "") =>
    entries.push(`${name} ${kind} ${stats.size} ${stats.mtimeMs} ${hash}`);
  const walk = async (path: string, name: string) => {
    const children = await readdir(path, { withFileTypes: true });
    record(name, "dir", await lstat(path));
    for (const child of children) {
      const childPath = join(path, child.name);
      const childName = `${name}/${child.name}`;
      if (child.isDirectory()) await walk(childPath, childName);
      else if (child.isFile()) {
        const handle = await open(childPath, "r");
        try {
          const hash = createHash("sha256")
            .update(await handle.readFile())
            .digest("hex");
          record(childName, "file", await handle.stat(), hash);
        } finally {
          await handle.close();
        }
      } else record(childName, "other", await lstat(childPath));
    }
  };
  await walk(dir, ".");
  return entries.sort();
}

describe("OpenSpec host", () => {
  it("lists changes with task progress, archived changes and specs", async () => {
    const { openspec, ports } = host();
    const overview = await openspec.overview(identity);
    expect(ports.assertDatabase).toHaveBeenCalledWith(1);
    expect(ports.project).toHaveBeenCalledWith(identity);
    expect(overview).toMatchObject({ found: true, truncated: false });
    expect(overview.changes.map(({ modified: _, ...change }) => change)).toEqual([
      { name: "add-two-factor", done: 2, total: 4, capabilities: ["auth"] },
      { name: "rename-plans", done: 0, total: 0, capabilities: ["billing"] },
    ]);
    expect(overview.archived.map((change) => change.name)).toEqual(["2026-11-02-add-sign-in"]);
    expect(overview.specs).toEqual([
      { name: "auth", title: "auth Specification", requirements: 2 },
      { name: "billing", title: "billing Specification", requirements: 1 },
    ]);
    // Reading never publishes a change.
    expect(ports.changed).not.toHaveBeenCalled();
  });

  it("reports a project without an openspec folder as not found", async () => {
    await rm(join(project, "openspec"), { recursive: true });
    expect(await host().openspec.overview(identity)).toEqual({
      found: false,
      changes: [],
      archived: [],
      specs: [],
      truncated: false,
    });
  });

  it("reads a change's documents and deltas, and an archived change", async () => {
    const { openspec } = host();
    const change = await openspec.change({ ...identity, name: "add-two-factor", archived: false });
    expect(change.proposal).toContain("Passwords alone are not enough.");
    expect(change.design).toContain("TOTP");
    expect(change.tasks).toMatchObject({ done: 2, total: 4 });
    expect(change.deltas.map((delta) => delta.capability)).toEqual(["auth"]);
    expect(change.deltas[0]?.document.deltas.map((delta) => delta.operation)).toEqual([
      "added",
      "modified",
      "removed",
    ]);
    const archived = await openspec.change({
      ...identity,
      name: "2026-11-02-add-sign-in",
      archived: true,
    });
    expect(archived).toMatchObject({ archived: true, design: null, tasks: { done: 1, total: 1 } });
    await expect(
      openspec.change({ ...identity, name: "add-two-factor", archived: true }),
    ).rejects.toThrow("OpenSpec change add-two-factor was not found. Refresh the list.");
  });

  it("reads a main spec and refuses missing or oversized ones", async () => {
    const { openspec } = host();
    const spec = await openspec.spec({ ...identity, name: "auth" });
    expect(spec.document.requirements).toHaveLength(2);
    expect(spec.markdown).toContain("# auth Specification");
    await expect(openspec.spec({ ...identity, name: "payments" })).rejects.toThrow(
      "OpenSpec spec payments was not found",
    );
    await writeFile(
      join(project, "openspec", "specs", "auth", "spec.md"),
      "x".repeat(OPENSPEC_FILE_BYTES + 1),
    );
    await expect(openspec.spec({ ...identity, name: "auth" })).rejects.toThrow(
      "The auth spec is too large to show here",
    );
  });

  it("skips oversized change documents and names them", async () => {
    const design = join(project, "openspec", "changes", "add-two-factor", "design.md");
    await writeFile(design, "x".repeat(OPENSPEC_FILE_BYTES + 1));
    const change = await host().openspec.change({
      ...identity,
      name: "add-two-factor",
      archived: false,
    });
    expect(change.design).toBeNull();
    expect(change.skipped).toEqual(["design.md"]);
  });

  it("never follows links out of the project", async () => {
    const outside = join(root, "outside");
    await mkdir(join(outside, "secret"), { recursive: true });
    await writeFile(join(outside, "secret", "spec.md"), "# Secret\n");
    await writeFile(join(outside, "tasks.md"), "- [x] secret\n");
    const openspec = join(project, "openspec");
    // Directory links only: "junction" needs no elevation on Windows and is ignored elsewhere.
    await symlink(join(outside, "secret"), join(openspec, "specs", "leak"), "junction");
    await symlink(outside, join(openspec, "changes", "leaked"), "junction");
    const { openspec: reader } = host();
    const overview = await reader.overview(identity);
    expect(overview.specs.map((spec) => spec.name)).toEqual(["auth", "billing"]);
    expect(overview.changes.map((change) => change.name)).not.toContain("leaked");
    await expect(reader.spec({ ...identity, name: "leak" })).rejects.toThrow("was not found");
    await expect(reader.change({ ...identity, name: "leaked", archived: false })).rejects.toThrow(
      "was not found",
    );
    // A linked openspec folder is treated as missing too.
    await rm(openspec, { recursive: true });
    await symlink(outside, openspec, "junction");
    expect((await reader.overview(identity)).found).toBe(false);
  });

  it("never writes to the project while browsing", async () => {
    // Include the awkward cases too: an oversized document and a folder with an invalid name.
    const changes = join(project, "openspec", "changes");
    await writeFile(
      join(changes, "add-two-factor", "design.md"),
      "x".repeat(OPENSPEC_FILE_BYTES + 1),
    );
    await mkdir(join(changes, "has space"));
    const before = await tree(project);
    const { openspec, ports } = host();
    await openspec.overview(identity);
    await openspec.change({ ...identity, name: "add-two-factor", archived: false });
    await openspec.change({ ...identity, name: "rename-plans", archived: false });
    await openspec.change({ ...identity, name: "2026-11-02-add-sign-in", archived: true });
    await openspec.spec({ ...identity, name: "auth" });
    await openspec.spec({ ...identity, name: "billing" });
    await expect(openspec.spec({ ...identity, name: "payments" })).rejects.toThrow("not found");
    expect(await tree(project)).toEqual(before);
    expect(ports.changed).not.toHaveBeenCalled();
  });

  it("skips folders whose names are not valid item names", async () => {
    await mkdir(join(project, "openspec", "changes", ".hidden"));
    await mkdir(join(project, "openspec", "changes", "has space"));
    const overview = await host().openspec.overview(identity);
    expect(overview.changes.map((change) => change.name)).toEqual([
      "add-two-factor",
      "rename-plans",
    ]);
  });
});
