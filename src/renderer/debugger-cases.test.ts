import { describe, expect, it } from "vitest";
import type { DebugCase, DebugLoop, DebugRepairAttempt, DebugSnapshot } from "../bridge/index.js";
import {
  debugCaseActions,
  debugCaseRow,
  debugCaseRows,
  debugCaseTimeline,
  debugEscalateAvailability,
  debugFilterCounts,
  debugLoopActions,
  debugLoopRow,
  debugProblemRows,
  debugRowTime,
  filterDebugRows,
  formatDebugDue,
} from "./debugger-cases.js";

const NOW = new Date("2026-12-03T11:00:00.000Z");
const allOn = { runs: true, sidecars: true, disk: true, worktrees: true };
const settings: Pick<DebugSnapshot, "autonomy" | "repairing" | "relayEscalation"> = {
  autonomy: allOn,
  repairing: [],
  relayEscalation: true,
};

/** Relay health is the one Health Check row with a catalog repair. */
const relayHealth: DebugCase = {
  id: "00000000-0000-4000-8000-000000000001",
  signature: "0123456789abcdef",
  subject: { kind: "relay" },
  title: "Relay connection",
  trigger: "detector",
  state: "open",
  remedy: "automatic",
  symptoms: [
    {
      source: "health-check",
      checkId: "relay-health",
      status: "warning",
      summary: "Relay is not responding.",
      observedAt: "2026-12-03T10:00:00.000Z",
    },
  ],
  owner: "supervisor",
  next: { action: "repair", by: "2026-12-03T11:10:00.000Z" },
  openedAt: "2026-12-03T10:00:00.000Z",
  updatedAt: "2026-12-03T10:00:00.000Z",
};

const attempt = (
  startedAt: string,
  outcome: DebugRepairAttempt["outcome"],
): DebugRepairAttempt => ({
  repairId: "heal-relay-and-sidecars",
  trigger: "automatic",
  startedAt,
  endedAt: startedAt.replace(":00.000Z", ":30.000Z"),
  outcome,
  summary: "Recover Relay and sidecars: the problem is still there.",
});

/** A failed workflow: reported by its reporter, with no catalog repair. */
const workflowFailed: DebugCase = {
  ...relayHealth,
  id: "00000000-0000-4000-8000-000000000002",
  signature: "1123456789abcdef",
  subject: { kind: "workflow" },
  title: "Workflow: Nightly",
  remedy: "guided",
  symptoms: [
    {
      source: "event",
      origin: "workflow:abc",
      code: "workflow_failed",
      summary: "The workflow stopped after a task used up its repairs and retries.",
      observedAt: "2026-12-03T10:30:00.000Z",
    },
  ],
  owner: "relay",
  relay: { briefs: 1, briefedAt: "2026-12-03T10:45:00.000Z" },
  next: { action: "await_relay", by: "2026-12-03T11:05:00.000Z" },
  openedAt: "2026-12-03T10:30:00.000Z",
  updatedAt: "2026-12-03T10:45:00.000Z",
};

/** A sign-in: a floor item that goes straight to a person. */
const signIn: DebugCase = {
  ...relayHealth,
  id: "00000000-0000-4000-8000-000000000003",
  signature: "2123456789abcdef",
  subject: { kind: "provider", id: "claude" },
  title: "Providers signed in: Claude",
  trigger: "person",
  remedy: "guided",
  floor: true,
  howToFix: "Sign in to Claude again from Providers.",
  link: { kind: "page", id: "providers", label: "Open Providers" },
  symptoms: [
    {
      source: "health-check",
      checkId: "providers-authenticated",
      status: "error",
      summary: "Sign-in expired.",
      observedAt: "2026-12-03T09:00:00.000Z",
    },
  ],
  owner: "person",
  next: { action: "await_person", by: "2026-12-03T11:15:00.000Z" },
  question: {
    text: "Only you can do this step. Sign in to Claude again from Providers.",
    reason: "floor",
    askedAt: "2026-12-03T09:00:00.000Z",
  },
  openedAt: "2026-12-03T09:00:00.000Z",
  updatedAt: "2026-12-03T09:00:00.000Z",
};

