import { describe, expect, it, vi } from "vitest";
import { type WorkflowOpenDecision, workflowPermissionActions } from "./workflow-task-list.js";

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
