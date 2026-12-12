import { describe, expect, it, vi } from "vitest";
import { FACTORY_DEFAULT_SETTINGS, type Factory } from "../../../bridge/index.js";
import { factoryApi } from "./factory-api.js";
import {
  draftSettings,
  FACTORY_STEPS,
  factoryCell,
  factoryNotes,
  factoryRows,
  factorySummary,
  factoryTableColumns,
  settingsDraft,
} from "./factory-model.js";

const uuid = (n: number) => `01900000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const factory = (fields: Partial<Factory> = {}): Factory => ({
  enabled: false,
  revision: 0,
  settings: FACTORY_DEFAULT_SETTINGS,
  items: [],
  ...fields,
});

describe("factory summary", () => {
  it("says what turning it on does", () => {
    expect(factorySummary(factory({ revision: 2 }))).toEqual({
      state: "The Factory is off for this project.",
      detail:
        "Turning it on locks the columns Spec, Queued, Building, In review, Deploying and Needs attention of this project's board, so only the Factory moves a task into them. While it is off, a person can move tasks into them.",
      action: "Turn on",
      enable: true,
    });
  });

  it("counts specs in progress and approved specs while it is on", () => {
    const summary = factorySummary(
      factory({
        enabled: true,
        revision: 1,
        items: [
          { taskId: uuid(1), specId: uuid(2) },
          { taskId: uuid(3), specId: uuid(4), approvedRevision: 9 },
          { taskId: uuid(5), specId: uuid(6), approvedRevision: 4 },
        ],
      }),
    );
    expect(summary).toMatchObject({
      state: "The Factory is on for this project.",
      action: "Turn off",
      enable: false,
    });
    expect(summary.detail).toContain(
      "1 task with a spec in progress, 2 tasks with an approved spec and 0 tasks building.",
    );
    expect(FACTORY_STEPS).toHaveLength(11);
  });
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

  it("names the first thing wrong", () => {
    for (const [fields, problem] of [
      [{ baseBranch: "  " }, "Enter the branch each build starts from."],
      [{ baseBranch: "b".repeat(201) }, "The branch name can have at most 200 characters."],
      [{ checkCommand: "c".repeat(2001) }, "The check command can have at most 2000 characters."],
      [{ everyMinutes: "0" }, "Minutes between builds must be a whole number from 1 to 1440."],
      [{ maxMinutes: "1.5" }, "Minutes for one build must be a whole number from 1 to 10080."],
      [{ maxAttempts: "11" }, "Builds for one task must be a whole number from 1 to 10."],
      [{ maxReviews: "0" }, "Reviews for one task must be a whole number from 1 to 10."],
      [
        { reviewNotes: "n".repeat(2001) },
        "The notes for the reviewer can have at most 2000 characters.",
      ],
      [{ mergeMethod: "fast-forward" }, "The merge method must be squash, merge or rebase."],
      [
        { protectedPaths: "p".repeat(2001) },
        "The protected paths can have at most 2000 characters.",
      ],
    ] as const)
      expect(draftSettings({ ...draft, ...fields })).toBe(problem);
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
      { taskId: uuid(5), name: "A deleted task", note: "The build was cancelled." },
    ]);
  });
});

describe("every project's Factory", () => {
  it("gives every known project a row, and a project with no saved Factory has it off", () => {
    const projects = [
      { id: uuid(1), path: "/code/app", active: true },
      { id: uuid(2), path: "C:\\code\\other", active: false },
    ];
    const rows = factoryRows(projects, {
      factories: [
        {
          projectId: uuid(2),
          enabled: true,
          lastStartedAt: "2026-12-10T08:00:00.000Z",
          counts: [1, 2, 3, 4, 5, 6],
        },
        // A Factory of a project this window does not list adds no row.
        { projectId: uuid(3), enabled: true, counts: [9, 9, 9, 9, 9, 9] },
      ],
    });
    expect(rows).toEqual([
      {
        id: uuid(1),
        project: "app",
        factory: "Off",
        spec: 0,
        queued: 0,
        building: 0,
        review: 0,
        deploying: 0,
        attention: 0,
        started: "",
      },
      {
        id: uuid(2),
        project: "other",
        factory: "On",
        spec: 1,
        queued: 2,
        building: 3,
        review: 4,
        deploying: 5,
        attention: 6,
        started: "2026-12-10T08:00:00.000Z",
      },
    ]);
    const [off, on] = rows;
    if (!off || !on) throw new Error("Rows missing");
    expect(factoryCell(off, "spec")).toBe("");
    expect(factoryCell(off, "started")).toBe("");
    expect(factoryCell(on, "attention")).toBe("6");
    expect(factoryCell(on, "started")).not.toBe("");
    expect(factoryTableColumns.map((column) => column.title)).toEqual([
      "Project",
      "Factory",
      "Spec",
      "Queued",
      "Building",
      "In review",
      "Deploying",
      "Needs attention",
      "Last build started",
    ]);
  });
});