/** Fixed by Maintenance on its own sweep, without any Debugger repair. */
const fixedByMaintenance: DebugCase = {
  ...relayHealth,
  id: "00000000-0000-4000-8000-000000000004",
  signature: "3123456789abcdef",
  title: "Stale temporary files",
  subject: { kind: "storage" },
  symptoms: [
    {
      source: "heartbeat",
      actionId: "temp-and-git-hygiene",
      code: "temp_artifacts_cleaned",
      severity: "info",
      summary: "Removed 3 stale temporary folders.",
      observedAt: "2026-12-03T08:00:00.000Z",
    },
  ],
  owner: undefined,
  next: undefined,
  state: "resolved",
  resolution: "automatic",
  openedAt: "2026-12-03T08:00:00.000Z",
  updatedAt: "2026-12-03T08:00:00.000Z",
  resolvedAt: "2026-12-03T08:00:00.000Z",
};

describe("Debugger case rows", () => {
  it("1. names the problem, its area, and the check that detected it", () => {
    expect(debugCaseRow(relayHealth, settings, NOW).detected).toEqual({
      area: "Relay",
      by: "Health Check",
      at: "2026-12-03T10:00:00.000Z",
      summary: "Relay is not responding.",
    });
    expect(debugCaseRow(workflowFailed, settings, NOW).detected.by).toBe("Workflows");
    expect(debugCaseRow(signIn, settings, NOW).detected.by).toBe("You, from Health Check");
    expect(debugCaseRow(fixedByMaintenance, settings, NOW).detected.by).toBe("Maintenance");
    const job = {
      ...workflowFailed,
      symptoms: [{ ...workflowFailed.symptoms[0], origin: "scheduler" }],
    } as DebugCase;
    expect(debugCaseRow(job, settings, NOW).detected.by).toBe("Scheduled Jobs");
    const run = { ...job, symptoms: [{ ...job.symptoms[0], origin: "runs" }] } as DebugCase;
    expect(debugCaseRow(run, settings, NOW).detected.by).toBe("Agent runs");
    const other = { ...job, symptoms: [{ ...job.symptoms[0], origin: "other" }] } as DebugCase;
    expect(debugCaseRow(other, settings, NOW).detected.by).toBe("Code60's checks");
  });

  it("2. shows everyone the case reached, who holds it now, and why it reached you", () => {
    expect(debugCaseRow(relayHealth, settings, NOW).escalation).toEqual({
      trail: ["code60"],
      current: "code60",
    });
    expect(debugCaseRow(workflowFailed, settings, NOW).escalation).toEqual({
      trail: ["relay"],
      current: "relay",
    });
    expect(debugCaseRow(signIn, settings, NOW).escalation).toEqual({
      trail: ["person"],
      current: "person",
      why: "Only you can do this step",
    });
    const climbed: DebugCase = {
      ...relayHealth,
      attempts: [attempt("2026-12-03T10:00:00.000Z", "unresolved")],
      relay: { briefs: 2, briefedAt: "2026-12-03T10:20:00.000Z" },
      owner: "person",
      question: {
        text: "Restart Code60.",
        reason: "relay_asked",
        askedAt: "2026-12-03T10:30:00.000Z",
      },
    };
    expect(debugCaseRow(climbed, settings, NOW).escalation).toMatchObject({
      trail: ["code60", "relay", "person"],
      current: "person",
      why: "Relay asks",
    });
    // A resolved case keeps its path but nobody holds it.
    expect(debugCaseRow(fixedByMaintenance, settings, NOW).escalation).toEqual({
      trail: ["code60"],
      current: null,
    });
    const cleared: DebugCase = {
      ...workflowFailed,
      owner: undefined,
      relay: undefined,
      state: "resolved",
      resolution: "cleared",
    };
    expect(debugCaseRow(cleared, settings, NOW).escalation.trail).toEqual([]);
    // A running repair is Code60's, whoever held the case before.
    const repairing = { ...settings, repairing: [signIn.id] };
    expect(debugCaseRow(signIn, repairing, NOW).escalation.current).toBe("code60");
    expect(
      debugCaseRow({ ...relayHealth, owner: undefined }, settings, NOW).escalation.current,
    ).toBeNull();
  });

  it("3. says whether the holder handled it", () => {
    expect(debugCaseRow(relayHealth, settings, NOW).handled).toEqual({
      status: "pending",
      text: "Not yet, no repair tried",
    });
    const tried = { ...relayHealth, attempts: [attempt("2026-12-03T10:40:00.000Z", "failed")] };
    expect(debugCaseRow(tried, settings, NOW).handled).toEqual({
      status: "pending",
      text: "Not yet, the last repair failed",
      at: "2026-12-03T10:40:30.000Z",
    });
    expect(
      debugCaseRow(relayHealth, { ...settings, repairing: [relayHealth.id] }, NOW).handled,
    ).toEqual({
      status: "working",
      text: "Code60 is running a repair now",
    });
    expect(debugCaseRow(workflowFailed, settings, NOW).handled).toEqual({
      status: "working",
      text: "Relay is working on it",
      at: "2026-12-03T10:45:00.000Z",
    });
    const queued: DebugCase = {
      ...workflowFailed,
      relay: undefined,
      next: { action: "brief_relay", by: "2026-12-03T10:30:00.000Z" },
    };
    expect(debugCaseRow(queued, settings, NOW).handled.text).toBe(
      "Not yet, waiting to hand it to Relay",
    );
    expect(debugCaseRow(signIn, settings, NOW).handled).toEqual({
      status: "waiting",
      text: "No, waiting on you",
      at: "2026-12-03T09:00:00.000Z",
      question: "Only you can do this step. Sign in to Claude again from Providers.",
    });
    const unasked = { ...signIn, question: undefined };
    expect(debugCaseRow(unasked, settings, NOW).handled.question).toBe(
      "Sign in to Claude again from Providers.",
    );
    expect(debugCaseRow({ ...relayHealth, owner: undefined }, settings, NOW).handled.text).toBe(
      "Not yet, Code60 places it on its next pass",
    );
    const resolved = (resolution: DebugCase["resolution"]) =>
      debugCaseRow({ ...fixedByMaintenance, resolution }, settings, NOW).handled;
    expect(resolved("automatic")).toEqual({
      status: "fixed",
      text: "Yes, fixed by Code60",
      at: "2026-12-03T08:00:00.000Z",
    });
    expect(resolved("relay").text).toBe("Yes, fixed by Relay");
    expect(resolved("cleared").text).toBe("Yes, it cleared on recheck");
    expect(resolved("person")).toMatchObject({ status: "closed", text: "Closed by a person" });
    expect(resolved(undefined).text).toBe("Resolved");
  });

  it("4. says what is scheduled next and when", () => {
    expect(debugCaseRow(relayHealth, settings, NOW).scheduled).toEqual({
      text: "Repair attempt 1 of 3",
      at: "2026-12-03T11:10:00.000Z",
      due: "in 10 min",
    });
    const second = {
      ...relayHealth,
      attempts: [attempt("2026-12-03T10:50:00.000Z", "unresolved")],
    };
    expect(debugCaseRow(second, settings, NOW).scheduled.text).toBe("Repair attempt 2 of 3");
    expect(debugCaseRow(workflowFailed, settings, NOW).scheduled).toEqual({
      text: "Relay's time ends, then Relay is asked again",
      at: "2026-12-03T11:05:00.000Z",
      due: "in 5 min",
    });
    const lastBrief = {
      ...workflowFailed,
      relay: { briefs: 2, briefedAt: "2026-12-03T10:45:00.000Z" },
    };
    expect(debugCaseRow(lastBrief, settings, NOW).scheduled.text).toBe(
      "Relay's time ends, then it comes to you",
    );
    const queued: DebugCase = {
      ...workflowFailed,
      next: { action: "brief_relay", by: "2026-12-03T10:30:00.000Z" },
    };
    expect(debugCaseRow(queued, settings, NOW).scheduled).toMatchObject({
      text: "Hand to Relay when it is free",
      due: "due now",
    });
    expect(debugCaseRow(signIn, settings, NOW).scheduled).toMatchObject({
      text: "Code60 checks whether it is fixed",
      due: "in 15 min",
    });
    expect(
      debugCaseRow(relayHealth, { ...settings, repairing: [relayHealth.id] }, NOW).scheduled,
    ).toEqual({
      text: "Repair running now",
    });
    expect(debugCaseRow({ ...relayHealth, next: undefined }, settings, NOW).scheduled).toEqual({
      text: "Placed on Code60's next pass",
    });
    expect(debugCaseRow(fixedByMaintenance, settings, NOW).scheduled).toEqual({
      text: "Nothing, it is resolved",
    });
  });

  it("5. counts repairs and Relay briefs used and left", () => {
    expect(debugCaseRow(relayHealth, settings, NOW).retries).toEqual({
      repairs: "0 of 3 repairs used this hour, 3 left",
      relay: "0 of 2 Relay briefs used, 2 left",
    });
    const older = attempt("2026-12-03T09:00:00.000Z", "unresolved");
    const one = {
      ...relayHealth,
      attempts: [attempt("2026-12-03T10:50:00.000Z", "unresolved"), older],
    };
    expect(debugCaseRow(one, settings, NOW).retries.repairs).toBe(
      "1 of 3 repairs used this hour, 2 left, 2 in all",
    );
    const spent = {
      ...relayHealth,
      attempts: [
        attempt("2026-12-03T10:50:00.000Z", "unresolved"),
        attempt("2026-12-03T10:30:00.000Z", "unresolved"),
        attempt("2026-12-03T10:10:00.000Z", "unresolved"),
      ],
    };
    expect(debugCaseRow(spent, settings, NOW).retries.repairs).toBe(
      "All 3 repairs used this hour, more in 10 min",
    );
    const off = { ...settings, autonomy: { ...allOn, sidecars: false } };
    expect(debugCaseRow(one, off, NOW).retries.repairs).toBe(
      "Repairs switched off, 2 repairs tried",
    );
    expect(debugCaseRow(workflowFailed, settings, NOW).retries).toEqual({
      repairs: "No automatic repair exists",
      relay: "1 of 2 Relay briefs used, 1 left",
    });
    expect(debugCaseRow(signIn, settings, NOW).retries.relay).toBe(
      "Relay skipped, only you can do this",
    );
    expect(
      debugCaseRow(relayHealth, { ...settings, relayEscalation: false }, NOW).retries.relay,
    ).toBe("Relay escalation is off");
    expect(debugCaseRow(fixedByMaintenance, settings, NOW).retries).toEqual({
      repairs: "No repair was needed",
      relay: "Relay was not needed",
    });
    const repaired = { ...fixedByMaintenance, attempts: [older], relay: { briefs: 1 } };
    expect(debugCaseRow(repaired, settings, NOW).retries).toEqual({
      repairs: "1 repair tried",
      relay: "1 Relay brief used",
    });
  });

  it("lists waiting on you first, then in progress, then resolved, and filters by each", () => {
    const rows = debugCaseRows(
      { ...settings, open: [relayHealth, workflowFailed, signIn], history: [fixedByMaintenance] },
      NOW,
    );
    expect(rows.map((row) => row.item.title)).toEqual([
      "Providers signed in: Claude",
      "Workflow: Nightly",
      "Relay connection",
      "Stale temporary files",
    ]);
    expect(debugFilterCounts(rows)).toEqual({ all: 4, waiting: 1, active: 2, resolved: 1 });
    expect(filterDebugRows(rows, "all")).toHaveLength(4);
    expect(filterDebugRows(rows, "active").map((row) => row.item.id)).toEqual([
      workflowFailed.id,
      relayHealth.id,
    ]);
    expect(filterDebugRows(rows, "resolved").map((row) => row.open)).toEqual([false]);
  });

  it("tells the whole story of a case, oldest first", () => {
    const story: DebugCase = {
      ...relayHealth,
      symptoms: [
        {
          ...(relayHealth.symptoms[0] as DebugCase["symptoms"][number]),
          summary: "Still down.",
          observedAt: "2026-12-03T10:05:00.000Z",
        },
        ...relayHealth.symptoms,
      ],
      attempts: [attempt("2026-12-03T10:02:00.000Z", "unresolved")],
      relay: { briefs: 1, briefedAt: "2026-12-03T10:10:00.000Z" },
      question: {
        text: "Restart Code60.",
        reason: "relay_asked",
        askedAt: "2026-12-03T10:30:00.000Z",
      },
      state: "resolved",
      resolution: "person",
      resolvedAt: "2026-12-03T10:40:00.000Z",
    };
    expect(debugCaseTimeline(story).map((entry) => entry.text)).toEqual([
      "Detected by Health Check.",
      "Health Check: Warning. Relay is not responding.",
      "Repair started by Code60: Did not fix it. Recover Relay and sidecars: the problem is still there.",
      "Health Check: Warning. Still down.",
      "Handed to Relay (brief 1 of 2).",
      "Asked you. Relay asks: Restart Code60.",
      "Closed by a person.",
    ]);
    const unlabelled = { ...story, resolution: undefined };
    expect(debugCaseTimeline(unlabelled).at(-1)?.text).toBe("Resolved.");
  });

  it("offers actions only on open cases, disabled where they cannot run", () => {
    const ids = (actions: ReturnType<typeof debugCaseActions>) =>
      actions.map((action) => `${action.label}${action.disabled ? " (off)" : ""}`);
    const options = { now: NOW, busy: false, canNavigate: true };
    const row = (item: DebugCase, with_ = settings) => debugCaseRow(item, with_, NOW);
    expect(ids(debugCaseActions(row(relayHealth), settings, options))).toEqual([
      "Repair now",
      "Check again",
      "Ask Relay",
      "Close case",
    ]);
    const busy = { ...settings, repairing: [relayHealth.id] };
    expect(ids(debugCaseActions(row(relayHealth, busy), busy, options))[0]).toBe(
      "Repairing… (off)",
    );
    expect(ids(debugCaseActions(row(signIn), settings, options))).toEqual([
      "Check again",
      "Ask Relay (off)",
      "Open Providers",
      "Close case",
    ]);
    expect(ids(debugCaseActions(row(workflowFailed), settings, options))).toEqual([
      "Check again",
      "Ask Relay (off)",
      "Open Relay",
      "Close case",
    ]);
    expect(
      ids(
        debugCaseActions(row(workflowFailed), settings, {
          ...options,
          busy: true,
          canNavigate: false,
        }),
      ),
    ).toEqual(["Check again (off)", "Ask Relay (off)", "Close case (off)"]);
    expect(debugCaseActions(row(fixedByMaintenance), settings, options)).toEqual([]);
  });

  it("explains when a person can hand a case to Relay", () => {
    const on = { relayEscalation: true };
    expect(debugEscalateAvailability(relayHealth, on)).toEqual({ available: true });
    expect(debugEscalateAvailability(signIn, on)).toEqual({
      available: false,
      reason: "Relay cannot do this step for you.",
    });
    expect(debugEscalateAvailability(relayHealth, { relayEscalation: false })).toEqual({
      available: false,
      reason: "Turn on Relay escalation to hand this to Relay.",
    });
    expect(debugEscalateAvailability(workflowFailed, on)).toEqual({
      available: false,
      reason: "Relay already has this.",
    });
  });

  it("formats due times and row times", () => {
    expect(formatDebugDue("2026-12-03T12:30:00.000Z", NOW)).toBe("in 1 h 30 min");
    expect(formatDebugDue("2026-12-03T10:59:50.000Z", NOW)).toBe("due now");
    expect(formatDebugDue("not a date", NOW)).toBe("due now");
    expect(debugRowTime(undefined)).toBeUndefined();
    expect(debugRowTime("2026-12-03T11:00:00.000Z")).toMatch(/^December 3rd, 2026, /);
  });
});

