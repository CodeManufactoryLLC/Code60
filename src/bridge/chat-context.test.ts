import { expect, it } from "vitest";
import { chatFileSchema, chatReferenceSchema, parseOrchestrationChatAction } from "./index.js";

const reference = {
  reviewId: "b6555384-79d3-4e54-98ba-a1b262c1a6d1",
  revisionId: "73810d58-9e5c-4ad7-af25-930a42df1330",
  fileKey: "worker:saved.ts",
  side: "modified" as const,
  start: 2,
  end: 4,
};
it("preserves exact saved code addresses on Send and limits them to eight", () => {
  const request = {
    type: "send",
    id: "chat-1",
    text: "Please revise this.",
    references: Array.from({ length: 8 }, () => reference),
  };
  expect(parseOrchestrationChatAction(request)).toEqual(request);
  expect(() =>
    parseOrchestrationChatAction({ ...request, references: [...request.references, reference] }),
  ).toThrow();
  expect(
    chatReferenceSchema.parse({ reviewId: reference.reviewId, revisionId: reference.revisionId }),
  ).toEqual({
    reviewId: reference.reviewId,
    revisionId: reference.revisionId,
  });
});
it.each([
  { ...reference, reviewId: "../outside" },
  { ...reference, fileKey: "" },
  { ...reference, cwd: "/arbitrary" },
  { ...reference, start: 0 },
  { ...reference, end: 1 },
  { ...reference, start: undefined },
  { ...reference, end: undefined },
  { ...reference, side: undefined },
  { ...reference, fileKey: undefined },
  { ...reference, end: 1_000_001 },
])("rejects malformed or capability-bearing code reference %#", (value) => {
  expect(chatReferenceSchema.safeParse(value).success).toBe(false);
});
it("requires an opaque checkpoint and explicit draft replacement status for Undo", () => {
  const request = {
    type: "undo-request",
    id: "chat-1",
    checkpointId: reference.revisionId,
    replacesDraft: true,
  };
  expect(parseOrchestrationChatAction(request)).toEqual(request);
  for (const invalid of [
    { ...request, checkpointId: "/directory" },
    { ...request, replacesDraft: undefined },
    { ...request, targets: ["/directory"] },
    { ...request, force: true },
  ])
    expect(() => parseOrchestrationChatAction(invalid)).toThrow();
});
it("limits attached files by count, size, name and text, and allows attachment-only sends", () => {
  const file = { name: "notes.md", text: "hello" };
  const send = { type: "send", id: "chat-1", text: "" };
  expect(parseOrchestrationChatAction({ ...send, files: [file] })).toEqual({
    ...send,
    files: [file],
  });
  expect(parseOrchestrationChatAction({ ...send, references: [reference] })).toMatchObject({
    references: [reference],
  });
  expect(() => parseOrchestrationChatAction(send)).toThrow("The message is empty");
  expect(() =>
    parseOrchestrationChatAction({
      ...send,
      references: Array.from({ length: 4 }, () => reference),
      files: Array.from({ length: 5 }, () => file),
    }),
  ).toThrow("Attach at most 8");
  for (const name of ["", "dir/notes.md", "dir\\notes.md", "a\nb", "x".repeat(256)])
    expect(chatFileSchema.safeParse({ ...file, name }).success).toBe(false);
  for (const text of ["", "a\0b", "x".repeat(8001)])
    expect(chatFileSchema.safeParse({ ...file, text }).success).toBe(false);
  expect(chatFileSchema.safeParse({ ...file, path: "/Users/me/notes.md" }).success).toBe(false);
  expect(chatFileSchema.parse({ ...file, text: "x".repeat(8000) }).text).toHaveLength(8000);
});
