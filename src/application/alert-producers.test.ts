import { describe, expect, it } from "vitest";
import {
  type DesktopRun,
  type HealthSnapshot,
  type OrchestrationChat,
  type Snapshot,
  signInRequiredMessage,
} from "../bridge/index.js";
import {
  collectApprovalAlerts,
  collectDecisionAlerts,
  collectFinishedAlerts,
  collectHealthAlerts,
  collectRemovedJobsAlert,
  collectSchedulerExecutionAlerts,
  collectSchedulerLiveAlerts,
  collectSignInAlerts,
  collectWorkspaceAlerts,
  NO_FINISHED_TURNS,
} from "./alert-producers.js";

function baseSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    revision: 1,
    database: "/tmp/db.sqlite",
    databaseError: null,
    commands: [],
    agents: [],
    defaultAgent: "codex",
    maxParallel: 4,
    turnTimeout: "15m",
    runs: [],
    liveIds: [],
    active: false,
    warnings: [],
    events: [],
    polling: { paused: false, sources: [] },
    prompts: [],
    workers: [],
    versions: {
      code60: "0.5.0-beta",
      databaseSchema: 1,
      runRecordFormat: 1,
      acpProtocol: 1,
      mcpProtocol: "2025-03-26",
      electron: null,
      chromium: null,
      node: "24.0.0",
    },
    orchestration: { provider: "codex", allowAll: false, connection: "connected", error: null },
    chats: [],
    ...overrides,
  };
}

