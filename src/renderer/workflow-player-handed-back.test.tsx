import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ApplicationClient, WorkflowRecord, WorkflowRequest } from "../bridge/index.js";
import { emptyWorkflowClock } from "./workflow-activity.js";
import { WorkflowChoiceQuestion } from "./workflow-choices.js";
import { WorkflowPlayer } from "./workflow-player.js";

// Calls a component as a function with its own useState slots, so a test can press its buttons
// without a DOM. Outside a scope, useState is React's own and pages render as usual.
const hooks = vi.hoisted(() => ({ slots: undefined as unknown[] | undefined, index: 0 }));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  const reactState = react.useState;
  return {
    ...react,
    useState: (initial: unknown) => {
      const slots = hooks.slots;
      if (!slots) return reactState(initial);
      const index = hooks.index++;
      if (!(index in slots)) slots[index] = initial;
      return [
        slots[index],
        (value: unknown) => {
          slots[index] = value;
        },
      ];
    },
  };
});

function hookScope() {
  const slots: unknown[] = [];
  return {
    render<T>(component: () => T): T {
      hooks.slots = slots;
      hooks.index = 0;
      try {
        return component();
      } finally {
        hooks.slots = undefined;
      }
    },
  };
}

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
    specView?: boolean;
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
      specView={options.specView ?? false}
      factoryItem={options.factoryItem}
      onOpenFactorySpec={options.onOpenFactorySpec}
    />,
  );
}

