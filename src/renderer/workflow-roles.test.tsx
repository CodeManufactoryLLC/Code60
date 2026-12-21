import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ApplicationClient, WorkflowDraft, WorkflowRecord } from "../bridge/index.js";
import { emptyWorkflowClock } from "./workflow-activity.js";
import { WorkflowPlayer } from "./workflow-player.js";
import { workflowRoleSummary } from "./workflow-roles.js";

const flat = { name: "Build", instructions: "I", verify: "V", checks: [] };
const staged = { ...flat, id: "T1", stage: 1, lane: "Lane A" };
const draft = (extra: Partial<WorkflowDraft> = {}): WorkflowDraft => ({
  name: "Release",
  provider: "claude",
  tasks: [flat],
  repairs: 2,
  retries: 2,
  autoApprove: true,
  ...extra,
});
const providers = [
  { id: "claude", name: "Claude", ready: true },
  { id: "codex", name: "Codex", ready: true },
  { id: "gemini", name: "Gemini", ready: false },
];
const nameOf = (id: string | undefined) =>
  providers.find((provider) => provider.id === id)?.name ?? "None";

describe("workflow roles", () => {
  it("summarizes who verifies and, with stages, who coordinates and how much runs at once", () => {
    expect(workflowRoleSummary(draft(), nameOf, true)).toEqual([
      { label: "Verifier", value: "Off" },
    ]);
    expect(workflowRoleSummary(draft(), nameOf)).toEqual([{ label: "Verifier", value: "Claude" }]);
    expect(
      workflowRoleSummary(draft({ agents: { verifier: "codex" }, maxParallel: 2 }), nameOf),
    ).toEqual([{ label: "Verifier", value: "Codex" }]);
    expect(workflowRoleSummary(draft({ tasks: [staged] }), nameOf)).toEqual([
      { label: "Verifier", value: "Claude" },
      { label: "Coordinator", value: "Claude" },
      { label: "Tasks at once", value: "4" },
    ]);
    expect(
      workflowRoleSummary(
        draft({ tasks: [staged], agents: { coordinator: "codex" }, maxParallel: 2 }),
        nameOf,
      ).slice(1),
    ).toEqual([
      { label: "Coordinator", value: "Codex" },
      { label: "Tasks at once", value: "2" },
    ]);
    expect(workflowRoleSummary(draft({ tasks: [staged], coordinator: false }), nameOf)[1]).toEqual({
      label: "Coordinator",
      value: "Off",
    });
  });

  it("lists the roles in a workflow's details", () => {
    const record = {
      id: "workflow-1",
      name: "Release",
      repository: "/repo",
      worktree: "/repo-worktree",
      branch: "code60/release",
      baseline: "a".repeat(40),
      definition: { name: "Release", tasks: [] },
      state: "submitted",
      createdAt: "2026-12-08T12:00:00.000Z",
      snapshot: { status: "paused", tasks: [], accepted: [], attempts: [] },
    } as unknown as WorkflowRecord;
    const html = renderToStaticMarkup(
      <WorkflowPlayer
        api={{} as ApplicationClient}
        record={record}
        providerLabel="Claude"
        roles={[{ label: "Verifier", value: "Codex" }]}
        active
        polling={false}
        connected
        actionError=""
        activity={{ events: [], trimmed: false, clock: emptyWorkflowClock }}
        busy=""
        act={async () => true}
      />,
    );
    expect(html).toContain("<dt>Provider</dt><dd>Claude</dd>");
    expect(html).toContain("<dt>Verifier</dt><dd>Codex</dd>");
  });
});