describe("alert producers", () => {
  it("collects pending approvals and workspace issues from Snapshot", () => {
    const snapshot = baseSnapshot({
      databaseError: "Database file is locked",
      chats: [
        {
          kind: "relay",
          conversationId: "relay-1",
          historySaving: "unavailable",
          workerLabels: { "worker-1": "Refactor worker" },
          run: {
            id: "relay-run-1",
            agent: "codex",
            status: "running",
            turns: 1,
            branch: null,
            worktree: "/tmp",
            pending: [
              {
                id: "relay-run-1#1",
                runId: "relay-run-1",
                toolCallId: "tc-1",
                title: "Run npm test",
                kind: "execute",
              },
            ],
            stopping: false,
          },
          directory: null,
          error: null,
          events: [],
          updates: { paused: false, pending: 0 },
        },
        {
          kind: "project",
          conversationId: "proj-conv-1",
          title: "Project chat",
          run: {
            id: "proj-run-1",
            agent: "codex",
            status: "running",
            turns: 1,
            branch: null,
            worktree: "/tmp/proj",
            pending: [
              {
                id: "proj-run-1#1",
                runId: "proj-run-1",
                toolCallId: "tc-3",
                title: "Write file",
                kind: "edit",
              },
            ],
            stopping: false,
          },
          directory: "/tmp/proj",
          error: null,
          events: [],
          updates: { paused: false, pending: 0 },
        },
        {
          kind: "relay",
          customAgentId: "custom-agent-1",
          conversationId: "custom-conv-1",
          title: "Reviewer",
          run: {
            id: "custom-run-1",
            agent: "codex",
            status: "running",
            turns: 1,
            branch: null,
            worktree: "/tmp",
            pending: [
              {
                id: "custom-run-1#1",
                runId: "custom-run-1",
                toolCallId: "tc-4",
                title: "Inspect git log",
                kind: "execute",
              },
            ],
            stopping: false,
          },
          directory: null,
          error: null,
          events: [],
          updates: { paused: false, pending: 0 },
        },
      ],
      knownProjects: [
        {
          id: "550e8400-e29b-41d4-a716-446655440010",
          instanceId: "550e8400-e29b-41d4-a716-446655440010",
          unsaved: true,
          path: "/tmp/proj",
          openedAt: "2026-11-27T10:00:00.000Z",
          loaded: {
            active: false,
            chatIds: [],
            workerIds: ["worker-1"],
            workerSummaries: [
              {
                agentAlive: true,
                record: {
                  id: "worker-1",
                  agent: "codex",
                  status: "running",
                  firstPrompt: "work",
                  ownerPid: 1234,
                  startedAt: "2026-11-27T10:00:00.000Z",
                  updatedAt: "2026-11-27T10:00:00.000Z",
                  worktree: "/tmp/proj",
                  branch: "main",
                  base: "main",
                  turns: 1,
                  format: 1,
                } as unknown as Snapshot["runs"][number]["record"],
                view: {
                  id: "worker-1",
                  agent: "codex",
                  status: "running",
                  turns: 1,
                  branch: "main",
                  worktree: "/tmp/proj",
                  pending: [
                    {
                      id: "worker-1#2",
                      runId: "worker-1",
                      toolCallId: "tc-2",
                      title: "Edit file",
                      kind: "edit",
                    },
                  ],
                  stopping: false,
                },
              },
            ],
          },
        },
      ],
    });

    const approvals = collectApprovalAlerts(snapshot);
    expect(approvals).toHaveLength(4);
    expect(approvals[0]).toMatchObject({
      source: "approval",
      title: "Approval needed: Relay",
      detail: "Run npm test",
      target: { kind: "relay" },
    });
    expect(approvals[1]).toMatchObject({
      source: "approval",
      title: "Approval needed: Project chat",
      detail: "Write file",
      target: { kind: "conversation", id: "proj-run-1" },
    });
    expect(approvals[2]).toMatchObject({
      source: "approval",
      title: "Approval needed: Reviewer",
      detail: "Inspect git log",
      target: { kind: "custom-agent", id: "custom-agent-1" },
    });
    expect(approvals[3]).toMatchObject({
      source: "approval",
      title: "Approval needed: Refactor worker",
      target: { kind: "conversation", id: "worker-1" },
    });

    const workspace = collectWorkspaceAlerts(snapshot);
    expect(workspace).toHaveLength(2);
    expect(workspace.map((item) => item.target)).toEqual([
      { kind: "page", id: "health-check" },
      { kind: "relay" },
    ]);
  });

  it("collects scheduler and non-duplicate health alerts", () => {
    expect(collectSchedulerLiveAlerts("Storage locked")).toHaveLength(1);
    expect(
      collectSchedulerExecutionAlerts([
        { id: "e1", automationName: "Nightly", status: "completed", reason: null },
        { id: "e2", automationName: "Nightly", status: "failed", reason: "exit 1" },
        { id: "e3", automationName: "Backup", status: "skipped", reason: "low_disk" },
      ]),
    ).toHaveLength(2);

    const health = {
      revision: 1,
      generatedAt: "2026-11-27T10:00:00.000Z",
      runningCount: 0,
      environment: {} as HealthSnapshot["environment"],
      checks: [
        {
          id: "database-health",
          group: "workspace",
          title: "Database",
          question: "OK?",
          mode: "passive",
          status: "error",
          summary: "Broken",
          checkedAt: null,
          running: false,
        },
        {
          id: "disk-space",
          group: "storage",
          title: "Disk space",
          question: "Free space?",
          mode: "passive",
          status: "error",
          summary: "Below 2 GiB",
          checkedAt: null,
          running: false,
          deepLink: { kind: "page", id: "health-check", label: "Health Check" },
        },
      ],
    } satisfies HealthSnapshot;

    const healthAlerts = collectHealthAlerts(health);
    expect(healthAlerts).toHaveLength(1);
    expect(healthAlerts[0]).toMatchObject({
      dedupeKey: "live:health:disk-space",
      source: "health",
      target: { kind: "page", id: "health-check" },
    });
  });

  it("raises one sign-in alert per provider that leads to Providers", () => {
    const signIn = signInRequiredMessage("claude");
    const chat = (
      id: string,
      run: Partial<OrchestrationChat["run"]> | null,
      error: string | null,
    ) =>
      ({
        kind: "project",
        conversationId: id,
        run: run ? { id, pending: [], ...run } : null,
        error,
      }) as unknown as OrchestrationChat;
    const worker = (status: string, reason: string | null) =>
      ({ record: { id: `w-${status}`, status, reason } }) as unknown as DesktopRun;
    const snapshot = baseSnapshot({
      chats: [
        chat("a", { status: "failed", reason: signIn }, null),
        chat("b", null, signInRequiredMessage("codex")),
        chat("c", { status: "running", reason: signIn }, null),
        chat("d", { status: "failed", reason: "exit 1" }, null),
      ],
      runs: [worker("failed", signIn), worker("completed", signIn)],
    });
    expect(collectSignInAlerts(snapshot)).toEqual([
      {
        dedupeKey: "live:sign-in:Claude",
        source: "provider",
        severity: "error",
        title: "Sign-in needed: Claude",
        detail: signIn,
        target: { kind: "page", id: "providers" },
      },
      expect.objectContaining({ title: "Sign-in needed: Codex" }),
    ]);
    expect(collectSignInAlerts(baseSnapshot())).toEqual([]);
  });

  it("raises one finished alert per chat that stopped working, and clears it when work resumes", () => {
    const chat = (status: string, turns: number, pending = 0): OrchestrationChat =>
      ({
        kind: "project",
        conversationId: "conv-1",
        title: "Fix login",
        run: {
          id: "run-1",
          agent: "codex",
          status,
          turns,
          branch: null,
          worktree: "/tmp/w",
          pending: Array.from({ length: pending }, (_, index) => ({
            id: `run-1#${index}`,
            runId: "run-1",
            toolCallId: `tc-${index}`,
            title: "Run tests",
            kind: "execute",
          })),
          stopping: false,
        },
        directory: null,
        error: null,
        events: [],
        updates: { paused: false, pending: 0 },
      }) as OrchestrationChat;
    const at = (chats: OrchestrationChat[]) => baseSnapshot({ chats });

    // Resting at startup raises nothing: nobody saw it finish.
    const start = collectFinishedAlerts(NO_FINISHED_TURNS, at([chat("idle", 3)]));
    expect(start.alerts).toEqual([]);

    const working = collectFinishedAlerts(start.state, at([chat("running", 3)]));
    expect(working.alerts).toEqual([]);

    const done = collectFinishedAlerts(working.state, at([chat("idle", 4)]));
    expect(done.alerts).toEqual([
      {
        dedupeKey: "event:turn-finished:run-1:4",
        source: "chat",
        severity: "info",
        title: "Finished: Fix login",
        target: { kind: "conversation", id: "run-1" },
      },
    ]);
    // It stays while the chat rests, so a live sync keeps exactly one.
    const still = collectFinishedAlerts(done.state, at([chat("idle", 4)]));
    expect(still.alerts.map((alert) => alert.dedupeKey)).toEqual(["event:turn-finished:run-1:4"]);

    // An approval request is a "needs you" alert instead; working again or closing clears it.
    expect(collectFinishedAlerts(done.state, at([chat("idle", 4, 1)])).alerts).toEqual([]);
    expect(collectFinishedAlerts(done.state, at([chat("running", 4)])).alerts).toEqual([]);
    expect(collectFinishedAlerts(done.state, at([])).alerts).toEqual([]);
  });
});

