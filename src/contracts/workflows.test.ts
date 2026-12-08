import { describe, expect, it } from "vitest";
import { isStagedWorkflow, workflowDraftReplySchema, workflowStageProblems } from "./workflows.js";

const task = (id: string, stage: number, lane: string, needs: string[] = []) => ({
  id,
  stage,
  lane,
  needs,
});

describe("workflow stages (KB-ARCH-017 section 2.1)", () => {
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

  it("checks the stages of a drafted workflow", () => {
    const fields = { name: "Task", instructions: "I", verify: "V", checks: [] };
    const draft = (tasks: object[]) =>
      workflowDraftReplySchema.safeParse({ message: "m", draft: { name: "W", tasks } });
    expect(draft([fields]).success).toBe(true);
    expect(draft([{ ...fields, ...task("T1", 1, "Lane A") }]).success).toBe(true);
    expect(draft([{ ...fields, lane: "Lane A" }]).success).toBe(false);
  });
});
