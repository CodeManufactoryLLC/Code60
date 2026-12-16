import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ApplicationClient, WorkflowEvent, WorkflowRecord } from "../bridge/index.js";
import { OpenChatContext } from "./open-page.js";
import { emptyWorkflowClock } from "./workflow-activity.js";
import { WorkflowPlayer } from "./workflow-player.js";

const chat = { kind: "chat", chatId: "chat-1" };

function render(status: string, openChat?: (chatId: string) => void) {
  const record = {
    id: "workflow-1",
    name: "Fix the parser",
    repository: "/repo",
    worktree: "/repo-worktree",
    branch: "code60/workflow-1",
    baseBranch: "main",
    baseline: "a".repeat(40),
    origin: { ...chat, projectId: "7b0f3c1e-2d4a-4e5b-9c6d-1a2b3c4d5e6f" },
    definition: { name: "Fix the parser", tasks: [] },
    state: "submitted",
    createdAt: "2026-12-13T12:00:00.000Z",
    snapshot: { status, tasks: [], accepted: [], attempts: [] },
  } as unknown as WorkflowRecord;
  const events: WorkflowEvent[] = [
    { sequence: 1, time: "2026-12-13T12:00:00.000Z", kind: "started", detail: { origin: chat } },
    { sequence: 2, time: "2026-12-13T12:01:00.000Z", kind: "resumed", detail: {} },
  ];
  return renderToStaticMarkup(
    <OpenChatContext.Provider value={openChat}>
      <WorkflowPlayer
        api={{} as ApplicationClient}
        record={record}
        providerLabel="Claude"
        active
        polling={false}
        connected
        actionError=""
        activity={{ events, trimmed: false, clock: emptyWorkflowClock }}
        busy=""
        act={async () => true}
      />
    </OpenChatContext.Provider>,
  );
}

describe("a Workflow a chat started", () => {
  it("says the chat started it and links to the chat", () => {
    const html = render("running", () => {});
    expect(html).toContain("Execution origin");
    expect(html).toContain("Open the chat that started it");
    expect(html.match(/From chat/g)).toHaveLength(1);
    expect(render("running")).not.toContain("Open the chat that started it");
  });

  it("offers the same controls the chat tools allow", () => {
    const paused = render("paused");
    expect(paused).toMatch(/aria-label="Resume workflow"(?![^>]*disabled)/);
    expect(paused).toMatch(
      /<button[^>]*disabled[^>]*aria-label="Pause workflow"|aria-label="Pause workflow"[^>]*disabled/,
    );
  });
});
