import { describe, expect, it, vi } from "vitest";
import {
  type WorkflowOpenDecision,
  workflowDeliveryRows,
  workflowLimitRows,
  workflowPermissionActions,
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

describe("workflowLimitRows", () => {
  it("shows what each limit has used of what it allows, and what a person added", () => {
    expect(
      workflowLimitRows(
        {
          limits: [
            { kind: "time", used: 61, allowed: 90, added: 45 },
            { kind: "retries", taskIndex: 1, used: 1, allowed: 1, added: 0 },
            { kind: "retries", taskIndex: 0, used: 3, allowed: 4, added: 2 },
            { kind: "retries", taskIndex: 9, used: 0, allowed: 1, added: 1 },
          ],
        },
        [{ name: "Parser" }, { name: "Printer" }],
      ),
    ).toEqual([
      { label: "Running time", value: "61 of 90 minutes (45 minutes added)" },
      { label: "Retries: Printer", value: "1 of 1 retry" },
      { label: "Retries: Parser", value: "3 of 4 retries (2 retries added)" },
      { label: "Retries", value: "0 of 1 retry (1 retry added)" },
    ]);
    expect(workflowLimitRows({}, [])).toEqual([]);
    expect(workflowLimitRows(undefined, [])).toEqual([]);
  });
});

describe("workflowDeliveryRows", () => {
  it("lists each step taken with the finished work, in order, with its latest note", () => {
    expect(
      workflowDeliveryRows({
        delivery: [
          { stage: "push and pull request", note: "Pushed code60/factory-7.", at: "t1" },
          { stage: "review", note: "The reviewer approved commit abc1234.", at: "t2" },
        ],
      }),
    ).toEqual([
      { label: "After the build 1: push and pull request", value: "Pushed code60/factory-7." },
      { label: "After the build 2: review", value: "The reviewer approved commit abc1234." },
    ]);
    expect(workflowDeliveryRows({})).toEqual([]);
    expect(workflowDeliveryRows(undefined)).toEqual([]);
  });
});
