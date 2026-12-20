import { describe, expect, it } from "vitest";
import type { ProjectSpecSummary, SpecSteps } from "../../../bridge/index.js";
import { specApprover, specListRows, specState, specStatuses } from "./spec-state.js";

type Status = SpecSteps["intent"]["status"];
const steps = (
  intent: Status,
  requirements: Status = "empty",
  design: Status = "empty",
  plan: Status = "empty",
): SpecSteps => ({
  intent: { status: intent },
  requirements: { status: requirements },
  design: { status: design },
  plan: { status: plan },
});
const approved = steps("approved", "approved", "approved", "approved");

describe("specApprover", () => {
  it("says who approved an approved spec, and nothing before approval or for an older record", () => {
    const by = (approvedBy: SpecSteps["plan"]["approvedBy"]): SpecSteps => ({
      ...approved,
      requirements: { status: "approved", approvedBy },
    });
    expect(specApprover(by({ kind: "person" }))).toBe("Approved by you");
    expect(specApprover(by({ kind: "agent", role: "relay" }))).toBe("Approved by Relay");
    expect(specApprover(by({ kind: "system", role: "line" }))).toBe(
      "Approved by Code60 (factory line)",
    );
    expect(specApprover(approved)).toBeUndefined();
    expect(
      specApprover({
        ...approved,
        requirements: { status: "draft", approvedBy: { kind: "person" } },
      }),
    ).toBeUndefined();
  });
});

describe("specState", () => {
  it("names the next step to write, then says the spec needs approval", () => {
    expect(specState(steps("empty"), undefined)).toBe("Intent not written");
    expect(specState(steps("draft"), "spec")).toBe("Requirements not written");
    expect(specState(steps("draft", "draft", "empty"), "spec")).toBe("Needs approval");
    expect(specState(steps("draft", "draft", "draft", "draft"), "spec")).toBe("Needs approval");
    // A change after approval returns steps to draft, so the spec needs approval again.
    expect(specState(steps("approved", "draft", "approved", "draft"), "spec")).toBe(
      "Needs approval",
    );
  });

  it("says Ready once all four steps are approved", () => {
    expect(specState(approved, "ready")).toBe("Ready");
    expect(specState(approved, undefined)).toBe("Ready");
  });

  it("names the stage once the Factory or a run by hand has it", () => {
    expect(specState(approved, "factory-queued")).toBe("Queued");
    expect(specState(approved, "factory-building")).toBe("Active");
    expect(specState(approved, "factory-review")).toBe("Review");
    expect(specState(approved, "factory-deploying")).toBe("Merging");
    expect(specState(approved, "factory-attention")).toBe("Needs attention");
    expect(specState(approved, "running")).toBe("Running");
    expect(specState(approved, "done")).toBe("Done");
  });
});

describe("the list of every spec", () => {
  const summary = (
    id: string,
    title: string,
    updatedAt: string,
    shown: SpecSteps = steps("draft"),
  ): ProjectSpecSummary => ({
    id,
    title,
    steps: shown,
    revision: 1,
    updatedAt,
    contextItems: 0,
    projectId: "01900000-0000-4000-8000-000000000020",
  });
  const older = summary("01900000-0000-4000-8000-000000000001", "Inbox", "2026-12-01T10:00:00Z");
  const newer = summary(
    "01900000-0000-4000-8000-000000000002",
    "Alerts",
    "2026-12-02T10:00:00Z",
    approved,
  );

  it("reads each spec's status from every project's tasks", () => {
    expect(specStatuses(undefined).size).toBe(0);
    const statuses = specStatuses({
      boards: [
        {
          projectId: newer.projectId,
          tasks: [
            {
              id: "01900000-0000-4000-8000-0000000000aa",
              specId: newer.id,
              name: "Alerts",
              tags: [],
              status: "factory-building",
              position: 0,
              revision: 1,
              createdAt: "2026-12-02T10:00:00Z",
              updatedAt: "2026-12-02T10:00:00Z",
            },
          ],
        },
      ],
      omitted: 0,
    });
    expect(statuses.get(newer.id)).toBe("factory-building");
  });

  it("lists specs newest first with their project and their one state", () => {
    const rows = specListRows(
      [older, newer],
      new Map([[newer.id, "factory-building" as const]]),
      () => "app",
    );
    expect(rows).toEqual([
      {
        id: newer.id,
        title: "Alerts",
        project: "app",
        state: "Active",
        updatedAt: newer.updatedAt,
      },
      {
        id: older.id,
        title: "Inbox",
        project: "app",
        state: "Requirements not written",
        updatedAt: older.updatedAt,
      },
    ]);
  });
});
