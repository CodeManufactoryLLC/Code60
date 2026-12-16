import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ApplicationHost, MAX_PROJECT_WARNINGS } from "../src/application/controller.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase } from "../src/application/projects.js";
import type { Snapshot } from "../src/bridge/index.js";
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
