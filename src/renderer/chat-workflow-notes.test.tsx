import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { RunEvent } from "../core/index.js";
import { chatTimeline } from "./chat-timeline.js";
import { WorkflowNotice } from "./chat-transcript.js";
import { OpenWorkflowContext } from "./open-page.js";
import { transcript } from "./transcript.js";

const WORKFLOW = "11111111-1111-4111-8111-111111111111";
const DRAFT = "22222222-2222-4222-8222-222222222222";
const note = (body: Record<string, unknown>): RunEvent =>
  ({ runId: "run", at: "2026-12-13T00:00:00.000Z", type: "note", ...body }) as RunEvent;

describe("Workflow notes in a chat", () => {
  it("keeps the Workflow or draft a tool acted on and reads the note in place", () => {
    const events = [
      note({ text: "Fix the parser", kind: "workflow", draftId: DRAFT }),
      note({ text: "Fix the parser", kind: "workflow", workflowId: WORKFLOW }),
      note({ text: "Session resumed" }),
    ];
    const blocks = transcript(events);
    expect(blocks.slice(0, 2).map((block) => block.workflow)).toEqual([
      { draftId: DRAFT },
      { workflowId: WORKFLOW },
    ]);
    expect(blocks[2]?.workflow).toBeUndefined();
    const { items } = chatTimeline({ events, status: "idle" });
    expect(items.map((item) => item.kind)).toEqual(["steps", "note", "note"]);
  });

  it("offers Open workflow inside the app, not for a draft, and nothing outside it", () => {
    const opened = renderToStaticMarkup(
      createElement(
        OpenWorkflowContext.Provider,
        { value: () => {} },
        createElement(WorkflowNotice, { name: "Fix the parser", target: { workflowId: WORKFLOW } }),
      ),
    );
    expect(opened).toContain("Workflow: Fix the parser");
    expect(opened).toContain("Open workflow");
    const draft = renderToStaticMarkup(
      createElement(
        OpenWorkflowContext.Provider,
        { value: () => {} },
        createElement(WorkflowNotice, { name: "Fix the parser", target: { draftId: DRAFT } }),
      ),
    );
    expect(draft).toContain("Workflow draft: Fix the parser");
    // A draft is started by the assistant that wrote it, so it has nothing to open.
    expect(draft).not.toContain("Open workflow");
    const outside = renderToStaticMarkup(
      createElement(WorkflowNotice, { name: "Fix the parser", target: { workflowId: WORKFLOW } }),
    );
    expect(outside).not.toContain("Open workflow");
  });
});
