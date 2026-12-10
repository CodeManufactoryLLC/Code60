import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCodeMode } from "./code-mode-service.js";
import { CodeModeSettings } from "./code-mode-settings.js";
import { filePreferences } from "./preferences.js";

const controls = { idle: () => true, canRestore: () => false, reconnect: async () => {} };
let root: string;
let file: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-code-mode-settings-"));
  file = join(root, "state", "desktop.json");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function open() {
  const settings = new CodeModeSettings(filePreferences(file));
  await settings.load();
  return settings;
}

describe("code mode settings", () => {
  it("leaves every provider on until one is turned off, and the choice survives a restart", async () => {
    const settings = await open();
    expect(settings.snapshot()).toEqual({});
    expect(settings.allowed("code60")).toBe(true);

    await settings.set({ provider: "code60", off: true });
    expect(settings.allowed("code60")).toBe(false);
    expect(settings.allowed("claude")).toBe(true);
    expect((await open()).snapshot()).toEqual({ code60: true });

    await settings.set({ provider: "code60", off: false });
    expect(settings.allowed("code60")).toBe(true);
    expect((await open()).snapshot()).toEqual({});
  });

  it("keeps each provider's choice when two saves overlap, and the other preferences", async () => {
    const preferences = filePreferences(file);
    await preferences.setOrchestrationAutoApproval?.(false);
    const settings = new CodeModeSettings(preferences);
    await Promise.all([
      settings.set({ provider: "code60", off: true }),
      settings.set({ provider: "claude", off: true }),
    ]);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      orchestrationAutoApproval: false,
      codeModeOff: { code60: true, claude: true },
    });
  });

  it("refuses an unknown provider and a choice it cannot save, keeping the earlier ones", async () => {
    const settings = await open();
    await settings.set({ provider: "code60", off: true });
    await expect(settings.set({ provider: "my-own-agent", off: true } as never)).rejects.toThrow();
    await expect(
      new CodeModeSettings({} as never).set({ provider: "code60", off: true }),
    ).rejects.toThrow("Code Mode cannot be saved");
    expect(settings.snapshot()).toEqual({ code60: true });
    // A later save still goes through after a refused one.
    await settings.set({ provider: "code60", off: false });
    expect(settings.snapshot()).toEqual({});
  });

  it("fails to load an unreadable saved value instead of guessing", async () => {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ codeModeOff: { code60: "no" } }));
    await expect(open()).rejects.toThrow();
  });

  it("decides whether a new session of the built-in agent gets Code Mode", async () => {
    const settings = await open();
    const service = createCodeMode((provider) => settings.allowed(provider));
    // A session Code Mode does not apply to is handed the direct broker untouched.
    const direct = (async () => {
      throw new Error("not called");
    }) as never;
    const applies = (provider: string) =>
      service.exposeFor({ runId: "run", provider, cwd: root, controls } as never, direct) !==
      direct;
    expect(applies("code60")).toBe(true);
    await settings.set({ provider: "code60", off: true });
    expect(applies("code60")).toBe(false);
    await settings.set({ provider: "code60", off: false });
    expect(applies("code60")).toBe(true);
  });
});
