import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ApplicationHost } from "../src/application/controller.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase } from "../src/application/projects.js";
import { encodeMcpText, loadedProjects } from "../src/bridge/index.js";
import type { CoreDeps } from "../src/core/index.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses } from "./fakes.js";

const directories: string[] = [];
const controllers: ApplicationHost[] = [];
afterEach(async () => {
  await Promise.all(controllers.splice(0).map((controller) => controller.shutdown(true)));
  await Promise.all(
    directories.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

/** A host with a database and the real project registry; only Git is faked. */
async function fixture() {
  const dir = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "code60-mcp-stored-")));
  directories.push(dir);
  const git = new FakeGit();
  (git as CoreDeps["git"]).repoInfo = async (cwd) => ({
    topLevel: cwd,
    commonDir: join(cwd, ".git"),
  });
  const controller = new ApplicationHost(
    {
      agents: new FakeAgents(),
      fs: fs as unknown as CoreDeps["fs"],
      git,
      clock: new FakeClock(),
      processes: new FakeProcesses(),
      ownerPid: process.pid,
    },
    { XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "state") },
    { confirm: async () => true },
    {
      preferences: filePreferences(join(dir, "state", "desktop.json")),
      openDatabase: vi.fn(openProjectDatabase),
      detectAgent: vi.fn(async () => {}),
    },
  );
  controllers.push(controller);
  await controller.restore();
  await controller.connect(join(dir, "projects.sqlite"), true);
  const open = async (name: string) => {
    const path = join(dir, name);
    await fs.mkdir(path);
    await controller.open(path);
    const opened = loadedProjects(controller.snapshot()).find((entry) => entry.path === path);
    if (!opened) throw new Error("Project did not open");
    const stored = controller.snapshot().knownProjects?.find((entry) => entry.path === path)?.id;
    if (!stored) throw new Error("Project is not stored");
    return { ...opened, stored };
  };
  return { controller, dir, open };
}

const projectTargets = async (controller: ApplicationHost) =>
  (await controller.mcpOperations.targets()).targets.flatMap(({ address, label }) =>
    address.scope === "project" ? [{ address, label }] : [],
  );

it("lists and edits the MCP configuration of a stored project that is not loaded, without loading it", async () => {
  const { controller, dir, open } = await fixture();
  const alpha = await open("alpha");
  const beta = await open("beta");
  await controller.unloadProject(beta.id);
  const databaseEpoch = controller.snapshot().databaseEpoch;

  const targets = await projectTargets(controller);
  // Loaded projects first, then stored ones; each named by its stored ID.
  expect(targets.map((target) => [target.label, target.address.projectId])).toEqual([
    ["alpha", alpha.stored],
    ["beta", beta.stored],
  ]);
  expect(targets.every((target) => target.address.databaseEpoch === databaseEpoch)).toBe(true);
  expect(JSON.stringify(targets)).not.toContain(dir);

  const address = targets[1]?.address;
  if (!address) throw new Error("Missing beta target");
  const before = await controller.mcpOperations.readText(address);
  const text = '{"version":1,"servers":{}}\n';
  await controller.mcpOperations.saveText({
    target: address,
    expectedRevision: before.revision,
    requestId: crypto.randomUUID(),
    contentBase64: encodeMcpText(text),
  });
  expect(await fs.readFile(join(dir, "beta", ".code60", "mcp.json"), "utf8")).toBe(text);
  // Reading and saving needed only the folder: the project is still not loaded.
  expect(loadedProjects(controller.snapshot()).map((project) => project.path)).toEqual([
    alpha.path,
  ]);

  // Loading it later keeps the same address, so a page showing it does not lose its place.
  await controller.open(beta.path);
  expect((await projectTargets(controller)).map((target) => target.address)).toContainEqual(
    address,
  );
});

it("drops a forgotten project's MCP target and counts a stored project whose folder is gone", async () => {
  const { controller, dir, open } = await fixture();
  const alpha = await open("alpha");
  const gone = await open("gone");
  await controller.unloadProject(gone.id);
  await fs.rm(join(dir, "gone"), { recursive: true });
  const listed = await controller.mcpOperations.targets();
  expect(listed.targets.map((target) => target.label)).toEqual(["User", "alpha"]);
  expect(listed.unavailableProjects).toBe(1);

  const address = listed.targets[1]?.address;
  if (!address) throw new Error("Missing alpha target");
  await controller.projectAction({ type: "remove", projectId: alpha.id });
  expect((await projectTargets(controller)).map((target) => target.label)).toEqual([]);
  await expect(controller.mcpOperations.readText(address)).rejects.toThrow("conflict");
});
