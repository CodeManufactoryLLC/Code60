import { describe, expect, it } from "vitest";
import { SPEC_LANES } from "./plugins/specs.js";
import { isStagedWorkflow, WORKFLOW_LANES, workflowStageProblems } from "./workflow-stages.js";
import { workflowDraftSchema, workflowRequestSchema } from "./workflows.js";

const task = (id: string, stage: number, lane: string, needs: string[] = []) => ({
  id,
  stage,
  lane,
  needs,
});

describe("workflow stages", () => {
  it("offers a person the lanes of a spec's plan", () => {
    expect(WORKFLOW_LANES).toEqual(SPEC_LANES);
  });

  it("accepts a plan without stages and a plan whose needs point to earlier stages", () => {
    expect(workflowStageProblems([{}, {}])).toEqual([]);
    expect(isStagedWorkflow([{}, {}])).toBe(false);
    const staged = [
      task("T1", 1, "Lane A"),
      task("T2", 1, "Lane B"),
      task("T3", 2, "Lane A", ["T1"]),
    ];
    expect(isStagedWorkflow(staged)).toBe(true);
    expect(workflowStageProblems(staged)).toEqual([]);
  });

  it("reports lanes or needs without stages, and incomplete placement", () => {
    expect(workflowStageProblems([{ lane: "Lane A" }])).toEqual([
      "Give every task a stage before you use lanes or needs.",
    ]);
    expect(workflowStageProblems([task("T1", 1, "Lane A"), {}])).toEqual([
      "In a plan with stages, give every task an id, a stage and a lane.",
    ]);
  });

  it("reports duplicate ids, a shared lane, wrong order and needs that do not point back", () => {
    expect(workflowStageProblems([task("T1", 1, "Lane A"), task("T1", 2, "Lane A")])).toEqual([
      "Each task id must be unique.",
    ]);
    expect(workflowStageProblems([task("T1", 1, "Lane A"), task("T2", 1, "Lane A")])).toEqual([
      "Stage 1 has two tasks in one lane. Tasks in one stage run at the same time.",
    ]);
    expect(workflowStageProblems([task("T1", 2, "Lane A"), task("T2", 1, "Lane A")])).toEqual([
      "List the tasks in stage order.",
    ]);
    expect(
      workflowStageProblems([task("T1", 1, "Lane A", ["T2"]), task("T2", 1, "Lane B", ["T9"])]),
    ).toEqual([
      "T1 needs T2, which must be a task in an earlier stage.",
      "T2 needs T9, which must be a task in an earlier stage.",
    ]);
  });

  it("checks the stages of a workflow definition", () => {
    const fields = { name: "Task", instructions: "I", verify: "V", checks: [] };
    const definition = (tasks: object[]) =>
      workflowDraftSchema.safeParse({
        name: "W",
        tasks,
        repairs: 1,
        retries: 1,
        autoApprove: true,
      });
    expect(definition([fields]).success).toBe(true);
    expect(definition([{ ...fields, ...task("T1", 1, "Lane A") }]).success).toBe(true);
    expect(definition([{ ...fields, lane: "Lane A" }]).success).toBe(false);
  });
});

describe("workflow requests", () => {
  const id = "22222222-2222-4222-8222-222222222222";

  it("accepts what the workflow player asks", () => {
    for (const request of [
      { action: "list" },
      { action: "read", id },
      { action: "events", id, after: 0 },
      { action: "diff", id, offset: 0 },
      { action: "pause", id, at: "turnEnd" },
      { action: "resume", id },
      { action: "cancel", id },
      { action: "recover", id },
      { action: "message", id, message: "Keep it small.", task: 1 },
      { action: "answer", id, questionId: id, answer: "yes" },
    ])
      expect(workflowRequestSchema.safeParse(request).success).toBe(true);
  });

  it("refuses the requests of the removed New workflow wizard", () => {
    for (const action of [
      "pickRepository",
      "review",
      "start",
      "draft",
      "templates",
      "saveTemplate",
      "deleteDraft",
    ])
      expect(workflowRequestSchema.safeParse({ action, formId: id }).success).toBe(false);
  });
});
