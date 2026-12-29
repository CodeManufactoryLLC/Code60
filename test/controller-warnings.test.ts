import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ApplicationHost, MAX_PROJECT_WARNINGS } from "../src/application/controller.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase } from "../src/application/projects.js";
import type { Snapshot } from "../src/bridge/index.js";
import type { CoreDeps } from "../src/core/index.js";
import { createMcpGateway } from "../src/gateway/mcp-gateway.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses } from "./fakes.js";

const directories: string[] = [];
const controllers: ApplicationHost[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(controllers.splice(0).map((controller) => controller.shutdown(true)));
  await Promise.all(
    directories.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

it("keeps only the newest project warnings each time it publishes a change", async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), "code60-controller-warnings-"));
  directories.push(dir);
  const controller = new ApplicationHost(
    {
      agents: new FakeAgents(),
      fs: fs as unknown as CoreDeps["fs"],
      git: new FakeGit(),
      clock: new FakeClock(),
      processes: new FakeProcesses(),
      ownerPid: process.pid,
    },
    { XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "state") },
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
  // biome-ignore lint/complexity/useLiteralKeys: Observe project state without a production accessor.
  const projects = controller["projectHost"];
  const { state } = projects.fallback;
  const published: Snapshot[] = [];
  controller.subscribe((snapshot) => published.push(snapshot));

  for (let index = 1; index <= MAX_PROJECT_WARNINGS + 1; index++)
    state.warnings.push(`warning ${index}`);
  // biome-ignore lint/complexity/useLiteralKeys: Trigger the one publish path that trims.
  controller["changed"]();

  await vi.waitFor(() => expect(published.length).toBeGreaterThan(0));
  // The 101st warning drops the oldest; the array the pushers hold stays the same one.
  expect(projects.fallback.state.warnings).toBe(state.warnings);
  expect(state.warnings).toHaveLength(MAX_PROJECT_WARNINGS);
  expect(state.warnings[0]).toBe("warning 2");
  expect(state.warnings.at(-1)).toBe(`warning ${MAX_PROJECT_WARNINGS + 1}`);
  const shown = published.at(-1)?.warnings ?? [];
  expect(shown).toContain(`warning ${MAX_PROJECT_WARNINGS + 1}`);
  expect(shown).not.toContain("warning 1");
});

it("flushes queued snapshot updates immediately on human chat and assistant actions without waiting 40 ms", async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), "code60-controller-flush-"));
  directories.push(dir);
  const controller = new ApplicationHost(
    {
      agents: new FakeAgents(),
      fs: fs as unknown as CoreDeps["fs"],
      git: new FakeGit(),
      clock: new FakeClock(),
      processes: new FakeProcesses(),
      ownerPid: process.pid,
    },
    { XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "state") },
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
  // Drain any queued restore publish before observing human actions.
  // biome-ignore lint/complexity/useLiteralKeys: Observe flush behavior without a production accessor.
  controller["flushChanges"]();
  // Restore can finish loading assistant changes after the drain and queue another snapshot.
  // Freeze its timer so only the actions can flush while their file I/O is pending.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

  const published: Snapshot[] = [];
  controller.subscribe((snapshot) => published.push(snapshot));

  const created = await controller.chats.customAgent({
    type: "create",
    name: "Reviewer",
    instructions: "Review code carefully.",
  });
  const agent = created?.agent;
  expect(agent).toBeDefined();
  if (!agent) return;
  // Flush happened synchronously before customAgent resolved: no pending 40 ms timer remains.
  expect(published.length).toBe(1);
  expect(published[0]?.customAgents?.some((entry) => entry.id === agent.id)).toBe(true);
  // biome-ignore lint/complexity/useLiteralKeys: Verify the coalesce timer was cleared by the flush.
  expect(controller["timer"]).toBeUndefined();

  await controller.chats.customAgent({
    type: "archive",
    id: agent.id,
    revision: agent.revision,
  });
  expect(published.length).toBe(2);
  expect(published[1]?.customAgents?.find((entry) => entry.id === agent.id)?.archived).toBe(true);
  // biome-ignore lint/complexity/useLiteralKeys: Verify the coalesce timer was cleared by the flush.
  expect(controller["timer"]).toBeUndefined();
});
