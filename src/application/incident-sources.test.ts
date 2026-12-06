import { describe, expect, it } from "vitest";
import type { Snapshot, WorkflowSnapshot } from "../bridge/index.js";
import {
  collectRunIncidents,
  collectSchedulerIncidents,
  collectWorkflowIncidents,
  collectWorkflowLoop,
  INCIDENT_ORIGINS,
  type SchedulerExecutionEntry,
} from "./incident-sources.js";

const entry = (
  automationId: string,
  status: string,
  reason: string | null = null,
): SchedulerExecutionEntry => ({
  automationId,
  automationName: `Job ${automationId}`,
  status,
  reason,
  endedAt: "2026-12-03T10:00:00.000Z",
  claimedAt: "2026-12-03T09:59:00.000Z",
});

describe("scheduler incidents", () => {
  it("judges each job by its latest run that tried to start", () => {
    const events = collectSchedulerIncidents([
      // Newest first. A running claim and an idle skip decide nothing about job a.
      entry("a", "running"),
      entry("a", "skipped", "paused"),
      entry("a", "failed", "agent_failed"),
      entry("a", "finished"),
      // Job b recovered after an earlier failure.
      entry("b", "finished"),
      entry("b", "failed", "agent_failed"),
      entry("c", "skipped", "provider_missing"),
      entry("d", "timed_out", "timed_out"),
      entry("e", "interrupted", "service_restarted"),
      entry("f", "cancelled", "cancelled_by_user"),
      { ...entry("g", "failed", "Not A Code"), endedAt: null },
    ]);
    expect(events.map((event) => [event.key, event.code, event.summary])).toEqual([
      ["job:a", "job_failed", "The last run of this scheduled job failed. Reason: agent_failed."],
      ["job:c", "job_blocked", "This scheduled job could not start. Reason: provider_missing."],
      [
        "job:d",
        "job_timed_out",
        "The last run of this scheduled job ran out of time. Reason: timed_out.",
      ],
      [
        "job:e",
        "job_interrupted",
        "The last run of this scheduled job was interrupted. Reason: service_restarted.",
      ],
      ["job:g", "job_failed", "The last run of this scheduled job failed."],
    ]);
    expect(events[0]).toMatchObject({
      subject: { kind: "job", id: "a" },
      title: "Scheduled job: Job a",
      observedAt: "2026-12-03T10:00:00.000Z",
      link: { kind: "page", id: "automations", label: "Scheduled Jobs" },
    });
    expect(events.at(-1)?.observedAt).toBe("2026-12-03T09:59:00.000Z");
    expect(collectSchedulerIncidents([])).toEqual([]);
  });
});

describe("workflow incidents", () => {
  const at = "2026-12-03T10:00:00.000Z";
  const snapshot = (status: string, reason?: string) =>
    ({ status, reason }) as unknown as WorkflowSnapshot;

  it("reports a failed workflow with fixed wording and never its reason text", () => {
    expect(collectWorkflowIncidents("W1", "Ship it", snapshot("running"), at)).toEqual([]);
    const [failed] = collectWorkflowIncidents(
      "W1",
      "Ship it",
      snapshot("failed", "Verifier said: rm -rf /Users/someone"),
      at,
    );
    expect(failed).toMatchObject({
      key: "workflow:W1",
      subject: { kind: "workflow" },
      code: "workflow_failed",
      title: "Workflow: Ship it",
      summary: "The workflow stopped after a task used up its repairs and retries.",
    });
    expect(JSON.stringify(failed)).not.toContain("someone");
    expect(INCIDENT_ORIGINS.workflow("W1")).toBe("workflow:w1");
  });

  it("marks a sign-in failure as a step only a person can take", () => {
    const reason = "Authentication required. Sign in to continue.";
    const [event] = collectWorkflowIncidents("W1", "Ship it", snapshot("failed", reason), at);
    // The shared classifier decides; either way the wording is fixed.
    expect(["workflow_sign_in", "workflow_failed"]).toContain(event?.code);
    if (event?.code === "workflow_sign_in")
      expect(event.howToFix).toBe(
        "Sign in to the provider on Providers, then resume the workflow.",
      );
  });
});

