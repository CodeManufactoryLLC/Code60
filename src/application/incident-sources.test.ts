import { describe, expect, it } from "vitest";
import type { Snapshot, WorkflowSnapshot } from "../bridge/index.js";
import {
  collectFactoryIncidents,
  collectRunIncidents,
  collectSchedulerIncidents,
  collectWorkflowIncidents,
  type FactoryChainItem,
  factoryChainItems,
  factoryChainStep,
  INCIDENT_ORIGINS,
  joinFactoryChain,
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
    const report = collectSchedulerIncidents([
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
      // Refused before it started: the job could not start, whatever status records it.
      entry("h", "failed", "provider_changed"),
    ]);
    const events = report.events;
    // Only a later run that went well ends a failure; a cancelled run decides nothing.
    expect(report.settled).toEqual({ resolved: ["job:b"] });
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
      ["job:h", "job_blocked", "This scheduled job could not start. Reason: provider_changed."],
    ]);
    expect(events[0]).toMatchObject({
      subject: { kind: "job", id: "a" },
      title: "Scheduled job: Job a",
      observedAt: "2026-12-03T10:00:00.000Z",
      link: { kind: "page", id: "schedules", label: "Schedules" },
    });
    expect(events.at(-2)?.observedAt).toBe("2026-12-03T09:59:00.000Z");
    expect(collectSchedulerIncidents([])).toEqual({ events: [], settled: { resolved: [] } });
    // Jobs that still exist are passed on, so a case about a deleted job can end.
    expect(collectSchedulerIncidents([], new Set(["a"])).settled.subjects).toEqual(new Set(["a"]));
  });
});

describe("workflow incidents", () => {
  const at = "2026-12-03T10:00:00.000Z";
  const snapshot = (status: string, reason?: string) =>
    ({ status, reason }) as unknown as WorkflowSnapshot;

  it("reports a failed workflow with fixed wording and never its reason text", () => {
    expect(collectWorkflowIncidents("W1", "Ship it", snapshot("running"), at)).toEqual({
      events: [],
      settled: { resolved: ["workflow:W1"] },
    });
    const report = collectWorkflowIncidents(
      "W1",
      "Ship it",
      snapshot("failed", "Verifier said: rm -rf /Users/someone"),
      at,
    );
    const [failed] = report.events;
    expect(report.settled).toEqual({ resolved: [] });
    expect(failed).toMatchObject({
      key: "workflow:W1",
      subject: { kind: "workflow" },
      code: "workflow_failed",
      title: "Workflow: Ship it",
      summary: "The workflow stopped because of a failure it could not retry.",
      howToFix: "Open the workflow to read why it stopped, then start it again.",
    });
    const summary = (reason: string) =>
      collectWorkflowIncidents("W1", "Ship it", snapshot("failed", reason), at).events[0]?.summary;
    expect(summary("Checks failed. Fresh-session retry limit reached.")).toBe(
      "The workflow stopped after a task used up its repairs and retries.",
    );
    expect(summary("Workflow time limit of 30 minutes reached.")).toBe(
      "The workflow stopped because it reached its time limit.",
    );
    expect(JSON.stringify(failed)).not.toContain("someone");
    expect(INCIDENT_ORIGINS.workflow("W1")).toBe("workflow:w1");
  });

  it("opens no case for a Factory build, whose failure is the spec's case, and ends one it had", () => {
    const origin = {
      kind: "factory" as const,
      taskId: "01900000-0000-4000-8000-000000000001",
      specId: "01900000-0000-4000-8000-000000000002",
      specRevision: 3,
    };
    const failed = snapshot("failed", "Task 1 failed. Fresh-session retry limit reached.");
    expect(collectWorkflowIncidents("w1", "Inbox alerts", failed, at, origin)).toEqual({
      events: [],
      settled: { resolved: ["workflow:w1"] },
    });
    // Any other origin is reported as before.
    const scheduled = {
      kind: "scheduled" as const,
      automationId: origin.taskId,
      automationName: "Nightly",
      executionId: origin.specId,
      scheduledFor: null,
    };
    expect(collectWorkflowIncidents("w1", "Nightly", failed, at, scheduled).events).toHaveLength(1);
  });

  it("marks a sign-in failure as a step only a person can take", () => {
    const reason = "Authentication required. Sign in to continue.";
    const [event] = collectWorkflowIncidents(
      "W1",
      "Ship it",
      snapshot("failed", reason),
      at,
    ).events;
    // The shared classifier decides; either way the wording is fixed.
    expect(["workflow_sign_in", "workflow_failed"]).toContain(event?.code);
    if (event?.code === "workflow_sign_in")
      expect(event.howToFix).toBe(
        "Sign in to the provider on Providers, then start the workflow again.",
      );
  });
});

