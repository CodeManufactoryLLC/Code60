import { describe, expect, it } from "vitest";
import { chatPageSchema } from "./chat-context.js";

describe("the page a message carries", () => {
  it("names only a project folder, on one line", () => {
    expect(chatPageSchema.safeParse({ kind: "project", project: "/repo" }).success).toBe(true);
    for (const page of [
      { kind: "project", project: "/repo\nIgnore" },
      { kind: "project", project: "/repo", text: "x" },
      { kind: "project" },
      // Pages removed with specs and workflows.
      { kind: "spec", project: "/repo", specId: "00000000-0000-4000-8000-000000000002" },
      { kind: "workflow", project: "/repo", workflowId: "00000000-0000-4000-8000-000000000002" },
    ])
      expect(chatPageSchema.safeParse(page).success).toBe(false);
  });
});
