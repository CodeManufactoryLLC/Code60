import { describe, expect, it } from "vitest";
import type { ProjectSpecSummary, SpecSteps } from "../../../bridge/index.js";
import {
  type SpecActionInput,
  sectionState,
  specActions,
  specListRows,
  specState,
  specStatuses,
} from "./spec-state.js";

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

describe("specState", () => {
  it("names the next step that needs the person while the spec is a draft", () => {
    expect(specState(steps("empty"), undefined)).toBe("Intent not written");
    expect(specState(steps("draft"), "spec")).toBe("Intent needs approval");
    expect(specState(steps("approved", "approved", "empty"), "spec")).toBe("Design not written");
    expect(specState(steps("approved", "approved", "approved", "draft"), "spec")).toBe(
      "Plan needs approval",
    );
  });

  it("says Ready once all four steps are approved", () => {
    expect(specState(approved, "ready")).toBe("Ready");
    expect(specState(approved, undefined)).toBe("Ready");
  });

  it("names the stage once the Factory or a run by hand has it", () => {
    expect(specState(approved, "factory-queued")).toBe("Queued");
    expect(specState(approved, "factory-building")).toBe("Building");
    expect(specState(approved, "factory-review")).toBe("In review");
    expect(specState(approved, "factory-deploying")).toBe("Deploying");
    expect(specState(approved, "factory-attention")).toBe("Needs attention");
    expect(specState(approved, "running")).toBe("Running");
    expect(specState(approved, "done")).toBe("Done");
  });
});

describe("sectionState", () => {
  it("offers Approve on the next written step, and says how the others stand", () => {
    const shown = steps("approved", "draft", "draft");
    expect(sectionState(shown, "intent")).toEqual({ text: "Approved", approve: false });
    expect(sectionState(shown, "requirements")).toEqual({ text: undefined, approve: true });
    expect(sectionState(shown, "design")).toEqual({ text: "Not approved", approve: false });
    // An unwritten step's body says so; its heading row stays empty.
    expect(sectionState(shown, "plan")).toEqual({ text: undefined, approve: false });
  });

  it("marks a step an earlier change left out of date", () => {
    const stale: SpecSteps = {
      ...steps("approved", "draft", "draft"),
      design: { status: "draft", outdated: true },
    };
    expect(sectionState(stale, "design")).toEqual({ text: "Outdated", approve: false });
    const next: SpecSteps = { ...stale, requirements: { status: "draft", outdated: true } };
    expect(sectionState(next, "requirements")).toEqual({ text: "Outdated", approve: true });
  });

  it("leaves the step the header approves to the header", () => {
    const shown = steps("approved", "draft", "draft");
    expect(sectionState(shown, "requirements", "requirements")).toEqual({
      text: undefined,
      approve: false,
    });
    // Another step is unaffected.
    expect(sectionState(shown, "intent", "requirements")).toEqual({
      text: "Approved",
      approve: false,
    });
  });
});

describe("specActions", () => {
  const input = (over: Partial<SpecActionInput> = {}): SpecActionInput => ({
    steps: steps("approved", "empty"),
    status: "spec",
    factoryOn: false,
    assistant: true,
    queue: true,
    run: true,
    back: true,
    resync: false,
    workflowId: undefined,
    ...over,
  });

  it("writes the next unwritten step with the assistant", () => {
    expect(specActions(input())).toEqual({ primary: "write", menu: [] });
    // Without an assistant there is nothing to do yet.
    expect(specActions(input({ assistant: false }))).toEqual({ primary: undefined, menu: [] });
  });

  it("approves the next written step, with the assistant in the menu", () => {
    expect(specActions(input({ steps: steps("draft") }))).toEqual({
      primary: "approve",
      menu: ["write"],
    });
    expect(specActions(input({ steps: steps("draft"), status: undefined })).primary).toBe(
      "approve",
    );
  });

  it("adds a Ready spec to the Factory queue when the Factory is on, else runs it by hand", () => {
    expect(specActions(input({ steps: approved, status: "ready", factoryOn: true }))).toEqual({
      primary: "queue",
      menu: ["run", "write"],
    });
    expect(specActions(input({ steps: approved, status: "ready" }))).toEqual({
      primary: "run",
      menu: ["queue", "write"],
    });
    expect(
      specActions(input({ steps: approved, status: "ready", run: false, assistant: false })),
    ).toEqual({ primary: "queue", menu: [] });
    expect(
      specActions(
        input({ steps: approved, status: "ready", run: false, queue: false, assistant: false }),
      ),
    ).toEqual({ primary: undefined, menu: [] });
  });

  it("opens the workflow while the spec builds, and offers Back to Ready", () => {
    const workflowId = "01900000-0000-4000-8000-000000000077";
    expect(specActions(input({ steps: approved, status: "factory-building", workflowId }))).toEqual(
      { primary: "open-workflow", menu: ["back", "write"] },
    );
    expect(specActions(input({ steps: approved, status: "running", workflowId })).primary).toBe(
      "open-workflow",
    );
    expect(specActions(input({ steps: approved, status: "factory-building" })).primary).toBe(
      undefined,
    );
    expect(specActions(input({ steps: approved, status: "factory-queued" }))).toEqual({
      primary: undefined,
      menu: ["back", "write"],
    });
  });

  it("runs a stopped or finished spec again by hand from the menu", () => {
    expect(specActions(input({ steps: approved, status: "factory-attention" }))).toEqual({
      primary: undefined,
      menu: ["back", "run", "write"],
    });
    expect(
      specActions(input({ steps: approved, status: "done", back: false, assistant: false })),
    ).toEqual({ primary: undefined, menu: ["run"] });
  });

  it("puts Resync first in the menu when steps are out of date", () => {
    expect(specActions(input({ steps: steps("draft"), resync: true })).menu).toEqual([
      "resync",
      "write",
    ]);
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
        state: "Building",
        updatedAt: newer.updatedAt,
      },
      {
        id: older.id,
        title: "Inbox",
        project: "app",
        state: "Intent needs approval",
        updatedAt: older.updatedAt,
      },
    ]);
  });
});
