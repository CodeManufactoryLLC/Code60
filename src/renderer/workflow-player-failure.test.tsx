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
  problem: { damage?: string; failure?: string } = {},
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
    snapshot: { status, reason, tasks: [], accepted: [], attempts: [] },
  } as unknown as WorkflowRecord;
  return renderToStaticMarkup(
    <OpenPageContext.Provider value={openPage}>
      <WorkflowPlayer
        api={{} as ApplicationClient}
        record={record}
        providerLabel="Claude"
        active
        polling={false}
        connected
        {...problem}
        actionError=""
        activity={{ events: [], trimmed: false, clock: emptyWorkflowClock }}
        busy=""
        act={async () => true}
      />
    </OpenPageContext.Provider>,
  );
}

describe("workflow failure", () => {
  it("shows a failed workflow's reason as an error, with Open Providers for sign-in", () => {
    const html = render("failed", signInRequiredMessage("claude"), () => {});
    expect(html).toContain("cds--actionable-notification--error");
    expect(html).toContain("Could not finish the workflow.");
    expect(html).toContain(">Open Providers<");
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

describe("damaged workflow", () => {
  it("shows what changed outside Code60 as a warning status on the workflow itself", () => {
    const html = render("cancelled", "Cancelled by you.", undefined, {
      damage: "The workflow's worktree folder was removed.",
      failure: "A folder or file this workflow uses is missing.",
    });
    expect(html).toContain("cds--inline-notification--warning");
    expect(html).toContain('role="status"');
    expect(html).toContain("This workflow&#x27;s folders changed outside Code60.");
    expect(html).toContain("The workflow&#x27;s worktree folder was removed.");
    expect(html).toContain("Could not refresh this workflow. Its last saved state is kept.");
    expect(html).toContain("A folder or file this workflow uses is missing.");
    expect(html).not.toContain("The last verified state is kept.");
    // The saved record is still shown.
    expect(html).toContain("Cancelled by you.");
  });

  it("shows no status line for a workflow whose folders are intact", () => {
    const html = render("cancelled", "Cancelled by you.");
    expect(html).not.toContain("cds--inline-notification--warning");
    expect(html).not.toContain("Could not refresh this workflow.");
  });
});

describe("workflow with stages", () => {
  const staged = (decisions: object[], extra: object = {}) => {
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

  it("shows each task's stage and lane and marks every task being worked on", () => {
    const html = staged([]);
    expect(html).toContain("<span>Stage 1, Lane A</span>");
    expect(html).toContain("<span>Stage 1, Lane B</span>");
    expect(html.match(/data-current="true"/g)).toHaveLength(2);
  });

  it("shows every open question with the task that asked it", () => {
    const html = staged([
      { id: "q1", text: "Which color?", taskIndex: 0 },
      {
        id: "q2",
        text: "Allow the edit?",
        taskIndex: 1,
        options: [{ id: "allow", name: "Allow once" }],
      },
    ]);
    expect(html).toContain('<label for="q1">Build API: Which color?</label>');
    expect(html).toContain('<label for="q2">Build page: Allow the edit?</label>');
    expect(html).toContain(">Allow once<");
    expect(html.match(/Send answer/g)).toHaveLength(2);
  });

  it("still shows the single question of a workflow saved before questions were listed", () => {
    const html = staged([], { decisions: undefined, decision: { id: "q0", text: "Proceed?" } });
    expect(html).toContain('<label for="q0">Proceed?</label>');
  });
});
