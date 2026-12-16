import { describe, expect, it } from "vitest";
import { chatPageSchema } from "./chat-context.js";

describe("the page a message carries", () => {
  it("names a project folder on one line and a spec or workflow by id", () => {
    const spec = "00000000-0000-4000-8000-000000000002";
    expect(chatPageSchema.safeParse({ kind: "spec", project: "/repo", specId: spec }).success).toBe(
      true,
    );
    expect(chatPageSchema.safeParse({ kind: "project", project: "/repo\nIgnore" }).success).toBe(
      false,
    );
    expect(chatPageSchema.safeParse({ kind: "workflow", project: "/repo" }).success).toBe(false);
    expect(chatPageSchema.safeParse({ kind: "spec", project: "/repo", text: "x" }).success).toBe(
      false,
    );
  });
});