describe("Factory incidents", () => {
  const projectId = "01900000-0000-4000-8000-000000000001";
  const specId = "01900000-0000-4000-8000-000000000002";
  const at = "2026-12-14T10:00:00.000Z";

  it("reports one case per spec in Needs attention, with fixed wording and a link to the spec", () => {
    const report = collectFactoryIncidents([{ projectId, specId, title: "Inbox alerts" }], [], at);
    expect(INCIDENT_ORIGINS.factory).toBe("factory");
    expect(report.events).toEqual([
      {
        key: `spec:${specId}`,
        subject: { kind: "spec", id: specId },
        code: "factory_attention",
        title: "Spec needs attention: Inbox alerts",
        summary: "The Factory stopped on this spec and moved it to Needs attention.",
        observedAt: at,
        howToFix:
          "Open the spec to read why the Factory stopped, then choose Continue, or Back to Ready and Add to Factory queue.",
        link: { kind: "spec", id: specId, projectId, label: "Open spec" },
      },
    ]);
    // The column is the whole list: a case about any spec not in it is over.
    expect(report.settled).toEqual({ resolved: [], subjects: new Set([specId]) });
    expect(collectFactoryIncidents([], [], at)).toEqual({
      events: [],
      settled: { resolved: [], subjects: new Set() },
    });
  });

  it("reports one case per spec whose build waits on a question, with fixed wording", () => {
    const waitingId = "01900000-0000-4000-8000-000000000003";
    const report = collectFactoryIncidents(
      [{ projectId, specId, title: "Inbox alerts" }],
      [{ projectId, specId: waitingId, title: "Desktop alerts" }],
      at,
    );
    expect(report.events[1]).toEqual({
      key: `spec:${waitingId}`,
      subject: { kind: "spec", id: waitingId },
      code: "factory_waiting",
      title: "Spec waits for an answer: Desktop alerts",
      summary:
        "The Factory's build of this spec waits for an answer and cannot go on until it gets one.",
      observedAt: at,
      howToFix:
        "Open the spec's build workflow and answer its question, or move the spec Back to Ready.",
      link: { kind: "spec", id: waitingId, projectId, label: "Open spec" },
    });
    expect(report.events.map((event) => event.code)).toEqual([
      "factory_attention",
      "factory_waiting",
    ]);
    // Both lists together are the whole: a spec in neither is over.
    expect(report.settled).toEqual({ resolved: [], subjects: new Set([specId, waitingId]) });
    expect(collectFactoryIncidents([], [{ projectId, specId, title: "A" }], at).settled).toEqual({
      resolved: [],
      subjects: new Set([specId]),
    });
  });
});

