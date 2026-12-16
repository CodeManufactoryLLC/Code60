import { describe, expect, it } from "vitest";
import { SPEC_LANES } from "./plugins/specs.js";
import { isStagedWorkflow, WORKFLOW_LANES, workflowStageProblems } from "./workflow-stages.js";
import { workflowDraftReplySchema, workflowRequestSchema } from "./workflows.js";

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

  it("carries where each task sits in a draft request, and nothing else new", () => {
    const request = (extra: Record<string, unknown>) => ({
      action: "draft",
      formId: "22222222-2222-4222-8222-222222222222",
      revision: 0,
      requestId: "33333333-3333-4333-8333-333333333333",
      fields: { name: "", tasks: [{ name: "A", instructions: "", verify: "", ...extra }] },
      messages: [{ role: "user", text: "Shorten the name" }],
    });
    const placed = { id: "T1", stage: 2, lane: "Lane B", needs: ["T0"] };
    expect(workflowRequestSchema.parse(request(placed))).toMatchObject({
      fields: { tasks: [placed] },
    });
    // An unfinished draft may hold half a placement: the reply and the review check the rules.
    expect(workflowRequestSchema.safeParse(request({ lane: "Lane A" })).success).toBe(true);
    expect(workflowRequestSchema.safeParse(request({ stage: 13 })).success).toBe(false);
    expect(workflowRequestSchema.safeParse(request({ worktree: "/tmp" })).success).toBe(false);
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

  it("checks the stages of a drafted workflow", () => {
    const fields = { name: "Task", instructions: "I", verify: "V", checks: [] };
    const draft = (tasks: object[]) =>
      workflowDraftReplySchema.safeParse({ message: "m", draft: { name: "W", tasks } });
    expect(draft([fields]).success).toBe(true);
    expect(draft([{ ...fields, ...task("T1", 1, "Lane A") }]).success).toBe(true);
    expect(draft([{ ...fields, lane: "Lane A" }]).success).toBe(false);
  });
});

describe("workflow draft reply", () => {
  it("reads a null draft as a question with no draft", () => {
    const reply = workflowDraftReplySchema.parse({ message: "Which files?", draft: null });
    expect(reply).toEqual({ message: "Which files?" });
    expect("draft" in reply && reply.draft !== undefined).toBe(false);
    expect(workflowDraftReplySchema.safeParse({ message: "m", draft: "none" }).success).toBe(false);
  });
});
