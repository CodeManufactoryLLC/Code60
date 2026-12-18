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
    await writeFile(join(root, "state.json"), JSON.stringify(format2), { mode: 0o600 });
    const migrated = await AutomationStore.open(root);
    expect(migrated.state.format).toBe(3);
    expect(migrated.state.schedules).toEqual([]);
    await migrated.close();
    expect(JSON.parse(await readFile(join(root, "state.format-2.json"), "utf8"))).toEqual(format2);
    await writeFile(join(root, "state.json"), JSON.stringify({ ...emptyState(), format: 4 }), {
      mode: 0o600,
    });
    await expect(AutomationStore.open(root)).rejects.toThrow("A newer version of Code60");
  });
});