describe("collectRemovedJobsAlert", () => {
  it("names the removed workflow jobs once, and says nothing when none were removed", () => {
    expect(collectRemovedJobsAlert([])).toBeNull();
    expect(collectRemovedJobsAlert(["Nightly release"])).toEqual({
      dedupeKey: "event:automation-removed-jobs",
      source: "automation",
      severity: "warning",
      title: "A scheduled workflow job was removed",
      detail: "Code60 no longer runs workflows: Nightly release. Prompt jobs are unchanged.",
      target: { kind: "page", id: "schedules" },
    });
  });

  it("names ten jobs at most and counts the rest", () => {
    const names = Array.from({ length: 12 }, (_, index) => `Job ${index + 1}`);
    const alert = collectRemovedJobsAlert(names);
    expect(alert?.title).toBe("12 scheduled workflow jobs were removed");
    expect(alert?.detail).toContain("Job 9, Job 10 and 2 more.");
    expect(alert?.detail).not.toContain("Job 11");
    expect(collectRemovedJobsAlert(names.slice(0, 10))?.detail).not.toContain("more");
  });
});

describe("decisions that wait for the person", () => {
  // Only what the producer reads: the cards, the title and what identifies the chat.
  const relayChat = (changes: Record<string, unknown>): OrchestrationChat =>
    ({
      kind: "relay",
      conversationId: "relay-1",
      directory: null,
      error: null,
      events: [],
      updates: { paused: false, pending: 0 },
      ...changes,
    }) as unknown as OrchestrationChat;
  const card = (id: string, title: string, sending?: true) => ({
    id,
    title,
    askedAt: "2026-12-27T10:00:00.000Z",
    questions: [],
    ...(sending ? { sending } : {}),
  });

  it("lists question cards, assistant changes and campaign decisions, each once", () => {
    const snapshot = baseSnapshot({
      chats: [
        relayChat({
          optionCards: [card("card-1", "Export format"), card("card-2", "Sent", true)],
          assistantCards: [{ id: "change-1", title: "Create assistant Bug Tracker" }],
        }),
        relayChat({
          kind: "project",
          conversationId: "conv-1",
          title: "Checkout work",
          run: { id: "run-1" },
          optionCards: [card("card-3", "  ")],
        }),
        // A project chat with no session has nowhere to go: its card shows when it opens.
        relayChat({
          kind: "project",
          conversationId: "conv-2",
          optionCards: [card("card-4", "Unreachable")],
        }),
      ],
    });
    const alerts = collectDecisionAlerts(snapshot, [
      {
        campaignId: "w",
        title: "Refunds",
        conversationId: "conv-9",
        entries: [
          { id: "q", kind: "question", title: "Which layout?", asker: "Work Owner" },
          { id: "a", kind: "delivery", title: "Merge pull request 412" },
          { id: "p", kind: "rule", title: "Keep PRs small." },
          // The same decision reported twice is one alert.
          { id: "p", kind: "rule", title: "Keep PRs small." },
        ],
      },
      // No open chat yet: the campaign's own page shows it, so there is nothing to open.
      { campaignId: "x", title: "Quiet", entries: [{ id: "z", kind: "question", title: "?" }] },
    ]);
    expect(alerts).toEqual([
      {
        dedupeKey: "live:decision:options:card-1",
        source: "decision",
        severity: "warning",
        title: "Question waiting: Relay",
        detail: "Export format",
        target: { kind: "relay" },
      },
      {
        dedupeKey: "live:decision:assistant-change:change-1",
        source: "decision",
        severity: "warning",
        title: "Assistant change waiting: Relay",
        detail: "Create assistant Bug Tracker",
        target: { kind: "relay" },
      },
      // A card with no title has no detail line.
      {
        dedupeKey: "live:decision:options:card-3",
        source: "decision",
        severity: "warning",
        title: "Question waiting: Checkout work",
        target: { kind: "conversation", id: "run-1" },
      },
      {
        dedupeKey: "live:decision:question:q",
        source: "decision",
        severity: "warning",
        title: "Question waiting: Refunds",
        detail: "Which layout?",
        target: { kind: "conversation", id: "conv-9" },
      },
      {
        dedupeKey: "live:decision:delivery:a",
        source: "decision",
        severity: "warning",
        title: "Confirmation waiting: Refunds",
        detail: "Merge pull request 412",
        target: { kind: "conversation", id: "conv-9" },
      },
      {
        dedupeKey: "live:decision:rule:p",
        source: "decision",
        severity: "warning",
        title: "Rule proposal waiting: Refunds",
        detail: "Keep PRs small.",
        target: { kind: "conversation", id: "conv-9" },
      },
    ]);
  });

  it("reports nothing when nothing waits", () => {
    expect(collectDecisionAlerts(baseSnapshot())).toEqual([]);
  });
});
