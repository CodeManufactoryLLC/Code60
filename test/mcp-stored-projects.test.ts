import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ApplicationHost } from "../src/application/controller.js";
import { McpConfigurationStore } from "../src/application/mcp-configuration-store.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase } from "../src/application/projects.js";
import { encodeMcpText, loadedProjects } from "../src/bridge/index.js";
import type { CoreDeps } from "../src/core/index.js";
import { createMcpGateway } from "../src/gateway/mcp-gateway.js";
import { code60Paths } from "../src/platform/index.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses } from "./fakes.js";

const directories: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
});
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
  const env = { XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "state") };
  const controller = new ApplicationHost(
    {
      agents: new FakeAgents(),
      fs: fs as unknown as CoreDeps["fs"],
      git,
      clock: new FakeClock(),
      processes: new FakeProcesses(),
      ownerPid: process.pid,
    },
    env,
    { confirm: async () => true },
    {
      mcpGateway: createMcpGateway,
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
  return { controller, dir, env, open };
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
  const registered = vi.spyOn(McpConfigurationStore.prototype, "registerProject");

  const targets = await projectTargets(controller);
  // Listing registers no configuration, however often it runs: only the one chosen is.
  await projectTargets(controller);
  expect(registered).not.toHaveBeenCalled();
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
  expect(new Set(registered.mock.calls.map(([root]) => root))).toEqual(new Set([beta.path]));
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

it("lists a project once when its stored path is a symlink to the folder it loads from", async () => {
  const { controller, dir, open } = await fixture();
  const alpha = await open("alpha");
  await controller.unloadProject(alpha.id);
  // The stored folder moves and a symlink takes its place: loading it loads the real folder,
  // which the database then stores as well.
  const real = join(dir, "alpha-real");
  await fs.rename(alpha.path, real);
  await fs.symlink(real, alpha.path);
  await controller.open(alpha.path);
  expect(loadedProjects(controller.snapshot()).map((project) => project.path)).toEqual([real]);
  expect(controller.snapshot().knownProjects?.map((project) => project.path)).toEqual([
    alpha.path,
    real,
  ]);
  const targets = await projectTargets(controller);
  expect(targets.map((target) => [target.label, target.address.projectId])).toEqual([
    ["alpha-real", alpha.stored],
  ]);
});

/** An MCP move from User to `root`'s project interrupted before it finished, in a closed store. */
async function interruptedMove(env: Record<string, string>, root: string) {
  let armed = false;
  const paths = code60Paths(env);
  const store = await McpConfigurationStore.open({
    stateRoot: paths.mcpConfiguration,
    userDirectory: paths.config,
    io: {
      ...fs,
      checkpoint: async (step) => {
        if (armed && step === "directory-sync") throw new Error("synthetic failure");
      },
    },
  });
  try {
    const user = store.targetIds().find((target) => target.scope === "user")?.targetId ?? "";
    const project = await store.registerProject(root);
    await store.save({
      targetId: user,
      expectedRevision: (await store.read(user)).revision,
      text: '{"version":1,"servers":{"docs":{"label":"Docs","enabled":false,"type":"stdio","command":"never-launch"}}}\n',
      requestId: crypto.randomUUID(),
    });
    armed = true;
    const moved = await store.move({
      sourceId: user,
      destinationId: project,
      serverId: "docs",
      expectedSourceRevision: (await store.read(user)).revision,
      expectedDestinationRevision: (await store.read(project)).revision,
      requestId: crypto.randomUUID(),
    });
    expect(moved.status).toBe("recovery-required");
  } finally {
    await store.close();
  }
}

it("recovers and approves the MCP configuration of a stored project that is not loaded", async () => {
  const { controller, env, open } = await fixture();
  const beta = await open("beta");
  await controller.unloadProject(beta.id);
  await interruptedMove(env, beta.path);

  const [target] = await projectTargets(controller);
  if (!target) throw new Error("Missing beta target");
  const address = target.address;
  // Reviewed from User: beta's configuration is registered by the review, not by an earlier read.
  const user = (await controller.mcpOperations.targets()).targets[0]?.address;
  if (!user) throw new Error("Missing User target");
  const listed = await controller.mcpOperations.recovery({ action: "list", target: user });
  const transactionId = listed.pending?.[0]?.transactionId ?? "";
  expect(listed.pending).toEqual([{ transactionId, available: true }]);
  const review = (
    await controller.mcpOperations.recovery({ action: "review", target: user, transactionId })
  ).review;
  if (!review) throw new Error("No review");
  expect(review.targets.map((entry) => entry.label)).toEqual(["beta", "User"]);
  const recovered = await controller.mcpOperations.recovery({
    action: "recover",
    direction: "complete",
    transactionId,
    reviewRevision: review.reviewRevision,
    targets: review.targets.map((entry) => ({
      target: entry.target,
      expectedRevision: entry.expectedRevision,
    })),
    requestId: crypto.randomUUID(),
  });
  expect(recovered.result?.status).toBe("completed");

  // The recovered project configuration can be approved, still without loading the project.
  const read = await controller.mcpOperations.read(address);
  expect(read.rows.map((row) => row.label)).toEqual(["Docs"]);
  await controller.mcpOperations.runtime(
    {
      action: "approve",
      target: address,
      expectedRevision: read.revision,
      requestId: crypto.randomUUID(),
    },
    "synthetic-page",
  );
  expect((await controller.mcpOperations.read(address)).rows[0]?.approval).toBe("approved");
  expect(loadedProjects(controller.snapshot())).toEqual([]);
});

it("refuses to review recovery for a forgotten project, saying how to make it reviewable", async () => {
  const { controller, env, open } = await fixture();
  const beta = await open("beta");
  await interruptedMove(env, beta.path);
  const user = (await controller.mcpOperations.targets()).targets[0]?.address;
  if (!user) throw new Error("Missing User target");
  await controller.projectAction({ type: "remove", projectId: beta.id });
  const listed = await controller.mcpOperations.recovery({ action: "list", target: user });
  const transactionId = listed.pending?.[0]?.transactionId ?? "";
  expect(listed.pending).toEqual([{ transactionId, available: false }]);
  await expect(
    controller.mcpOperations.recovery({ action: "review", target: user, transactionId }),
  ).rejects.toThrow("conflict");
});
