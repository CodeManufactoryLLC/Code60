import { describe, expect, it, vi } from "vitest";
import { FACTORY_DEFAULT_SETTINGS, type Factory } from "../../../bridge/index.js";
import { factoryApi } from "./factory-api.js";
import {
  draftSettings,
  SETTINGS_GROUPS,
  settingsDraft,
  settingsGroup,
  suggestedDraft,
} from "./factory-model.js";

const uuid = (n: number) => `01900000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const factory = (fields: Partial<Factory> = {}): Factory => ({
  enabled: false,
  revision: 0,
  settings: FACTORY_DEFAULT_SETTINGS,
  items: [],
  ...fields,
});

describe("factoryApi", () => {
  it("sends each request through plugin-call and keeps one adapter per client", async () => {
    const client = { pluginCall: vi.fn(async () => factory()) };
    const api = factoryApi(client as never);
    expect(factoryApi(client as never)).toBe(api);
    const identity = { projectId: uuid(9), databaseEpoch: 1 };
    await api.get(identity);
    await api.listAll({ databaseEpoch: 1 });
    await api.setEnabled({ ...identity, enabled: true, revision: 0 });
    await api.queue({ ...identity, taskId: uuid(1), revision: 2 });
    const calls = client.pluginCall.mock.calls as unknown as [string, string][];
    expect(calls.map(([plugin, method]) => [plugin, method])).toEqual([
      ["factory", "get"],
      ["factory", "listAll"],
      ["factory", "setEnabled"],
      ["factory", "queue"],
    ]);
  });
});

describe("factory settings draft", () => {
  const draft = settingsDraft(FACTORY_DEFAULT_SETTINGS);

  it("turns what was typed into settings", () => {
    expect(draft).toMatchObject({
      everyMinutes: "15",
      maxMinutes: "120",
      maxAttempts: "",
      maxReviews: "",
    });
    expect(draftSettings(draft)).toEqual(FACTORY_DEFAULT_SETTINGS);
    expect(
      draftSettings({
        ...draft,
        baseBranch: " develop ",
        checkCommand: " npm run check ",
        prepareCommand: " npm ci ",
        everyMinutes: " 5 ",
        maxReviews: " 2 ",
        reviewNotes: " Never change the API. ",
        mergeMethod: " Rebase ",
        protectedPaths: " migrations/**, *.lock ",
        autoApprove: true,
        autoMerge: true,
        requireChecks: false,
        specInRepository: true,
      }),
    ).toEqual({
      ...FACTORY_DEFAULT_SETTINGS,
      baseBranch: "develop",
      checkCommand: "npm run check",
      prepareCommand: "npm ci",
      everyMinutes: 5,
      maxReviews: 2,
      reviewNotes: "Never change the API.",
      mergeMethod: "rebase",
      protectedPaths: "migrations/**, *.lock",
      autoApprove: true,
      autoMerge: true,
      requireChecks: false,
      specStorage: "repository",
    });
    expect(draft.specInRepository).toBe(false);
    expect(
      settingsDraft({ ...FACTORY_DEFAULT_SETTINGS, specStorage: "repository" }).specInRepository,
    ).toBe(true);
  });

  it("names the first field that is wrong and what to fix", () => {
    for (const [fields, field, message] of [
      [{ baseBranch: "  " }, "baseBranch", "Enter a branch name."],
      [{ baseBranch: "b".repeat(201) }, "baseBranch", "Use at most 200 characters."],
      [{ checkCommand: "c".repeat(2001) }, "checkCommand", "Use at most 2000 characters."],
      [{ prepareCommand: "c".repeat(2001) }, "prepareCommand", "Use at most 2000 characters."],
      [{ everyMinutes: "0" }, "everyMinutes", "Enter a whole number from 1 to 1440."],
      [{ maxMinutes: "1.5" }, "maxMinutes", "Enter a whole number from 1 to 10080."],
      [{ maxAttempts: "11" }, "maxAttempts", "Enter a whole number from 1 to 10."],
      [{ maxReviews: "0" }, "maxReviews", "Enter a whole number from 1 to 10."],
      [{ reviewNotes: "n".repeat(2001) }, "reviewNotes", "Use at most 2000 characters."],
      [{ mergeMethod: "fast-forward" }, "mergeMethod", "Choose squash, merge or rebase."],
      [{ protectedPaths: "p".repeat(2001) }, "protectedPaths", "Use at most 2000 characters."],
    ] as const)
      expect(draftSettings({ ...draft, ...fields })).toEqual({ field, message });
  });
});

describe("a new Factory's draft from the repository", () => {
  const draft = settingsDraft(FACTORY_DEFAULT_SETTINGS);
  const suggested = { baseBranch: "develop", mergeMethod: "rebase" } as const;
  it("takes the base branch and merge method GitHub reports", () => {
    expect(suggestedDraft(draft, suggested)).toEqual({
      ...draft,
      baseBranch: "develop",
      mergeMethod: "rebase",
    });
  });
  it("leaves a field the person already changed", () => {
    const typed = { ...draft, baseBranch: "release", mergeMethod: "merge" };
    expect(suggestedDraft(typed, suggested)).toEqual(typed);
    expect(suggestedDraft({ ...draft, baseBranch: "release" }, suggested)).toMatchObject({
      baseBranch: "release",
      mergeMethod: "rebase",
    });
  });
});

describe("Factory settings groups", () => {
  it("puts every field in the group that shows it", () => {
    expect(SETTINGS_GROUPS).toEqual(["build", "review", "merge"]);
    expect(settingsGroup("maxAttempts")).toBe("build");
    expect(settingsGroup("reviewNotes")).toBe("review");
    expect(settingsGroup("protectedPaths")).toBe("merge");
    for (const field of Object.keys(settingsDraft(FACTORY_DEFAULT_SETTINGS)))
      expect(SETTINGS_GROUPS).toContain(settingsGroup(field as "baseBranch"));
  });
});
