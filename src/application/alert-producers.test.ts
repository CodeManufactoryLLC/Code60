import { describe, expect, it, vi } from "vitest";
import {
  type DesktopRun,
  type HealthSnapshot,
  type OrchestrationChat,
  type Snapshot,
  signInRequiredMessage,
  type WorkflowSnapshot,
} from "../bridge/index.js";
import {
  ALERT_PREFIXES,
  collectApprovalAlerts,
  collectDraftPlanAlerts,
  collectFailedPlanAlerts,
  collectFinishedAlerts,
  collectHealthAlerts,
  collectSchedulerExecutionAlerts,
  collectSchedulerLiveAlerts,
  collectSignInAlerts,
  collectWorkflowFailureAlert,
  collectWorkflowLiveAlerts,
  collectWorkflowRecordAlerts,
  collectWorkspaceAlerts,
  factoryAlertReader,
  factoryAttentionReader,
  NO_FINISHED_TURNS,
  workflowLiveAlertSync,
} from "./alert-producers.js";
import type { AlertInput } from "./alerts.js";
import { EscalationRouter } from "./escalation-router.js";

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
  it("collects pending approvals, draft plans, failed plans, and workspace issues from Snapshot", () => {
    const snapshot = baseSnapshot({
      databaseError: "Database file is locked",
      chats: [
        {
          kind: "relay",
          conversationId: "relay-1",
          historySaving: "unavailable",
          workerLabels: { "worker-1": "Refactor worker" },
          plans: [
            {
              id: "550e8400-e29b-41d4-a716-446655440001",
              chatId: "relay-1",
              project: null,
              revision: 1,
              proposalRevision: 1,
              title: "Add alerts",
              state: "draft",
              completed: 0,
              total: 3,
            },
            {
              id: "550e8400-e29b-41d4-a716-446655440002",
              chatId: "relay-1",
              project: null,
              revision: 2,
              proposalRevision: 1,
              title: "Broken deploy",
              state: "failed",
              completed: 1,
              total: 4,
            },
          ],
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

    const drafts = collectDraftPlanAlerts(snapshot);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      source: "plan",
      title: "Plan ready for review: Add alerts",
      target: { kind: "relay" },
    });

    const failedPlans = collectFailedPlanAlerts(snapshot);
    expect(failedPlans).toHaveLength(1);
    expect(failedPlans[0]).toMatchObject({
      source: "plan",
      severity: "error",
      title: "Plan failed: Broken deploy",
    });

    const workspace = collectWorkspaceAlerts(snapshot);
    expect(workspace).toHaveLength(2);
    expect(workspace.map((item) => item.target)).toEqual([
      { kind: "page", id: "health-check" },
      { kind: "relay" },
    ]);
  });

  it("collects workflow, scheduler, and non-duplicate health alerts", () => {
    const wfId = "550e8400-e29b-41d4-a716-446655440020";
    const needsInput: WorkflowSnapshot = {
      runId: "550e8400-e29b-41d4-a716-446655440021",
      status: "needs_input",
      tasks: [{ index: 0, name: "Deploy", state: "needs_input" }],
      activeTaskIndex: 0,
      eventCursor: 5,
      decision: { id: "550e8400-e29b-41d4-a716-446655440022", text: "Approve production deploy?" },
      attempts: [],
      accepted: [],
    };
    expect(collectWorkflowLiveAlerts(wfId, "Release", needsInput)).toEqual([
      expect.objectContaining({
        source: "workflow",
        title: "Workflow needs input: Release",
        detail: "Approve production deploy?",
        target: { kind: "workflow", id: wfId },
      }),
    ]);
    expect(collectWorkflowFailureAlert(wfId, "Release", needsInput)).toBeNull();
    // An older record does not say which kind its decision is: only the person answers it, so it
    // alerts whoever holds the workflow's questions.
    expect(collectWorkflowLiveAlerts(wfId, "Release", needsInput, () => "relay")).toHaveLength(1);
    // A record that could not be saved has its own key, so live workflow syncs leave it alone.
    const [recordAlert] = collectWorkflowRecordAlerts(wfId, "Release", "name: Too long");
    expect(recordAlert).toMatchObject({
      source: "workflow",
      severity: "error",
      title: "Workflow record not saved: Release",
      detail: "This workflow's record could not be saved: name: Too long",
      target: { kind: "workflow", id: wfId },
    });
    expect(recordAlert?.dedupeKey?.startsWith(ALERT_PREFIXES.workflowRecordPrefix(wfId))).toBe(
      true,
    );
    expect(recordAlert?.dedupeKey?.startsWith(ALERT_PREFIXES.workflowPrefix(wfId))).toBe(false);
    expect(collectWorkflowRecordAlerts(wfId, "Release", null)).toEqual([]);
    // A workflow the engine paused for a question alerts too; one a person paused does not.
    expect(
      collectWorkflowLiveAlerts(wfId, "Release", {
        ...needsInput,
        status: "paused",
        decision: {
          id: "550e8400-e29b-41d4-a716-446655440023",
          text: "Claude is not signed in. Answer or resume to try again, or stop the workflow.",
        },
      }),
    ).toEqual([
      expect.objectContaining({
        dedupeKey: expect.stringContaining(":needs-input:550e8400-e29b-41d4-a716-446655440023"),
        title: "Workflow needs sign-in: Release",
      }),
    ]);
    const { decision: _decision, ...pausedByPerson } = needsInput;
    expect(
      collectWorkflowLiveAlerts(wfId, "Release", { ...pausedByPerson, status: "paused" }),
    ).toEqual([]);
    expect(
      collectWorkflowFailureAlert(wfId, "Release", {
        ...needsInput,
        status: "failed",
        reason: "Verifier rejected build",
      }),
    ).toMatchObject({
      source: "workflow",
      severity: "error",
      title: "Workflow failed: Release",
      detail: "Verifier rejected build",
    });
    expect(
      collectWorkflowFailureAlert(wfId, "Release", {
        ...needsInput,
        status: "failed",
        reason: signInRequiredMessage("claude"),
      }),
    ).toMatchObject({ title: "Workflow needs sign-in: Release", target: { kind: "workflow" } });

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

describe("Factory alerts", () => {
  const projectId = "01900000-0000-4000-8000-000000000001";
  const specId = "01900000-0000-4000-8000-000000000002";
  const stopped = { projectId, specId, title: "Inbox alerts" };

  it("alerts once per spec in Needs attention, opening the spec, only after a change", () => {
    const revisions = { tasks: 1, factory: 1 };
    const opened = 0;
    const factoryAttention = vi.fn(() => [stopped, { projectId, specId: projectId, title: "Q" }]);
    const factoryWaiting = vi.fn(() => [{ projectId, specId: "waiting", title: "W" }]);
    const read = factoryAlertReader({
      factoryAttention,
      factoryWaiting,
      factoryOpenedRevision: () => opened,
      revisions: () => ({ ...revisions }),
    });
    expect(read(1)).toEqual([
      {
        dedupeKey: `live:factory:${projectId}:${specId}`,
        source: "factory",
        severity: "warning",
        title: "Spec needs attention: Inbox alerts",
        target: { kind: "spec", projectId, specId },
      },
      expect.objectContaining({ title: "Spec needs attention: Q" }),
    ]);
    // Nothing changed: the shown alerts stay and the database is not read again.
    expect(read(1)).toBeUndefined();
    revisions.tasks = 2;
    factoryAttention.mockReturnValue([]);
    expect(read(1)).toEqual([]);
    expect(read(2)).toEqual([]);
    expect(factoryAttention).toHaveBeenCalledTimes(3);
    // A waiting build adds no alert: its workflow already asks for input (REQ-14).
    expect(factoryWaiting).toHaveBeenCalledTimes(3);
  });

  it("reads Needs attention and waiting specs together, under one revision key", () => {
    const revisions = { tasks: 1, factory: 1 };
    let opened = 0;
    const factoryAttention = vi.fn(() => [stopped]);
    const waiting = { projectId, specId: "waiting", title: "W" };
    const factoryWaiting = vi.fn(() => [waiting]);
    const read = factoryAttentionReader({
      factoryAttention,
      factoryWaiting,
      factoryOpenedRevision: () => opened,
      revisions: () => ({ ...revisions }),
    });
    expect(read(1)).toEqual({ attention: [stopped], waiting: [waiting] });
    expect(read(1)).toBeUndefined();
    revisions.factory = 2;
    factoryWaiting.mockReturnValue([]);
    expect(read(1)).toEqual({ attention: [stopped], waiting: [] });
    expect(factoryWaiting).toHaveBeenCalledTimes(2);
    // Opening or closing a project changes the waiting list with no Factory write.
    opened = 1;
    factoryWaiting.mockReturnValue([waiting]);
    expect(read(1)).toEqual({ attention: [stopped], waiting: [waiting] });
    expect(read(1)).toBeUndefined();
    expect(factoryWaiting).toHaveBeenCalledTimes(3);
    // A holder can change before the Factory saves the new escalation.
    expect(read(1, 1)).toEqual({ attention: [stopped], waiting: [waiting] });
    expect(read(1, 1)).toBeUndefined();
  });

  it("keeps the shown alerts while no database can be read, and tries again", () => {
    const factoryAttention = vi.fn((): never => {
      throw new Error("No database is open.");
    });
    const read = factoryAlertReader({
      factoryAttention,
      factoryWaiting: () => [],
      factoryOpenedRevision: () => 0,
      revisions: () => ({}),
    });
    expect(read(undefined)).toBeUndefined();
    expect(read(undefined)).toBeUndefined();
    expect(factoryAttention).toHaveBeenCalledTimes(2);
  });
});

describe("collectWorkflowLiveAlerts and the question's holder (REQ-6.3)", () => {
  const wfId = "550e8400-e29b-41d4-a716-446655440030";
  const first = "550e8400-e29b-41d4-a716-446655440031";
  const second = "550e8400-e29b-41d4-a716-446655440032";
  const question = (id: string, text: string) => ({
    id,
    text,
    taskIndex: 0,
    kind: "question" as const,
  });
  const waiting: WorkflowSnapshot = {
    runId: "550e8400-e29b-41d4-a716-446655440033",
    status: "needs_input",
    tasks: [{ index: 0, name: "Deploy", state: "needs_input" }],
    activeTaskIndex: 0,
    eventCursor: 7,
    decision: { id: first, text: "Which region?" },
    decisions: [question(first, "Which region?")],
    attempts: [],
    accepted: [],
  };
  const key = (id: string) => `${ALERT_PREFIXES.workflowPrefix(wfId)}needs-input:${id}`;

  it("only alerts on the Work Owner's recommendation, never the worker's request", () => {
    const snapshot = { ...waiting, budget: { remainingMs: 1234, spent: {} } };
    const original = question(first, "Raw worker request");
    const pending = { ...original, choices: [{ id: "continue", label: "Answer this worker" }] };
    expect(
      collectWorkflowLiveAlerts(wfId, "Delivery", { ...snapshot, decisions: [pending] }),
    ).toEqual([]);
    const ownerReview = {
      status: "person" as const,
      question: "Which accounts?",
      recommendation: "Prefer paid.",
    };
    expect(
      collectWorkflowLiveAlerts(wfId, "Delivery", {
        ...snapshot,
        decisions: [{ ...original, ownerReview }],
      }),
    ).toMatchObject([
      { detail: "Which accounts?\nPrefer paid.", title: "Work Owner needs your input: Delivery" },
    ]);
    expect(
      collectWorkflowLiveAlerts(wfId, "Delivery", {
        ...snapshot,
        decisions: [{ ...original, ownerReview: { status: "unavailable" } }],
      }),
    ).toMatchObject([{ title: "Work Owner unavailable: Delivery" }]);
  });

  it("alerts the person directly on a budgeted build, even with a stale Relay holder", () => {
    const snapshot = { ...waiting, budget: { remainingMs: 1234, spent: { worker: 100 } } };
    expect(collectWorkflowLiveAlerts(wfId, "Delivery", snapshot, () => "relay")).toMatchObject([
      { dedupeKey: key(first), detail: "Which region?", target: { kind: "workflow", id: wfId } },
    ]);
  });

  it("raises none while an earlier step holds the question, for any owner", () => {
    for (const holder of [
      "relay",
      "assistant:helper",
      "chat:run-1",
      "spec:550e8400-e29b-41d4-a716-446655440000",
    ] as const)
      expect(collectWorkflowLiveAlerts(wfId, "Release", waiting, () => holder)).toEqual([]);
  });

  it("raises none for a question the router has not placed yet", () => {
    expect(collectWorkflowLiveAlerts(wfId, "Release", waiting)).toEqual([]);
    expect(collectWorkflowLiveAlerts(wfId, "Release", waiting, () => undefined)).toEqual([]);
  });

  it("raises Workflow needs input once the person holds it, with the same key", () => {
    const asked: string[] = [];
    const alerts = collectWorkflowLiveAlerts(wfId, "Release", waiting, (id) => {
      asked.push(id);
      return null;
    });
    expect(asked).toEqual([first]);
    expect(alerts).toEqual([
      expect.objectContaining({
        dedupeKey: key(first),
        title: "Workflow needs input: Release",
        detail: "Which region?",
        target: { kind: "workflow", id: wfId },
      }),
    ]);
  });

  it("alerts once for the question at the person while another is still with its owner", () => {
    const both = {
      ...waiting,
      decisions: [question(first, "Which region?"), question(second, "Which tier?")],
    };
    const alerts = collectWorkflowLiveAlerts(wfId, "Release", both, (id) =>
      id === second ? null : "relay",
    );
    expect(alerts).toEqual([
      expect.objectContaining({ dedupeKey: key(second), detail: "Which tier?" }),
    ]);
  });

  it("alerts for a question at the person while other tasks still run, never once it ended", () => {
    expect(
      collectWorkflowLiveAlerts(wfId, "Release", { ...waiting, status: "running" }, () => null),
    ).toHaveLength(1);
    expect(
      collectWorkflowLiveAlerts(wfId, "Release", { ...waiting, status: "running" }, () => "relay"),
    ).toEqual([]);
    expect(
      collectWorkflowLiveAlerts(wfId, "Release", { ...waiting, status: "failed" }, () => null),
    ).toEqual([]);
  });

  it("puts a permission request to the person at once, whoever holds the questions", () => {
    const permission = {
      ...waiting,
      decisions: [{ ...question(first, "Allow rm?"), kind: "permission" as const }],
    };
    expect(collectWorkflowLiveAlerts(wfId, "Release", permission, () => "relay")).toEqual([
      expect.objectContaining({ dedupeKey: key(first), detail: "Allow rm?" }),
    ]);
    // Not while the workflow still runs: that wait is not the person's yet.
    expect(
      collectWorkflowLiveAlerts(wfId, "Release", { ...permission, status: "running" }, () => null),
    ).toEqual([]);
  });
});

describe("workflowLiveAlertSync across a restart (REQ-4.6)", () => {
  const AT = "2026-12-18T10:00:00.000Z";
  const question = "550e8400-e29b-41d4-a716-446655440041";
  const snapshotOf = (status: WorkflowSnapshot["status"]): WorkflowSnapshot => ({
    runId: "550e8400-e29b-41d4-a716-446655440042",
    status,
    tasks: [{ index: 0, name: "Deploy", state: "needs_input" }],
    activeTaskIndex: 0,
    eventCursor: 9,
    decision: { id: question, text: "Which region?" },
    decisions: [{ id: question, text: "Which region?", taskIndex: 0, kind: "question" }],
    attempts: [],
    accepted: [],
  });
  /** Workflows saved before a restart, each with the holder its question was saved at. */
  function restarted(saved: Record<string, "relay" | null>) {
    const snapshots = new Map(Object.keys(saved).map((id) => [id, snapshotOf("needs_input")]));
    const key = (id: string) => `${ALERT_PREFIXES.workflowPrefix(id)}needs-input:${question}`;
    // The Inbox as it was saved: every workflow's Workflow needs input alert is still there.
    const inbox = new Map<string, readonly AlertInput[]>(
      Object.keys(saved).map((id) => [
        ALERT_PREFIXES.workflowPrefix(id),
        [
          {
            dedupeKey: key(id),
            source: "workflow",
            severity: "warning",
            title: "Saved",
            target: { kind: "workflow", id },
          },
        ],
      ]),
    );
    const router = new EscalationRouter(
      {
        records: () =>
          Object.entries(saved).map(([id, holder]) => {
            const live = !["completed", "failed", "cancelled"].includes(
              snapshots.get(id)?.status ?? "",
            );
            return {
              recordId: id,
              items: live
                ? [
                    {
                      kind: "question" as const,
                      itemId: `${id}:${question}`,
                      owner: "relay" as const,
                      repository: "/repo",
                      question: {
                        workflowId: id,
                        workflow: "Release",
                        questionId: question,
                        task: "Deploy",
                        question: "Which region?",
                      },
                    },
                  ]
                : [],
              saved: [
                {
                  itemId: `${id}:${question}`,
                  holder,
                  since: AT,
                  movesAt: holder === null ? null : "2026-12-18T10:20:00.000Z",
                  delivered: true,
                  history: [{ holder, at: AT, why: "start" as const }],
                },
              ],
            };
          }),
        save: () => {},
      },
      async () => "busy",
      { now: () => new Date("2026-12-18T10:01:00.000Z"), every: () => () => {} },
    );
    const failed = vi.fn();
    const sync = workflowLiveAlertSync({
      workflowIds: () => [...snapshots.keys()],
      snapshot: (id) => snapshots.get(id),
      name: () => "Release",
      holderOf: (itemId) => router.holderOf(itemId),
      sync: async (prefix, alerts) => {
        inbox.set(prefix, alerts);
      },
      failed,
    });
    router.onChange(() => sync.moved());
    const keys = (id: string) =>
      (inbox.get(ALERT_PREFIXES.workflowPrefix(id)) ?? []).map((alert) => alert.dedupeKey);
    return { router, sync, snapshots, keys, key, failed };
  }

  it("keeps a saved alert through a change before the router starts, and after it", async () => {
    const id = "550e8400-e29b-41d4-a716-446655440040";
    const host = restarted({ [id]: null });
    // The engine reloads the run and reports it before the router knows any holder.
    expect(host.router.holderOf(`${id}:${question}`)).toBeUndefined();
    await host.sync.changed(id, snapshotOf("needs_input"));
    expect(host.keys(id)).toEqual([host.key(id)]);
    host.router.start();
    host.sync.started();
    try {
      await vi.waitFor(() => expect(host.keys(id)).toEqual([host.key(id)]));
      expect(host.router.holderOf(`${id}:${question}`)?.holder).toBeNull();
      // Read again from the holder, not left as it was saved.
      await host.sync.changed(id, snapshotOf("needs_input"));
      expect(host.keys(id)).toEqual([host.key(id)]);
      expect(host.failed).not.toHaveBeenCalled();
    } finally {
      host.router.stop();
    }
  });

  it("reads every waiting workflow once the router starts, with no change at all", async () => {
    const atPerson = "550e8400-e29b-41d4-a716-446655440043";
    const atRelay = "550e8400-e29b-41d4-a716-446655440044";
    const host = restarted({ [atPerson]: null, [atRelay]: "relay" });
    host.router.start();
    host.sync.started();
    try {
      // A stale alert for a question an earlier step still holds is cleared; the person's stays.
      await vi.waitFor(() => expect(host.keys(atRelay)).toEqual([]));
      expect(host.keys(atPerson)).toEqual([host.key(atPerson)]);
    } finally {
      host.router.stop();
    }
  });

  it("clears the alert of a workflow that ended before the router started", async () => {
    const id = "550e8400-e29b-41d4-a716-446655440045";
    const host = restarted({ [id]: null });
    const { decision: _decision, decisions: _decisions, ...ended } = snapshotOf("failed");
    host.snapshots.set(id, ended);
    await host.sync.changed(id, ended);
    // Held back until the router runs, then read even though it no longer waits.
    expect(host.keys(id)).toEqual([host.key(id)]);
    host.router.start();
    host.sync.started();
    try {
      await vi.waitFor(() => expect(host.keys(id)).toEqual([]));
    } finally {
      host.router.stop();
    }
  });
});