describe("Debugger workflow loop rows", () => {
  const repairing: DebugLoop = {
    workflowId: "W1",
    name: "Ship it",
    task: "Fix tests",
    taskIndex: 1,
    taskCount: 3,
    phase: "worker",
    repairsUsed: 1,
    repairsAllowed: 2,
    retriesUsed: 0,
    retriesAllowed: 2,
    reason: "Two tests still fail.",
    since: "2026-12-03T10:50:00.000Z",
    updatedAt: "2026-12-03T10:55:00.000Z",
  };

  it("answers the five questions for a task the workflow is repairing", () => {
    const row = debugLoopRow(repairing);
    expect(row).toMatchObject({
      kind: "loop",
      id: "loop:W1",
      title: "Workflow: Ship it",
      open: true,
      bucket: "active",
    });
    expect(row.detected).toEqual({
      area: "Workflow",
      by: "the workflow engine",
      at: "2026-12-03T10:50:00.000Z",
      summary: "Two tests still fail.",
      detail: "Task 2 of 3: Fix tests. Latest reason: Two tests still fail.",
    });
    expect(row.escalation).toEqual({
      trail: ["worker"],
      current: "worker",
      note: "Not escalated while repairs or retries are left.",
    });
    expect(row.handled).toEqual({
      status: "working",
      text: "Not yet, the worker is on repair pass 1 of 2",
      at: "2026-12-03T10:50:00.000Z",
    });
    expect(row.scheduled).toEqual({
      text: "Verifier checks repair pass 1 of 2",
      detail: "If it rejects: repair pass 2 of 2.",
    });
    expect(row.retries).toEqual({
      repairs: "Repair 1 of 2, retry 0 of 2",
      relay: "1 repair and 2 retries left",
    });
  });

  it("follows the loop from repairs into fresh-session retries and their end", () => {
    const checking = debugLoopRow({ ...repairing, phase: "verifier", repairsUsed: 2 });
    expect(checking.escalation).toMatchObject({
      trail: ["worker", "verifier"],
      current: "verifier",
    });
    expect(checking.handled.text).toBe("Not yet, the verifier is checking repair pass 2 of 2");
    expect(checking.scheduled).toEqual({
      text: "Verifier's verdict",
      detail: "If it rejects: fresh-session retry 1 of 2.",
    });

    const retrying = debugLoopRow({ ...repairing, repairsUsed: 0, retriesUsed: 2, reason: null });
    expect(retrying.handled.text).toBe("Not yet, the worker is on fresh-session retry 2 of 2");
    expect(retrying.detected.summary).toBe("A task was sent back for another attempt.");
    expect(retrying.detected.detail).toBe("Task 2 of 3: Fix tests. No reason was given.");
    expect(retrying.scheduled.detail).toBe("If it rejects: repair pass 1 of 2.");
    expect(retrying.retries).toEqual({
      repairs: "Repair 0 of 2, retry 2 of 2",
      relay: "2 repairs and 0 retries left",
    });

    const last = debugLoopRow({ ...repairing, repairsUsed: 2, retriesUsed: 2 });
    expect(last.scheduled.detail).toBe(
      "If it rejects: the workflow fails and comes here as a problem.",
    );
  });

  it("lists loops in progress beside cases, and offers only the way to Workflows", () => {
    const rows = debugProblemRows(
      {
        ...settings,
        open: [relayHealth, signIn],
        history: [fixedByMaintenance],
        loops: [repairing],
      },
      NOW,
    );
    expect(rows.map((row) => row.title)).toEqual([
      "Providers signed in: Claude",
      "Workflow: Ship it",
      "Relay connection",
      "Stale temporary files",
    ]);
    expect(debugFilterCounts(rows)).toEqual({ all: 4, waiting: 1, active: 2, resolved: 1 });
    expect(filterDebugRows(rows, "active").map((row) => row.kind)).toEqual(["loop", "case"]);
    // A snapshot from before loops existed lists only its cases.
    const legacy = { ...settings, open: [relayHealth], history: [] } as unknown as DebugSnapshot;
    expect(debugProblemRows(legacy, NOW).map((row) => row.kind)).toEqual(["case"]);

    expect(debugLoopActions({ canNavigate: true })).toEqual([
      {
        id: "link",
        label: "Open Workflows",
        disabled: false,
        link: { kind: "page", id: "workflows", label: "Workflows" },
      },
    ]);
    expect(debugLoopActions({ canNavigate: false })).toEqual([]);
  });
});
