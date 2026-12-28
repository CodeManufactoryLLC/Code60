import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { CodeModeService } from "../src/application/code-mode-service.js";
import { ApplicationHost } from "../src/application/controller.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase } from "../src/application/projects.js";
import type { CoreDeps } from "../src/core/index.js";
import { createMcpGateway } from "../src/gateway/mcp-gateway.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses } from "./fakes.js";

const controls = { idle: () => true, canRestore: () => false, reconnect: async () => {} };
const directories: string[] = [];
const controllers: ApplicationHost[] = [];
afterEach(async () => {
  await Promise.all(controllers.splice(0).map((controller) => controller.shutdown(true)));
  await Promise.all(
    directories.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function start(dir: string) {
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
  // A session Code Mode does not apply to is handed the direct broker untouched.
  const direct = (async () => {
    throw new Error("not called");
  }) as never;
  const service = (controller as unknown as { connectors: { codeMode: CodeModeService } })
    .connectors.codeMode;
  const applies = (provider: string) =>
    service.exposeFor({ runId: "run", provider, cwd: dir, controls } as never, direct) !== direct;
  return { controller, applies };
}

it("turns Code Mode off for one provider's new sessions and keeps the choice across a restart", async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), "code60-code-mode-controller-"));
  directories.push(dir);
  const first = await start(dir);
  expect(first.controller.snapshot().codeModeOff).toEqual({});
  expect(first.applies("code60")).toBe(true);

  await first.controller.providers.setCodeModeOff({ provider: "code60", off: true });
  expect(first.controller.snapshot().codeModeOff).toEqual({ code60: true });
  expect(first.applies("code60")).toBe(false);
  // The switch never turns Code Mode on where the compatibility matrix has it off.
  expect(first.applies("claude")).toBe(false);

  await first.controller.shutdown(true);
  const second = await start(dir);
  expect(second.controller.snapshot().codeModeOff).toEqual({ code60: true });
  expect(second.applies("code60")).toBe(false);
  await second.controller.providers.setCodeModeOff({ provider: "code60", off: false });
  expect(second.applies("code60")).toBe(true);
});

it("warns and leaves providers on their defaults when the saved choice is unreadable", async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), "code60-code-mode-controller-"));
  directories.push(dir);
  await fs.mkdir(join(dir, "state"), { recursive: true });
  await fs.writeFile(
    join(dir, "state", "desktop.json"),
    JSON.stringify({ codeModeOff: { code60: "no" } }),
  );
  const { controller, applies } = await start(dir);
  expect(applies("code60")).toBe(true);
  expect(JSON.stringify(controller.snapshot())).toContain(
    "Could not read the saved Code Mode choices",
  );
});
