import { expect, it } from "vitest";
import { parseOrchestrationChatAction, savedChatSchema, taskContextSchema } from "./index.js";

const task = {
  id: "00000000-0000-4000-8000-000000000001",
  title: "Review",
  turn: 1,
  project: "/project",
  planIds: [],
  workers: [],
};

it("no longer accepts a tactic selection, and bounds task identity", () => {
  expect(() =>
    parseOrchestrationChatAction({
      type: "set-tactic",
      id: "chat-1",
      project: "/project",
      tactic: "independent-review",
    }),
  ).toThrow();
  expect(() =>
    parseOrchestrationChatAction({ type: "continue-task", id: "chat-1", taskId: "../x" }),
  ).toThrow();
});

it("bounds private records and refuses unknown persisted capabilities", () => {
  expect(taskContextSchema.safeParse({ id: "bad", prompt: "arbitrary" }).success).toBe(false);
  expect(taskContextSchema.safeParse({ ...task, prompt: "arbitrary" }).success).toBe(false);
  expect(savedChatSchema.safeParse({ format: 2 }).success).toBe(false);
});

it("reads the tactic fields of chats saved before tactics were removed", () => {
  expect(taskContextSchema.safeParse(task).success).toBe(true);
  const legacy = {
    ...task,
    cleared: true,
    tactic: { id: "independent-review", prompt: "Review." },
  };
  expect(taskContextSchema.safeParse(legacy).success).toBe(true);
  expect(taskContextSchema.safeParse({ ...task, tactic: null }).success).toBe(true);
});
