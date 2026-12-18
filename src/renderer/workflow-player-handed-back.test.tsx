import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ApplicationClient, WorkflowRecord } from "../bridge/index.js";
import { emptyWorkflowClock } from "./workflow-activity.js";
import { WorkflowPlayer } from "./workflow-player.js";

const specId = "9d6c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b";
const questionId = "1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b";
const choices = [
  { id: "repair", label: "Repair the findings", detail: "Starts a repair and a review." },
  { id: "leave", label: "Leave it in Needs attention" },
];

function record(snapshot: object, origin: object | null = factory): WorkflowRecord {
  return {
    id: "workflow-1",
    name: "Build the spec",
    repository: "/repo",
    worktree: "/repo-worktree",
    branch: "code60/workflow-1",
    baseline: "a".repeat(40),
    ...(origin ? { origin } : {}),
    definition: { name: "Build the spec", tasks: [] },
    state: "submitted",
    createdAt: "2026-12-18T12:00:00.000Z",
    snapshot: { tasks: [], accepted: [], attempts: [], ...snapshot },
  } as unknown as WorkflowRecord;
}

const factory = { kind: "factory", taskId: "t-1", specId, specRevision: 1 };
const handedBack = { choice: "repair", label: "Repair the findings" };

function render(
  value: WorkflowRecord,
  options: {
    factoryItem?: { asked?: boolean };
    onOpenFactorySpec?: (specId: string) => void;
  } = {},
) {
  return renderToStaticMarkup(
    <WorkflowPlayer
      api={{} as ApplicationClient}
      record={value}
      providerLabel="Claude"
      active
      polling={false}
      connected
      actionError=""
      activity={{ events: [], trimmed: false, clock: emptyWorkflowClock }}
      busy=""
      act={async () => true}
      factoryItem={options.factoryItem}
      onOpenFactorySpec={options.onOpenFactorySpec}
    />,
  );
}

describe("a Factory build's stop question in the workflow player", () => {
  it("shows the question with one button per choice and an optional note (REQ-1.1)", () => {
    const html = render(
      record({
        status: "paused",
        decisions: [
          {
            id: questionId,
            text: "Your decision: the review limit was reached.",
            choices,
            taskIndex: 0,
            kind: "choice",
          },
        ],
      }),
    );
    expect(html).toContain("Your decision: the review limit was reached.");
    expect(html).toContain(">Repair the findings</button>");
    expect(html).toContain('title="Starts a repair and a review."');
    expect(html).toContain(">Leave it in Needs attention</button>");
    expect(html).toContain("Note (optional)");
    // Choices replace the free answer and its Send button.
    expect(html).not.toContain("Send answer");
  });

  it("keeps the free answer for a question without choices", () => {
    const html = render(
      record({
        status: "paused",
        decisions: [{ id: questionId, text: "Which API?", taskIndex: 0, kind: "question" }],
      }),
    );
    expect(html).toContain("Send answer");
    expect(html).not.toContain("Note (optional)");
  });
});

describe("a Factory build handed back to the Factory", () => {
  const answered = record({ status: "completed", handedBack });

  it("says it was handed back, with the chosen step, and links to the spec's row (REQ-3.1, REQ-3.2)", () => {
    const html = render(answered, { factoryItem: { asked: true }, onOpenFactorySpec: () => {} });
    expect(html).toContain("Handed back to the Factory: Repair the findings");
    expect(html).not.toMatch(/>Completed</);
    expect(html).toContain("Open in the Factory");
  });

  it("shows no link where nothing can open the Factory", () => {
    const html = render(answered, { factoryItem: { asked: true } });
    expect(html).toContain("Handed back to the Factory: Repair the findings");
    expect(html).not.toContain("Open in the Factory");
  });

  it("falls back to Completed while its Factory item is unknown", () => {
    const html = render(answered);
    expect(html).toMatch(/>Completed</);
    expect(html).not.toContain("Handed back");
    expect(html).not.toContain("Open in the Factory");
  });

  it("shows Completed once the Factory took the step", () => {
    const html = render(answered, { factoryItem: { asked: false }, onOpenFactorySpec: () => {} });
    expect(html).toMatch(/>Completed</);
    expect(html).not.toContain("Handed back");
  });

  it("shows Completed for a workflow the Factory did not start", () => {
    const html = render(record({ status: "completed", handedBack }, null), {
      factoryItem: { asked: true },
    });
    expect(html).toMatch(/>Completed</);
  });
});
