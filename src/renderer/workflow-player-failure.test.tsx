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

function render(status: string, reason: string, openPage?: (page: string) => void) {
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
