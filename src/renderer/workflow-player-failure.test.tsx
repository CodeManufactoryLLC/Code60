import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  type ApplicationClient,
  signInRequiredMessage,
  type WorkflowRecord,
} from "../bridge/index.js";
import { OpenPageContext } from "./open-page.js";
import { emptyWorkflowClock } from "./workflow-activity.js";
import { WorkflowPlayer } from "./workflow-player.js";

function render(
  status: string,
  reason: string,
  openPage?: (page: string) => void,
  recordNote?: string,
  specView = false,
) {
  const record = {
    id: "workflow-1",
    name: "Release",
    repository: "/repo",
    worktree: "/repo-worktree",
    branch: "code60/release",
    baseline: "a".repeat(40),
    definition: { name: "Release", tasks: [] },
    state: "submitted",
    createdAt: "2026-11-27T12:00:00.000Z",
    snapshot: { status, reason, tasks: [], accepted: [], attempts: ["retry"] },
  } as unknown as WorkflowRecord;
  return renderToStaticMarkup(
    <OpenPageContext.Provider value={openPage}>
      <WorkflowPlayer
        specView={specView}
        api={{} as ApplicationClient}
        record={record}
        providerLabel="Claude"
        active
        polling={false}
        connected
        actionError=""
        recordNote={recordNote}
        activity={{ events: [], trimmed: false, clock: emptyWorkflowClock }}
        busy=""
        act={async () => true}
      />
    </OpenPageContext.Provider>,
  );
}

describe("workflow failure", () => {
  it("keeps failures visible above the spec panels without workflow details", () => {
    const html = render("failed", "Build failed", undefined, undefined, true);
    expect(html).toContain("Build failed");
    expect(html).not.toContain("Execution status");
    expect(html).toContain("Activity");
    for (const detail of [
      "workflow-task-list",
      "Repair and retry feedback",
      "Workflow details",
      "Accepted diff",
    ]) {
      expect(html).not.toContain(detail);
    }
  });
  it("shows a failed workflow's reason as an error, with Open Providers for sign-in", () => {
    const html = render("failed", signInRequiredMessage("claude"), () => {});
    expect(html).toContain("cds--actionable-notification--error");
    expect(html).toContain("Could not finish the workflow.");
    expect(html).toContain(">Open Providers<");
  });

  it("shows on the workflow that its record could not be saved", () => {
    const note = "This workflow's record could not be saved: name: Too big";
    const html = render("running", "", undefined, note);
    expect(html).toContain("error-notice");
    expect(html).toContain("This workflow&#x27;s record could not be saved: name: Too big");
    expect(render("running", "")).not.toContain("could not be saved");
  });

  it("offers no page link for other failures or outside the app shell", () => {
    expect(render("failed", "Verifier rejected build.", () => {})).not.toContain("Open Providers");
    expect(render("failed", signInRequiredMessage("claude"))).not.toContain("Open Providers");
  });

  it("keeps a reason on a workflow that did not fail as status text", () => {
    const html = render("paused", "Paused by you.");
    expect(html).toContain('<p role="status">Paused by you.</p>');
    expect(html).not.toContain("Could not finish the workflow.");
  });
});

describe("workflow with stages", () => {
  const staged = (decisions: object[], extra: object = {}, origin?: object) => {
    const tasks = [
      {
        name: "Build API",
        instructions: "I",
        verify: "V",
        checks: [],
        id: "T1",
        stage: 1,
        lane: "Lane A",
      },
      {
        name: "Build page",
        instructions: "I",
        verify: "V",
        checks: [],
        id: "T2",
        stage: 1,
        lane: "Lane B",
      },
    ];
    const record = {
      id: "workflow-2",
      name: "Feature",
      repository: "/repo",
      worktree: "/repo-worktree",
      branch: "code60/feature",
      baseline: "a".repeat(40),
      definition: { name: "Feature", tasks },
      state: "submitted",
      createdAt: "2026-12-08T12:00:00.000Z",
      ...(origin ? { origin } : {}),
      snapshot: {
        status: "running",
        activeTaskIndex: 0,
        tasks: [
          { index: 0, name: "Build API", state: "needs_input" },
          { index: 1, name: "Build page", state: "implementing" },
        ],
        accepted: [],
        attempts: [],
        decisions,
        ...extra,
      },
    } as unknown as WorkflowRecord;
    return renderToStaticMarkup(
      <WorkflowPlayer
        api={{} as ApplicationClient}
        record={record}
        providerLabel="Claude"
        active
        polling={false}
        connected
        actionError=""
        activity={{ events: [], trimmed: false, clock: emptyWorkflowClock }}
        busy=""
        act={async () => true}
      />,
    );
  };

  it("shows unresolved issues with explicit choices at the verifier limit", () => {
    const html = staged(
      [
        {
          id: "rounds",
          kind: "choice",
          taskIndex: 0,
          text: "Continue reviews?",
          ownerReview: {
            status: "person",
            question: "Continue reviews?",
            recommendation: "Repair",
          },
          findings: "[critical] Lost data\n[low] Cut off label",
          choices: [
            { id: "extend_reviews", label: "Continue reviews" },
            { id: "stop", label: "Stop build" },
          ],
        },
      ],
      { status: "needs_input", budget: { remainingMs: 1000, spent: {} } },
    );
    expect(html).toContain("[critical] Lost data");
    expect(html).toContain("[low] Cut off label");
    expect(html).toContain(">Continue reviews<");
    expect(html).toContain(">Stop build<");
  });

  it("shows each task's stage and lane and marks every task being worked on", () => {
    const html = staged([]);
    expect(html).toContain("<span>Stage 1, Lane A</span>");
    expect(html).toContain("<span>Stage 1, Lane B</span>");
    expect(html.match(/data-current="true"/g)).toHaveLength(2);
  });

  it("says what a waiting workflow waits on, with no way to answer it here", () => {
    const html = staged([
      { id: "q1", text: "Which color?", taskIndex: 0 },
      {
        id: "q2",
        text: "Allow the edit?",
        taskIndex: 1,
        options: [{ id: "allow", name: "Allow once" }],
      },
    ]);
    expect(html).toContain('<p role="status" class="workflow-waiting">Waiting for an answer</p>');
    expect(html).not.toContain("Which color?");
    expect(html).not.toContain("Allow once");
    expect(html).not.toContain("Send answer");
    expect(html).not.toContain("<textarea");
  });

  it("names a Factory build's Work Owner and a chat-started workflow's chat", () => {
    const factory = { kind: "factory", taskId: "t", specId: "s", specRevision: 1 };
    expect(staged([], { status: "needs_input" }, factory)).toContain("Waiting on its Work Owner");
    const chat = { kind: "chat", chatId: "c", projectId: "p" };
    expect(
      staged([], { decisions: undefined, decision: { id: "q0", text: "Go?" } }, chat),
    ).toContain("Waiting on the chat that started it");
  });

  it("says nothing of waiting while the workflow works", () => {
    expect(staged([])).not.toContain("workflow-waiting");
  });
});
