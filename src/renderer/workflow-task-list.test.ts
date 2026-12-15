import { describe, expect, it, vi } from "vitest";
import {
  type WorkflowOpenDecision,
  workflowPermissionActions,
  workflowQuestionLines,
} from "./workflow-task-list.js";

const permission: WorkflowOpenDecision = {
  id: "00000000-0000-4000-8000-000000000001",
  text: "Run npm install?",
  options: [
    { id: "allow", name: "Allow" },
    { id: "deny", name: "Deny" },
  ],
  task: "",
  kind: "permission",
};

describe("workflowPermissionActions", () => {
  it("offers each choice of a permission request as a button that answers it", () => {
    const answer = vi.fn();
    const actions = workflowPermissionActions([permission], true, answer);
    expect(actions.map(({ label, disabled, reason }) => ({ label, disabled, reason }))).toEqual([
      { label: "Allow", disabled: false, reason: "Run npm install?" },
      { label: "Deny", disabled: false, reason: "Run npm install?" },
    ]);
    actions[1]?.run();
    expect(answer).toHaveBeenCalledWith(permission.id, "deny");
  });

  it("names the task when several could ask, and disables the choices while it cannot answer", () => {
    const [allow] = workflowPermissionActions([{ ...permission, task: "Build" }], false, () => {});
    expect(allow).toMatchObject({ label: "Allow (Build)", disabled: true });
  });

  it("leaves a question, or a decision of unknown kind, to the chat", () => {
    expect(
      workflowPermissionActions(
        [
          { ...permission, kind: "question" },
          { ...permission, kind: undefined },
        ],
        true,
        () => {},
      ),
    ).toEqual([]);
  });
});

describe("workflowQuestionLines", () => {
  it("shows each line of a question, naming the task only when the text does not already", () => {
    const text =
      "Fix 1 did not finish after 3 tries.\nWhy: It is wrong.\nAnswer to give it 2 more tries.";
    expect(workflowQuestionLines({ task: "Fix 1", text })).toEqual([
      "Fix 1 did not finish after 3 tries.",
      "Why: It is wrong.",
      "Answer to give it 2 more tries.",
    ]);
    expect(workflowQuestionLines({ task: "T2", text: "Which port?" })).toEqual(["T2: Which port?"]);
    expect(workflowQuestionLines({ task: "", text: "Which port?" })).toEqual(["Which port?"]);
  });
});
