import { expect, it } from "vitest";
import {
  parseAction,
  parseOrchestrationChatAction,
  savedChatSchema,
  taskContextSchema,
} from "./index.js";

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

const savedChat = {
  format: 1,
  directoryId: "00000000-0000-4000-8000-000000000002",
  runId: "chat-1",
  provider: "claude",
  commandHash: "a".repeat(64),
  archived: false,
  selectedAt: 1,
  tasks: [task],
};
const queued = {
  id: "00000000-0000-4000-8000-000000000003",
  text: "Then run the tests",
  command: "review",
  files: [{ name: "notes.txt", text: "context" }],
  queuedAt: 2,
  state: "held",
};

it("reads saved chats with and without a message queue", () => {
  expect(savedChatSchema.safeParse(savedChat).success).toBe(true);
  expect(savedChatSchema.safeParse({ ...savedChat, queue: [] }).success).toBe(true);
  const parsed = savedChatSchema.parse({
    ...savedChat,
    queue: [
      queued,
      { ...queued, id: "00000000-0000-4000-8000-000000000004", state: "failed", error: "Refused" },
    ],
  });
  expect(parsed.queue?.map((item) => item.state)).toEqual(["held", "failed"]);
  expect(
    savedChatSchema.safeParse({ ...savedChat, queue: [{ ...queued, path: "/x" }] }).success,
  ).toBe(false);
  expect(
    savedChatSchema.safeParse({ ...savedChat, queue: [{ ...queued, state: "sent" }] }).success,
  ).toBe(false);
  expect(savedChatSchema.safeParse({ ...savedChat, queue: Array(21).fill(queued) }).success).toBe(
    false,
  );
});

it("accepts a delivery choice on sends and bounded queue actions", () => {
  const send = { type: "send", id: "chat-1", text: "Next" };
  expect(parseOrchestrationChatAction(send)).toEqual(send);
  expect(parseOrchestrationChatAction({ ...send, delivery: "interrupt" })).toMatchObject({
    delivery: "interrupt",
  });
  expect(() => parseOrchestrationChatAction({ ...send, delivery: "later" })).toThrow();
  for (const type of ["remove-queued", "edit-queued", "send-queued-now"])
    expect(parseOrchestrationChatAction({ type, id: "chat-1", itemId: queued.id })).toEqual({
      type,
      id: "chat-1",
      itemId: queued.id,
    });
  expect(() =>
    parseOrchestrationChatAction({ type: "remove-queued", id: "chat-1", itemId: "../x" }),
  ).toThrow();
  for (const type of ["clear-queue", "resume-queue"])
    expect(parseOrchestrationChatAction({ type, id: "chat-1" })).toEqual({ type, id: "chat-1" });
  expect(() =>
    parseOrchestrationChatAction({ type: "clear-queue", id: "chat-1", itemId: queued.id }),
  ).toThrow();
});

it("accepts a delivery choice on worker replies but not on continue", () => {
  expect(parseAction({ type: "reply", id: "run-1", text: "Next", delivery: "queue" })).toEqual({
    type: "reply",
    id: "run-1",
    text: "Next",
    delivery: "queue",
  });
  expect(() =>
    parseAction({ type: "continue", id: "run-1", text: "Next", delivery: "queue" }),
  ).toThrow();
  expect(parseAction({ type: "send-queued-now", id: "run-1", itemId: queued.id })).toEqual({
    type: "send-queued-now",
    id: "run-1",
    itemId: queued.id,
  });
  expect(parseAction({ type: "resume-queue", id: "run-1" })).toEqual({
    type: "resume-queue",
    id: "run-1",
  });
});

it("reads saved chats with and without a Chat History position", () => {
  // Chats saved before reordering existed have no position and still load.
  expect(savedChatSchema.parse(savedChat)).not.toHaveProperty("position");
  expect(savedChatSchema.parse({ ...savedChat, position: 3 }).position).toBe(3);
  for (const position of [-1, 1.5, 10_001, "1"])
    expect(savedChatSchema.safeParse({ ...savedChat, position }).success).toBe(false);
});

it("accepts a project's chat order once each, bounded", () => {
  const projectId = "00000000-0000-4000-8000-000000000009";
  const reorder = { type: "reorder", projectId, ids: ["chat-2", "chat-1"] };
  expect(parseOrchestrationChatAction(reorder)).toEqual(reorder);
  expect(() => parseOrchestrationChatAction({ ...reorder, ids: ["chat-1", "chat-1"] })).toThrow(
    "List each chat once",
  );
  expect(() => parseOrchestrationChatAction({ ...reorder, ids: [] })).toThrow();
  expect(() => parseOrchestrationChatAction({ ...reorder, ids: ["../x"] })).toThrow();
  expect(() => parseOrchestrationChatAction({ ...reorder, projectId: "p" })).toThrow();
  expect(() => parseOrchestrationChatAction({ type: "reorder", ids: ["chat-1"] })).toThrow();
  expect(() =>
    parseOrchestrationChatAction({
      ...reorder,
      ids: Array.from({ length: 501 }, (_, i) => `c${i}`),
    }),
  ).toThrow();
  expect(() => parseOrchestrationChatAction({ ...reorder, id: "chat-1" })).toThrow();
});
