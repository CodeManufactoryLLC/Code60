import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ApplicationHost } from "../src/application/controller.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase } from "../src/application/projects.js";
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

async function restored(): Promise<ApplicationHost> {
  const dir = await fs.mkdtemp(join(tmpdir(), "code60-controller-gate-request-"));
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
      preferences: filePreferences(join(dir, "state", "desktop.json")),
      openDatabase: vi.fn(openProjectDatabase),
      detectAgent: vi.fn(async () => {}),
    },
  );
  controllers.push(controller);
  await controller.restore();
  return controller;
}

it("hands a gate's request to nobody when the spec's project is not open here, and never to Relay", async () => {
  const controller = await restored();
  // biome-ignore lint/complexity/useLiteralKeys: Watch Relay's system lane without a production accessor.
  const relay = vi.spyOn(controller["relay"], "briefRelay");
  const brief = vi.spyOn(controller.escalation, "brief");
  const taken = await controller.specChatGateRequest({
    project: join(tmpdir(), "code60-not-open-project"),
    specId: "spec-1",
    text: "Write the requirements",
    stage: "design",
    revision: 1,
  });
  // False, so the line records no ask and its gate tries again at its next period.
  expect(taken).toBe(false);
  expect(relay).not.toHaveBeenCalled();
  expect(brief).not.toHaveBeenCalled();
});

it("resolves false instead of throwing when the Work Owner cannot be reached", async () => {
  const controller = await restored();
  // The Work Owner's start throws, as a broken open() would.
  const host = controller as unknown as { inSpecChats: () => Promise<unknown> };
  vi.spyOn(host, "inSpecChats").mockRejectedValue(new Error("Work Owner could not start"));
  // biome-ignore lint/complexity/useLiteralKeys: Watch Relay's system lane without a production accessor.
  const relay = vi.spyOn(controller["relay"], "briefRelay");
  const taken = await controller.specChatGateRequest({
    project: "/repo",
    specId: "spec-1",
    text: "Write the requirements",
    stage: "design",
    revision: 1,
  });
  expect(taken).toBe(false);
  expect(relay).not.toHaveBeenCalled();
});
