import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AutomationStore, emptyState } from "./store.js";

/** A tool that ships with Windows, by its full path so the search path cannot replace it. */
const windowsTool = (name: string) =>
  `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\${name}.exe`;

/** Lets other accounts read a file: by mode on POSIX, by an access-list entry on Windows. */
async function shareFile(path: string) {
  if (process.platform !== "win32") return chmod(path, 0o644);
  execFileSync(windowsTool("icacls"), [path, "/grant", "*S-1-1-0:R"], {
    stdio: "ignore",
    windowsHide: true,
  });
}

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const temporary = async () => {
  const root = await mkdtemp(join(tmpdir(), "code60-automation-"));
  roots.push(root);
  return join(root, "code60", "automations");
};
describe("automation store", () => {
  it("holds exclusive ownership and preserves metadata across restart", async () => {
    const root = await temporary();
    const store = await AutomationStore.open(root);
    await expect(AutomationStore.open(root)).rejects.toThrow("already running");
    await store.save({ ...store.state, revision: 1, pausedAll: true });
    await store.close();
    const reopened = await AutomationStore.open(root);
    expect(reopened.state.pausedAll).toBe(true);
    await reopened.close();
  });
  it("refuses corrupt, externally changed and unsafe state without resetting it", async () => {
    const root = await temporary();
    const store = await AutomationStore.open(root);
    await writeFile(join(root, "state.json"), "invalid", { mode: 0o600 });
    await expect(store.save({ ...store.state, revision: 1 })).rejects.toThrow();
    await store.close();
    await expect(AutomationStore.open(root)).rejects.toThrow();
    await shareFile(join(root, "state.json"));
    await expect(AutomationStore.open(root)).rejects.toThrow("permissions");
  });
  it("keeps a copy of an older format before migrating it, and refuses a newer one", async () => {
    const root = await temporary();
    const store = await AutomationStore.open(root);
    await store.close();
    const format2 = { ...emptyState(), format: 2 } as Record<string, unknown>;
    delete format2.schedules;
    delete format2.held;
    delete format2.notices;
    delete format2.removedJobs;
    await writeFile(join(root, "state.json"), JSON.stringify(format2), { mode: 0o600 });
    const migrated = await AutomationStore.open(root);
    expect(migrated.state.format).toBe(4);
    expect(migrated.state.schedules).toEqual([]);
    await migrated.close();
    expect(JSON.parse(await readFile(join(root, "state.format-2.json"), "utf8"))).toEqual(format2);
    await writeFile(join(root, "state.json"), JSON.stringify({ ...emptyState(), format: 5 }), {
      mode: 0o600,
    });
    await expect(AutomationStore.open(root)).rejects.toThrow("A newer version of Code60");
  });
  it.each([2, 3])(
    "opens format %i with workflow jobs, keeps their names and a copy of the file",
    async (format) => {
      const root = await temporary();
      await (await AutomationStore.open(root)).close();
      const { removedJobs: _removed, schedules, held, notices, ...common } = emptyState();
      const job = (id: string, name: string, action: object) => ({
        id: `00000000-0000-4000-8000-00000000000${id}`,
        revision: 1,
        name,
        enabled: true,
        trigger: {
          type: "schedule",
          schedule: { type: "interval", everyMinutes: 5, anchor: "2026-12-01T00:00:00.000Z" },
        },
        action,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        nextRunAt: null,
      });
      const prompt = job("1", "Checks", {
        type: "prompt",
        prompt: "Check",
        agent: "claude",
        providerHash: "a".repeat(64),
        repository: { path: join(root, "repo"), dev: "1", ino: "2" },
        baseBranch: "main",
        allow: ["read"],
        turnTimeout: "1m",
      });
      const old = {
        ...common,
        format,
        ...(format === 3 ? { schedules, held, notices } : {}),
        automations: [
          job("2", "Nightly build", { type: "workflow", tasks: [{ name: "Build" }] }),
          prompt,
          job("3", "Weekly audit", { type: "workflow", tasks: [] }),
        ],
      };
      await writeFile(join(root, "state.json"), JSON.stringify(old), { mode: 0o600 });
      const migrated = await AutomationStore.open(root);
      expect(migrated.state.automations).toEqual([prompt]);
      expect(migrated.state.removedJobs).toEqual(["Nightly build", "Weekly audit"]);
      await migrated.save({ ...migrated.state, revision: migrated.state.revision + 1 });
      await migrated.close();
      expect(JSON.parse(await readFile(join(root, `state.format-${format}.json`), "utf8"))).toEqual(
        old,
      );
      const reopened = await AutomationStore.open(root);
      expect(reopened.state.removedJobs).toEqual(["Nightly build", "Weekly audit"]);
      expect(reopened.state.automations).toEqual([prompt]);
      await reopened.close();
    },
  );
});
