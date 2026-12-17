import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GLOBAL_RULES_LIMIT } from "../bridge/index.js";
import { GlobalRules } from "./global-rules.js";
import { filePreferences } from "./preferences.js";

let root: string;
let file: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-global-rules-"));
  file = join(root, "state", "desktop.json");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function open() {
  const rules = new GlobalRules(filePreferences(file));
  await rules.load();
  return rules;
}

describe("global rules", () => {
  it("starts empty, and a save applies at once and survives a restart", async () => {
    const rules = await open();
    expect(rules.text()).toBe("");
    await rules.save("  Use metric units.\nAsk before you add a dependency.\n");
    expect(rules.text()).toBe("Use metric units.\nAsk before you add a dependency.");
    expect((await open()).text()).toBe(rules.text());

    await rules.save("");
    expect((await open()).text()).toBe("");
  });

  it("keeps the other saved preferences", async () => {
    const preferences = filePreferences(file);
    await preferences.setOrchestrationAutoApproval?.(false);
    await new GlobalRules(preferences).save("Be brief.");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      orchestrationAutoApproval: false,
      globalRules: "Be brief.",
    });
  });

  it("refuses rules that are too long and keeps the earlier ones", async () => {
    const rules = await open();
    await rules.save("Be brief.");
    await expect(rules.save("x".repeat(GLOBAL_RULES_LIMIT + 1))).rejects.toThrow("at most");
    expect(rules.text()).toBe("Be brief.");
    expect((await open()).text()).toBe("Be brief.");
  });

  it("refuses to load or replace an unreadable preferences file", async () => {
    await mkdir(join(root, "state"), { recursive: true });
    await writeFile(file, "not json");
    const rules = new GlobalRules(filePreferences(file));
    await expect(rules.load()).rejects.toThrow("unreadable");
    await expect(rules.save("Be brief.")).rejects.toThrow("unreadable");
    expect(rules.text()).toBe("");
    expect(await readFile(file, "utf8")).toBe("not json");
  });

  it("keeps plugin switches saved by an earlier version untouched beside the rules", async () => {
    await mkdir(join(root, "state"), { recursive: true });
    await writeFile(file, JSON.stringify({ plugins: { openspec: false, factory: "off" } }));
    await new GlobalRules(filePreferences(file)).save("Be brief.");
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
      plugins: { openspec: false, factory: "off" },
    });
    const reopened = new GlobalRules(filePreferences(file));
    await reopened.load();
    expect(reopened.text()).toBe("Be brief.");
  });

  it("reports that rules cannot be saved without a preferences store", async () => {
    const rules = new GlobalRules({ read: async () => undefined, write: async () => {} });
    await rules.load();
    await expect(rules.save("Be brief.")).rejects.toThrow("cannot be saved");
  });
});
