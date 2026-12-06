import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emptyUserKeymap } from "../bridge/index.js";
import { Keybindings } from "./keybindings.js";
import { filePreferences } from "./preferences.js";

let root: string;
let file: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-keybindings-"));
  file = join(root, "state", "desktop.json");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function open() {
  const keybindings = new Keybindings(filePreferences(file));
  await keybindings.load();
  return keybindings;
}

const changed = {
  version: 1 as const,
  bindings: [{ command: "palette.open", keys: ["Mod+P"] }],
};

describe("keyboard shortcuts", () => {
  it("starts with the defaults, and a save applies at once and survives a restart", async () => {
    const keybindings = await open();
    expect(keybindings.current()).toEqual(emptyUserKeymap);
    await keybindings.save({
      version: 1,
      bindings: [{ command: "palette.open", keys: ["shift+mod+p"] }],
    });
    expect(keybindings.current().bindings[0]?.keys).toEqual(["Mod+Shift+P"]);
    expect((await open()).current()).toEqual(keybindings.current());
  });

  it("keeps the other saved preferences", async () => {
    const preferences = filePreferences(file);
    await preferences.setGlobalRules?.("Be brief.");
    await new Keybindings(preferences).save(changed);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      globalRules: "Be brief.",
      keybindings: changed,
    });
  });

  it("refuses a malformed keymap and keeps the earlier one", async () => {
    const keybindings = await open();
    await keybindings.save(changed);
    await expect(
      keybindings.save({ version: 1, bindings: [{ command: "palette.open", keys: ["Mod+"] }] }),
    ).rejects.toThrow();
    expect(keybindings.current()).toEqual(changed);
    expect((await open()).current()).toEqual(changed);
  });

  it("refuses to load or replace an unreadable preferences file", async () => {
    await mkdir(join(root, "state"), { recursive: true });
    await writeFile(file, "not json");
    const keybindings = new Keybindings(filePreferences(file));
    await expect(keybindings.load()).rejects.toThrow("unreadable");
    await expect(keybindings.save(changed)).rejects.toThrow("unreadable");
    expect(await readFile(file, "utf8")).toBe("not json");
  });

  it("keeps the defaults where preferences cannot hold shortcuts", async () => {
    const keybindings = new Keybindings({} as Parameters<typeof filePreferences>[0] as never);
    await keybindings.load();
    expect(keybindings.current()).toEqual(emptyUserKeymap);
    await expect(keybindings.save(changed)).rejects.toThrow("Keyboard shortcuts cannot be saved");
  });
});
