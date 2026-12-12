import { describe, expect, it, vi } from "vitest";
import { FACTORY_DEFAULT_SETTINGS, type Factory } from "../../../bridge/index.js";
import { factoryApi } from "./factory-api.js";
import {
  draftSettings,
  factoryCandidates,
  factoryCards,
  factoryNotes,
  SETTINGS_GROUPS,
  settingsDraft,
  settingsGroup,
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
    await api.startSpec({ ...identity, taskId: uuid(1) });
    const calls = client.pluginCall.mock.calls as unknown as [string, string][];
    expect(calls.map(([plugin, method]) => [plugin, method])).toEqual([
      ["factory", "get"],
      ["factory", "listAll"],
      ["factory", "setEnabled"],
      ["factory", "startSpec"],
    ]);
  });
});

describe("factory settings draft", () => {
  const draft = settingsDraft(FACTORY_DEFAULT_SETTINGS);

  it("turns what was typed into settings", () => {
    expect(draft).toMatchObject({ everyMinutes: "15", maxMinutes: "120", maxAttempts: "3" });
    expect(draftSettings(draft)).toEqual(FACTORY_DEFAULT_SETTINGS);
    expect(
      draftSettings({
        ...draft,
        baseBranch: " develop ",
        checkCommand: " npm run check ",
        everyMinutes: " 5 ",
        maxReviews: " 2 ",
        reviewNotes: " Never change the API. ",
        mergeMethod: " Rebase ",
        protectedPaths: " migrations/**, *.lock ",
        autoApprove: true,
        autoMerge: true,
        requireChecks: false,
      }),
    ).toEqual({
      ...FACTORY_DEFAULT_SETTINGS,
      baseBranch: "develop",
      checkCommand: "npm run check",
      everyMinutes: 5,
      maxReviews: 2,
      reviewNotes: "Never change the API.",
      mergeMethod: "rebase",
      protectedPaths: "migrations/**, *.lock",
      autoApprove: true,
      autoMerge: true,
      requireChecks: false,
    });
  });

  it("names the first field that is wrong and what to fix", () => {
    for (const [fields, field, message] of [
      [{ baseBranch: "  " }, "baseBranch", "Enter a branch name."],
      [{ baseBranch: "b".repeat(201) }, "baseBranch", "Use at most 200 characters."],
      [{ checkCommand: "c".repeat(2001) }, "checkCommand", "Use at most 2000 characters."],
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

describe("factory notes", () => {
  it("lists what the Factory said about each task, by name", () => {
    expect(
      factoryNotes(
        factory({
          items: [
            { taskId: uuid(1), specId: uuid(2) },
            { taskId: uuid(3), specId: uuid(4), taskName: "Inbox", note: "The build failed." },
            { taskId: uuid(5), specId: uuid(6), note: "The build was cancelled." },
          ],
        }),
      ),
    ).toEqual([
      { taskId: uuid(3), name: "Inbox", note: "The build failed." },
      { taskId: uuid(5), name: "A task that no longer exists", note: "The build was cancelled." },
    ]);
  });
});

describe("every project's Factory", () => {
  const projects = [
    { id: uuid(1), path: "/code/zeta", active: true },
    { id: uuid(2), path: "C:\\code\\alpha", active: false },
    { id: uuid(4), path: "/code/beta", active: false },
  ];
  const all = {
    factories: [
      { projectId: uuid(1), enabled: false, counts: [9, 9, 9, 9, 9, 9] },
      {
        projectId: uuid(2),
        enabled: true,
        lastStartedAt: "2026-12-10T08:00:00.000Z",
        counts: [1, 2, 3, 4, 5, 6],
      },
      // A Factory of a project this window does not list has no card.
      { projectId: uuid(3), enabled: true, counts: [9, 9, 9, 9, 9, 9] },
    ],
  };

  it("gives every project with a saved Factory a card, by name", () => {
    expect(factoryCards(projects, all)).toEqual([
      { id: uuid(2), name: "alpha", path: "C:\\code\\alpha", enabled: true, attention: 6 },
      // A Factory that is off holds no columns, so it needs no attention.
      { id: uuid(1), name: "zeta", path: "/code/zeta", enabled: false, attention: 0 },
    ]);
    expect(factoryCards(projects, undefined)).toEqual([]);
    expect(factoryCards(projects, { factories: [{ projectId: uuid(4), enabled: true }] })).toEqual([
      { id: uuid(4), name: "beta", path: "/code/beta", enabled: true, attention: 0 },
    ]);
  });

  it("offers New Factory every project without one", () => {
    expect(factoryCandidates(projects, all).map((project) => project.id)).toEqual([uuid(4)]);
    expect(factoryCandidates(projects, undefined).map((project) => project.id)).toEqual([
      uuid(2),
      uuid(4),
      uuid(1),
    ]);
  });

  it("puts every field in the group that shows it", () => {
    expect(SETTINGS_GROUPS).toEqual(["build", "review", "merge"]);
    expect(settingsGroup("maxAttempts")).toBe("build");
    expect(settingsGroup("reviewNotes")).toBe("review");
    expect(settingsGroup("protectedPaths")).toBe("merge");
    for (const field of Object.keys(settingsDraft(FACTORY_DEFAULT_SETTINGS)))
      expect(SETTINGS_GROUPS).toContain(settingsGroup(field as "baseBranch"));
  });
});