describe("a Factory build's stop question in the workflow player", () => {
  const stopped = (kind: string, extra: object = {}) =>
    record({
      status: "paused",
      decisions: [
        {
          id: questionId,
          text: "Your decision: the review limit was reached.",
          taskIndex: 0,
          kind,
          ...extra,
        },
      ],
    });

  it("shows the Work Owner's recommendation, or a way to retry when offline", () => {
    const page = (ownerReview: object) =>
      render(
        record({
          status: "needs_input",
          budget: { spent: {}, remainingMs: 60000 },
          decisions: [
            {
              id: questionId,
              taskIndex: 0,
              kind: "question",
              text: "Raw worker request",
              ownerReview,
            },
          ],
        }),
      );
    const html = page({
      status: "person",
      question: "Which accounts?",
      recommendation: "Include paid accounts.",
    });
    expect(html).toContain("Which accounts?");
    expect(html).toContain("Include paid accounts.");
    expect(html).not.toContain("Raw worker request");
    expect(page({ status: "unavailable" })).toContain("Retry Work Owner");
  });

  it("keeps routine build metadata out of the spec and in the full workflow", () => {
    const build = record({
      status: "running",
      budget: { spent: { worker: 41000 }, remainingMs: 60000 },
    });
    const spec = render(build, { specView: true });
    expect(spec).toContain('aria-label="Pause workflow"');
    expect(spec).toContain('aria-label="Workflow activity"');
    const full = render(build);
    for (const text of ["Execution status", "Agent-minutes left", "41 sec"]) {
      expect(spec).not.toContain(text);
      expect(full).toContain(text);
    }
  });

  it.each([true, false])(
    "routes earlier pending questions through the Work Owner (spec view %s)",
    (specView) => {
      const html = render(
        record({
          status: "needs_input",
          budget: { spent: { worker: 100 }, remainingMs: 60000 },
          decisions: [
            {
              id: questionId,
              text: "Change approval?",
              taskIndex: 0,
              kind: "choice",
              choices: [
                { id: "continue", label: "Answer this worker" },
                { id: "reassign", label: "Assign a new worker" },
              ],
            },
          ],
        }),
        { specView },
      );
      expect(html).toContain("The Work Owner is resolving a build question");
      expect(html).not.toContain("Change approval?");
      expect(html).not.toContain("Your answer");
      expect(html).not.toContain("Answer this worker");
      expect(html).not.toContain("Assign a new worker");
    },
  );

  it.each([true, false])(
    "shows who spent the budget and leaves the decision with the person (spec view %s)",
    (specView) => {
      const html = render(
        record({
          status: "paused",
          budget: {
            spent: { owner: 30000, worker: 1770000 },
            remainingMs: 0,
            extensionId: questionId,
            workerChange: "The original session was unavailable.",
          },
          decisions: [
            {
              id: questionId,
              text: "Budget spent. Review still pending.",
              taskIndex: 0,
              kind: "choice",
              choices: [
                { id: "extend", label: "Add 30 agent-minutes" },
                { id: "stop", label: "Stop build" },
              ],
            },
          ],
        }),
        { specView },
      );
      expect(html).toContain("Budget spent. Review still pending.");
      expect(html).toContain("Agent-minutes left");
      expect(html).toContain("Work Owner");
      expect(html).toContain("30 sec");
      expect(html).toContain("29.5 min");
      expect(html).toContain("The original session was unavailable.");
      expect(html).toContain(">Add 30 agent-minutes</button>");
      expect(html).toContain(">Stop build</button>");
      expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Add 30 agent-minutes/);
      expect(html).not.toContain("Waiting on its Work Owner");
    },
  );

  it("asks nothing in Delivery: the stop is the Work Owner's to settle in its chat", () => {
    const html = render(stopped("choice", { choices }));
    expect(html).toContain("Waiting on its Work Owner");
    expect(html).not.toContain("Your decision: the review limit was reached.");
    expect(html).not.toContain("Repair the findings");
    expect(html).not.toContain("Leave it in Needs attention");
    expect(html).not.toContain("Note (optional)");
  });

  it("shows the Work Owner's question and recommendation without buttons", () => {
    const html = render(
      record({
        status: "paused",
        budget: { spent: { worker: 100 }, remainingMs: 60000 },
        decisions: [
          {
            id: questionId,
            text: "Your decision: a check failed on the merge commit.",
            taskIndex: 0,
            kind: "choice",
            choices,
            ownerReview: {
              status: "person",
              question: "Secret scanning failed on main. Take the step again?",
              recommendation: "Leave it: the failure is outside this build.",
            },
          },
        ],
      }),
    );
    expect(html).toContain("Reply to the Work Owner in the capability chat");
    expect(html).toContain("Secret scanning failed on main. Take the step again?");
    expect(html).toContain("Leave it: the failure is outside this build.");
    expect(html).not.toContain("Repair the findings");
    expect(html).not.toContain("Note (optional)");
  });

  it("still names its Work Owner and links to it (#889)", () => {
    const html = render(stopped("choice", { choices }));
    expect(html).toContain("Waiting on its Work Owner");
  });

  it("shows no buttons for a permission", () => {
    const html = render(stopped("permission", { choices }));
    expect(html).toContain("Waiting on its Work Owner");
    expect(html).not.toContain("Repair the findings");
    expect(html).not.toContain("Note (optional)");
  });

  it("sends the pressed choice's id with the note, then turns the buttons off", async () => {
    const act = vi.fn(async (_request: WorkflowRequest) => true);
    const props = { workflowId: "workflow-1", questionId, choices, disabled: false, act };
    const scope = hookScope();
    const view = () => scope.render(() => WorkflowChoiceQuestion(props));
    view().props.onNote("Keep the tests short.");
    view().props.onChoose(choices[1]);
    expect(act).toHaveBeenCalledWith({
      action: "answer",
      id: "workflow-1",
      questionId,
      answer: "Keep the tests short.",
      choice: "leave",
    });
    expect(view().props.disabled).toBe(true);
  });

  it("sends the choice's label without a note, and allows another try if sending failed", async () => {
    const act = vi.fn(async (_request: WorkflowRequest) => false);
    const props = { workflowId: "workflow-1", questionId, choices, disabled: false, act };
    const scope = hookScope();
    const view = () => scope.render(() => WorkflowChoiceQuestion(props));
    view().props.onChoose(choices[0]);
    expect(act).toHaveBeenCalledWith({
      action: "answer",
      id: "workflow-1",
      questionId,
      answer: "Repair the findings",
      choice: "repair",
    });
    await vi.waitFor(() => expect(view().props.disabled).toBe(false));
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