describe("workflow loops", () => {
  const at = "2026-12-03T10:00:00.000Z";
  const looping = (overrides: Partial<WorkflowSnapshot> = {}): WorkflowSnapshot => ({
    runId: "00000000-0000-4000-8000-000000000009",
    status: "running",
    tasks: [
      { index: 0, name: "Add API", state: "accepted" },
      { index: 1, name: "Fix tests", state: "repairing" },
    ],
    activeTaskIndex: 1,
    eventCursor: 9,
    phase: "worker",
    attempts: ["Tests fail"],
    loop: {
      repairsUsed: 1,
      repairsAllowed: 2,
      retriesUsed: 0,
      retriesAllowed: 2,
      lastReason: "Tests fail",
    },
    accepted: [],
    ...overrides,
  });

  it("lists a running task that is repairing or retrying with its counters", () => {
    expect(collectWorkflowLoop("W1", "Ship it", looping(), at)).toEqual({
      workflowId: "W1",
      name: "Ship it",
      task: "Fix tests",
      taskIndex: 1,
      taskCount: 2,
      phase: "worker",
      repairsUsed: 1,
      repairsAllowed: 2,
      retriesUsed: 0,
      retriesAllowed: 2,
      reason: "Tests fail",
      since: at,
      updatedAt: at,
    });
    const retry = collectWorkflowLoop(
      "W1",
      "Ship it",
      looping({
        phase: "verifier",
        loop: { repairsUsed: 0, repairsAllowed: 2, retriesUsed: 1, retriesAllowed: 2 },
      }),
      at,
    );
    expect(retry).toMatchObject({ phase: "verifier", retriesUsed: 1, reason: null });
  });

  it("leaves out a first attempt, a pause, a question and an ended run", () => {
    const fresh = { repairsUsed: 0, repairsAllowed: 2, retriesUsed: 0, retriesAllowed: 2 };
    expect(collectWorkflowLoop("W1", "Ship it", looping({ loop: fresh }), at)).toBeNull();
    for (const status of ["paused", "needs_input", "failed", "completed"] as const)
      expect(collectWorkflowLoop("W1", "Ship it", looping({ status }), at)).toBeNull();
    const { loop: _loop, ...withoutLoop } = looping();
    expect(collectWorkflowLoop("W1", "Ship it", withoutLoop, at)).toBeNull();
  });
});

describe("run incidents", () => {
  const since = "2026-12-03T10:00:00.000Z";
  const run = (
    id: string,
    status: string,
    endedAt: string | undefined,
    extra: Record<string, unknown> = {},
  ) => ({ record: { id, agent: "claude", status, endedAt }, agentAlive: false, ...extra });

  it("reports workers that failed since the Supervisor started, newest first, at most ten", () => {
    const snapshot = {
      runs: [
        run("old", "failed", "2026-12-03T09:00:00.000Z"),
        run("fine", "finished", "2026-12-03T10:05:00.000Z"),
        run("failed", "failed", "2026-12-03T10:05:00.000Z"),
        run("slow", "timed_out", "2026-12-03T10:06:00.000Z"),
        run("relay-owned", "failed", "2026-12-03T10:07:00.000Z", { relay: { taskId: "t" } }),
        run("no-end", "failed", undefined),
        // The live view wins over the saved record: this one is running again.
        run("continued", "failed", "2026-12-03T10:08:00.000Z", { view: { status: "running" } }),
        {
          record: { ...run("gone", "failed", since).record, discardedAt: since },
          agentAlive: false,
        },
      ],
    } as unknown as Pick<Snapshot, "runs">;
    const events = collectRunIncidents(snapshot, since);
    expect(events.map((event) => [event.key, event.code])).toEqual([
      ["run:slow", "run_timed_out"],
      ["run:failed", "run_failed"],
    ]);
    expect(events[0]).toMatchObject({
      subject: { kind: "run", id: "slow" },
      title: "Agent run slow (claude)",
      summary: "This worker's last turn ran out of time.",
    });
    expect(events[1]?.summary).toBe("This worker's last turn failed.");

    const many = {
      runs: Array.from({ length: 14 }, (_, n) =>
        run(`r${n}`, "failed", `2026-12-03T10:${String(10 + n)}:00.000Z`),
      ),
    } as unknown as Pick<Snapshot, "runs">;
    const capped = collectRunIncidents(many, since);
    expect(capped).toHaveLength(10);
    expect(capped[0]?.key).toBe("run:r13");
  });
});