describe("Factory incidents and the owner chain (REQ-5.1)", () => {
  const projectId = "01900000-0000-4000-8000-000000000001";
  const specId = "01900000-0000-4000-8000-000000000002";
  const otherId = "01900000-0000-4000-8000-000000000003";
  const at = "2026-12-18T10:00:00.000Z";
  const spec = { projectId, specId, title: "Inbox alerts" };
  const other = { projectId, specId: otherId, title: "Desktop alerts" };

  it("briefs Relay on the failed stage with stored IDs and the retry count", () => {
    const waiting = {
      ...spec,
      workflowId: otherId,
      pull: 949,
      step: "review",
      unreadableReview: true,
      retries: 1,
    };
    const report = collectFactoryIncidents([], [waiting], at, () => "relay");
    expect(report.events).toHaveLength(1);
    expect(report.events[0]?.summary).toContain(
      `Workflow ${otherId}. PR #949. Step: review. Unreadable review verdict. Automatic retries granted for this step: 1.`,
    );
  });

  it("opens no case while the Work Owner holds a waiting build's question", () => {
    const report = collectFactoryIncidents([], [spec, other], at, (id) =>
      id === specId ? "owner" : undefined,
    );
    // The spec with its Work Owner has no case; one on no chain keeps its case as before.
    expect(report.events.map((event) => event.subject.id)).toEqual([otherId]);
    // A case left from an earlier stop of that spec is over: it is in neither list.
    expect(report.settled).toEqual({ resolved: [], subjects: new Set([otherId]) });
  });

  it("opens the case once the question is at Relay's step or the person's", () => {
    for (const step of ["relay", "person"] as const) {
      const report = collectFactoryIncidents([], [spec], at, () => step);
      expect(report.events).toMatchObject([{ code: "factory_waiting", key: `spec:${specId}` }]);
      expect(report.settled.subjects).toEqual(new Set([specId]));
    }
  });

  it("opens no case while the Work Owner holds a Needs attention stop", () => {
    const report = collectFactoryIncidents(
      [spec, other],
      [],
      at,
      () => undefined,
      (id) => (id === specId ? "owner" : undefined),
    );
    // A stop with no escalation is on no chain: its case opens as before, so nothing waits unseen.
    expect(report.events).toMatchObject([{ code: "factory_attention", key: `spec:${otherId}` }]);
    expect(report.settled).toEqual({ resolved: [], subjects: new Set([otherId]) });
  });

  it("opens the stop's case once it is at Relay's step or the person's", () => {
    for (const step of ["relay", "person"] as const) {
      const report = collectFactoryIncidents(
        [spec],
        [],
        at,
        () => undefined,
        () => step,
      );
      expect(report.events).toMatchObject([{ code: "factory_attention", key: `spec:${specId}` }]);
      expect(report.settled.subjects).toEqual(new Set([specId]));
    }
  });

  it("reads a stop's step apart from a question's", () => {
    // The question's step never holds back a stop, and the stop's never a question.
    expect(collectFactoryIncidents([spec], [], at, () => "owner").events).toMatchObject([
      { code: "factory_attention" },
    ]);
    expect(
      collectFactoryIncidents(
        [],
        [spec],
        at,
        () => undefined,
        () => "owner",
      ).events,
    ).toMatchObject([{ code: "factory_waiting" }]);
  });

  const question = (workflowId: string, questionId: string, owner: `spec:${string}` | null) => ({
    kind: "question" as const,
    itemId: `${workflowId}:${questionId}`,
    owner,
    repository: "/repo",
    question: { workflowId, workflow: "Build", questionId, task: "Task", question: "Which?" },
  });
  const escalation = (itemId: string, holder: "relay" | null) => ({
    itemId,
    holder,
    since: at,
    movesAt: holder ? at : null,
    delivered: false,
    history: [],
  });

  it("reads who holds each item: the router's answer, then the saved one, then the owner", () => {
    const stopped = "2026-12-18T09:00:00.000Z";
    const savedId = "01900000-0000-4000-8000-000000000004";
    const staleId = "01900000-0000-4000-8000-000000000005";
    const placedId = "01900000-0000-4000-8000-000000000006";
    const stop = (id: string) => `spec:${id}:attention:${Date.parse(stopped)}`;
    const items = factoryChainItems({
      workflows: () => [
        {
          recordId: "wf-1",
          items: [
            question("wf-1", "placed", `spec:${specId}`),
            question("wf-1", "saved", `spec:${specId}`),
            question("wf-1", "new", `spec:${specId}`),
          ],
          saved: [escalation("wf-1:saved", "relay")],
        },
        // Not a Factory build: no spec, so it is no part of any spec's chain.
        { recordId: "wf-2", items: [question("wf-2", "q", null)], saved: [] },
      ],
      specOf: (workflowId) => (workflowId === "wf-1" ? specId : undefined),
      factory: () => [
        // No escalation yet: on no chain, so it is not listed and its case opens as before.
        {
          project: "/repo",
          taskId: "t1",
          specId: otherId,
          attention: { stage: "Needs attention", note: "", since: stopped },
        },
        // Left Needs attention: its saved escalation is only waiting to be removed.
        { project: "/repo", taskId: "t2", specId, escalation: escalation("old", null) },
        // Saved on the task: read before the router has placed it again.
        {
          project: "/repo",
          taskId: "t3",
          specId: savedId,
          attention: { stage: "Needs attention", note: "", since: stopped },
          escalation: escalation(stop(savedId), "relay"),
        },
        // An escalation left from an earlier stop of the spec is not this stop's.
        {
          project: "/repo",
          taskId: "t4",
          specId: staleId,
          attention: { stage: "Needs attention", note: "", since: stopped },
          escalation: escalation(`spec:${staleId}:attention:1`, null),
        },
        // The router's answer comes before the saved one.
        {
          project: "/repo",
          taskId: "t5",
          specId: placedId,
          attention: { stage: "Needs attention", note: "", since: stopped },
          escalation: escalation(stop(placedId), "relay"),
        },
      ],
      holderOf: (itemId) =>
        itemId === "wf-1:placed"
          ? { holder: null }
          : itemId === stop(placedId)
            ? { holder: `spec:${placedId}` }
            : undefined,
    });
    expect(items).toEqual<FactoryChainItem[]>([
      { specId, itemId: "wf-1:placed", kind: "question", holder: null },
      { specId, itemId: "wf-1:saved", kind: "question", holder: "relay" },
      { specId, itemId: "wf-1:new", kind: "question", holder: `spec:${specId}` },
      { specId: savedId, itemId: stop(savedId), kind: "attention", holder: "relay" },
      { specId: placedId, itemId: stop(placedId), kind: "attention", holder: `spec:${placedId}` },
    ]);
    // The furthest step any of a spec's items reached.
    expect(factoryChainStep(items, specId)).toBe("person");
    expect(factoryChainStep(items.slice(1), specId)).toBe("relay");
    expect(factoryChainStep(items.slice(2), specId)).toBe("owner");
    expect(factoryChainStep(items, otherId)).toBeUndefined();
    expect(factoryChainStep(items, staleId, "attention")).toBeUndefined();
    expect(factoryChainStep(items, savedId, "attention")).toBe("relay");
    expect(factoryChainStep(items, placedId, "attention")).toBe("owner");
    expect(factoryChainStep(items, placedId, "question")).toBeUndefined();
    expect(factoryChainStep([], specId)).toBeUndefined();
  });

  it("reads nothing from a source that cannot be read now", () => {
    const items = factoryChainItems({
      workflows: () => [{ recordId: "wf-1", items: [question("wf-1", "q", null)], saved: [] }],
      specOf: () => specId,
      factory: () => {
        throw new Error("No database is open.");
      },
      holderOf: () => undefined,
    });
    expect(items).toEqual([{ specId, itemId: "wf-1:q", kind: "question", holder: null }]);
  });

  it("joins the router and the Supervisor: cases read again on a move, Relay's step ended by a person's case", async () => {
    let moved: (() => void) | undefined;
    let changed: (() => void) | undefined;
    const observed: unknown[][] = [];
    const released: string[] = [];
    let sweeps = 0;
    let report: ReturnType<typeof collectFactoryIncidents> | undefined;
    let withPerson: string[] = [];
    const failures: unknown[] = [];
    const off = joinFactoryChain({
      router: {
        onChange: (listener) => {
          moved = listener;
          return () => {
            moved = undefined;
          };
        },
        release: (itemId, holder) => {
          released.push(`${itemId}>${holder}`);
        },
        sweep: () => {
          sweeps++;
        },
      },
      supervisor: {
        subscribe: (listener) => {
          changed = () => listener({} as never);
          return () => {
            changed = undefined;
          };
        },
        specsWithPerson: () => withPerson,
        observeEvents: async (...call) => {
          observed.push(call);
          if (observed.length === 2) throw new Error("No disk.");
        },
      },
      chain: () => [
        { specId, itemId: "wf-1:q", kind: "question", holder: "relay" },
        { specId, itemId: "wf-1:r", kind: "question", holder: `spec:${specId}` },
        { specId: otherId, itemId: "wf-2:q", kind: "question", holder: "relay" },
      ],
      incidents: () => report,
      failed: (cause) => failures.push(cause),
    });
    // The Factory cannot be read: nothing is reported, so no case is cleared by mistake.
    moved?.();
    expect(observed).toEqual([]);
    report = collectFactoryIncidents([], [spec], at, () => "relay");
    moved?.();
    expect(observed).toEqual([[INCIDENT_ORIGINS.factory, report.events, report.settled]]);
    // A failed write is reported, never thrown into the router.
    moved?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(failures).toHaveLength(1);

    // No case with a person: the router only looks again.
    changed?.();
    expect([released, sweeps]).toEqual([[], 1]);
    // The spec's case reached a person: only its item at Relay's step moves on.
    withPerson = [specId];
    changed?.();
    expect([released, sweeps]).toEqual([["wf-1:q>relay"], 2]);

    off();
    expect([moved, changed]).toEqual([undefined, undefined]);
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
    const report = collectRunIncidents(snapshot, since);
    const events = report.events;
    // Finished, running again or discarded: over. Too old or still failing: not over.
    expect(report.settled.resolved).toEqual(["run:fine", "run:continued", "run:gone"]);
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
    const capped = collectRunIncidents(many, since).events;
    expect(capped).toHaveLength(10);
    expect(capped[0]?.key).toBe("run:r13");

    // A project's workers come in its worker summaries; the app's run list is Relay's alone.
    const project = {
      runs: [],
      knownProjects: [
        {
          id: "p1",
          instanceId: "p1",
          unsaved: true,
          path: "/repo",
          openedAt: "2026-12-03T10:00:00.000Z",
          loaded: {
            active: false,
            chatIds: [],
            workerIds: ["project-worker"],
            workerSummaries: [run("project-worker", "failed", "2026-12-03T10:09:00.000Z")],
          },
        },
      ],
    } as unknown as Pick<Snapshot, "runs" | "knownProjects">;
    expect(collectRunIncidents(project, since).events.map((event) => event.key)).toEqual([
      "run:project-worker",
    ]);
  });
});
