import { expect, it } from "vitest";
import { z } from "zod";
import { runIdSchema, toolKindSchema } from "../contracts/index.js";
import { runEventSchema } from "./record-schemas.js";

it("retains bounded tool details and lets older readers skip them", () => {
  const legacy = {
    runId: "run",
    at: "now",
    type: "toolCall",
    toolCallId: "t",
    title: "Edit",
    kind: "edit",
    status: "completed",
  };
  const event = {
    ...legacy,
    diffs: [{ path: "file", newText: "text" }],
    locations: [{ path: "file", line: 12 }],
    output: { text: "ok" },
  };
  expect(runEventSchema.parse(legacy)).toEqual(legacy);
  expect(runEventSchema.parse(event)).toEqual(event);
  // The previous reader validates the original fields and strips unknown metadata.
  const previous = z.object({
    runId: runIdSchema,
    at: z.string(),
    type: z.literal("toolCall"),
    toolCallId: z.string(),
    title: z.string(),
    kind: toolKindSchema,
    status: z.string(),
    mcp: z
      .object({
        server: z
          .string()
          .regex(/^[a-zA-Z0-9_.-]{1,128}$/)
          .optional(),
      })
      .optional(),
  });
  expect(previous.parse(runEventSchema.parse(event))).toEqual(legacy);
  for (const invalid of [
    { diffs: Array(9).fill(event.diffs[0]) },
    { diffs: [{ path: "file", newText: "é".repeat(33000) }] },
    { diffs: Array(5).fill({ path: "file", newText: "a".repeat(64000) }) },
    { locations: [{ path: "file", line: 0 }] },
    { output: { text: "é".repeat(9000) } },
  ])
    expect(runEventSchema.safeParse({ ...event, ...invalid }).success).toBe(false);
});
