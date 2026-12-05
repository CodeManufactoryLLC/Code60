import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DebugCase, DebugSnapshot } from "../bridge/index.js";
import {
  DebuggerView,
  type DebuggerViewProps,
  debugEscalateAvailability,
  debugMetricTiles,
  describeDebugAttempt,
  describeDebugSymptom,
  formatDebugMinutes,
} from "./debugger.js";

const openCase: DebugCase = {
  id: "00000000-0000-4000-8000-000000000001",
  signature: "0123456789abcdef",
  subject: { kind: "provider", id: "claude" },
  title: "Providers signed in: Claude",
  trigger: "detector",
  state: "open",
  remedy: "guided",
  howToFix: "Sign in to Claude again from Providers.",
  runbook: "KB-OPS-006",
  link: { kind: "page", id: "providers", label: "Open Providers" },
  symptoms: [
    {
      source: "health-check",
      checkId: "providers-authenticated",
      status: "error",
      summary: "Sign-in expired.",
      observedAt: "2026-12-03T10:00:00.000Z",
    },
  ],
  floor: true,
  owner: "person",
  next: { action: "await_person", by: "2026-12-03T10:15:00.000Z" },
  question: {
    text: "Only you can do this step. Sign in to Claude again from Providers.",
    reason: "floor",
    askedAt: "2026-12-03T10:00:00.000Z",
  },
  openedAt: "2026-12-03T10:00:00.000Z",
  updatedAt: "2026-12-03T10:00:00.000Z",
};

const fixedCase: DebugCase = {
  ...openCase,
  id: "00000000-0000-4000-8000-000000000002",
  subject: { kind: "relay" },
  title: "Relay reconnected",
  owner: undefined,
  next: undefined,
  question: undefined,
  floor: undefined,
  state: "resolved",
  resolution: "automatic",
  remedy: "automatic",
  symptoms: [
    {
      source: "heartbeat",
      actionId: "runtime-self-heal",
      code: "relay_reconnected",
      severity: "info",
      summary: "Relay reconnected.",
      observedAt: "2026-12-03T10:00:00.000Z",
    },
  ],
  resolvedAt: "2026-12-03T12:05:00.000Z",
};

const snapshot: DebugSnapshot = {
  revision: 3,
  diagnosing: false,
  lastDiagnosedAt: null,
  open: [openCase],
  history: [fixedCase],
  metrics: {
    windowDays: 7,
    open: 1,
    fixedAutomatically: 1,
    fixedByRelay: 0,
    clearedOnRecheck: 0,
    closedByPerson: 0,
    owners: { supervisor: 0, relay: 0, person: 1 },
    autonomousRate: 1,
    medianMinutesToResolve: 125,
  },
  storageWarning: null,
  autonomy: null,
  repairing: [],
  relayEscalation: true,
  relayReady: true,
  loops: [],
};

const relayCase: DebugCase = {
  ...openCase,
  id: "00000000-0000-4000-8000-000000000003",
  subject: { kind: "relay" },
  title: "Relay connection",
  remedy: "automatic",
  runbook: "KB-OPS-004",
  floor: undefined,
  question: undefined,
  owner: "supervisor",
  next: { action: "repair", by: "2026-12-03T10:02:00.000Z" },
  symptoms: [
    {
      source: "health-check",
      checkId: "relay-health",
      status: "warning",
      summary: "Low.",
      observedAt: "2026-12-03T10:00:00.000Z",
    },
  ],
};
const allOn = { runs: true, sidecars: true, disk: true, worktrees: true };

const noop = () => {};
const view = (overrides: Partial<DebuggerViewProps> = {}) =>
  renderToStaticMarkup(
    <DebuggerView
      snapshot={snapshot}
      loading={false}
      busy={false}
      failure={null}
      lastCheckedAt={null}
      onRefresh={noop}
      onDiagnose={noop}
      onRecheck={noop}
      onClose={noop}
      onRepair={noop}
      onAutonomy={noop}
      onEscalate={noop}
      onEscalation={noop}
      onNavigate={noop}
      {...overrides}
    />,
  );

describe("Debugger formatting", () => {
  it("formats durations in minutes, hours and days", () => {
    expect(formatDebugMinutes(null)).toBe("None yet");
    expect(formatDebugMinutes(-1)).toBe("None yet");
    expect(formatDebugMinutes(4.4)).toBe("4 min");
    expect(formatDebugMinutes(60)).toBe("1 h");
    expect(formatDebugMinutes(125)).toBe("2 h 5 min");
    expect(formatDebugMinutes(1440)).toBe("1 d");
    expect(formatDebugMinutes(1440 * 3 + 240)).toBe("3 d 4 h");
  });

  it("lists the measures in reading order with their windows", () => {
    expect(
      debugMetricTiles(snapshot.metrics).map(({ label, value }) => `${label}=${value}`),
    ).toEqual([
      "Open problems=1",
      "Waiting on you=1",
      "Fixed automatically, last 7 days=1",
      "Fixed by Relay, last 7 days=0",
      "Cleared on recheck, last 7 days=0",
      "Closed by a person, last 7 days=0",
      "Fixed without you=100%",
      "Median time to resolve=2 h 5 min",
    ]);
    expect(
      debugMetricTiles({ ...snapshot.metrics, autonomousRate: null }).find(
        (tile) => tile.id === "rate",
      )?.value,
    ).toBe("None yet");
  });

  it("describes repair attempts by who started them and how they ended", () => {
    const text = describeDebugAttempt({
      repairId: "heal-relay-and-sidecars",
      trigger: "person",
      startedAt: "2026-12-03T10:00:00.000Z",
      endedAt: "2026-12-03T10:01:00.000Z",
      outcome: "refused",
      summary: "Disabled by Heartbeat policy.",
    });
    expect(text).toMatch(
      /, Repair started by a person: Switched off\. Disabled by Heartbeat policy\.$/,
    );
    const attempt = {
      repairId: "heal-relay-and-sidecars" as const,
      startedAt: "2026-12-03T10:00:00.000Z",
      endedAt: "2026-12-03T10:01:00.000Z",
      outcome: "resolved" as const,
      summary: "Cleared.",
    };
    expect(describeDebugAttempt({ ...attempt, trigger: "relay" })).toContain(
      "started by Relay: Fixed.",
    );
    expect(describeDebugAttempt({ ...attempt, trigger: "automatic" })).toContain(
      "started by Code60: Fixed.",
    );
  });

  it("keeps the Relay hand-off rule and symptom wording available to the page", () => {
    expect(debugEscalateAvailability(relayCase, { relayEscalation: true })).toEqual({
      available: true,
    });
    expect(describeDebugSymptom(openCase.symptoms[0] as DebugCase["symptoms"][number])).toBe(
      "Health Check: Action needed. Sign-in expired.",
    );
    expect(describeDebugSymptom(fixedCase.symptoms[0] as DebugCase["symptoms"][number])).toBe(
      "Maintenance: Note. Relay reconnected.",
    );
    expect(
      describeDebugSymptom({
        source: "heartbeat",
        actionId: "disk-pressure-guard",
        code: "low_disk_warning",
        severity: "warning",
        summary: "Disk is low.",
        observedAt: "2026-12-03T10:00:00.000Z",
      }),
    ).toBe("Maintenance: Warning. Disk is low.");
    expect(
      describeDebugSymptom({
        source: "event",
        origin: "scheduler",
        code: "job_failed",
        summary: "The last run of this scheduled job failed.",
        observedAt: "2026-12-03T10:00:00.000Z",
      }),
    ).toBe("Reported when it failed. The last run of this scheduled job failed.");
  });
});

describe("DebuggerView", () => {
  it("answers the five questions for open and resolved cases in one table", () => {
    const html = view();
    expect(html).toContain(">Problems</h2>");
    for (const header of [
      "Detected problem",
      "Escalated to",
      "Handled",
      "Scheduled next",
      "Retries",
    ])
      expect(html).toContain(`>${header}<div`);
    // Both cases share one table, waiting on you first.
    expect(html.match(/<table/g)).toHaveLength(1);
    expect(html.indexOf("Providers signed in: Claude")).toBeLessThan(
      html.indexOf("Relay reconnected"),
    );
    expect(html).toContain("All (2)");
    expect(html).toContain("Waiting on you (1)");
    expect(html).toContain("In progress (0)");
    expect(html).toContain("Resolved (1)");
    // 1. Detected.
    expect(html).toContain("Agent provider. Detected by Health Check, ");
    // 2. Escalated to.
    expect(html).toContain('aria-current="step">You</li>');
    expect(html).toContain("Now with You. Only you can do this step.");
    expect(html).toContain("Nobody holds it now.");
    // 3. Handled, with the way to act one click away.
    expect(html).toContain("No, waiting on you");
    expect(html).toContain("Only you can do this step. Sign in to Claude again from Providers.");
    expect(html).toContain('aria-label="Open Providers for Providers signed in: Claude"');
    // A floor item was never Relay's, so the way out is the page that fixes it, not Relay.
    expect(html).not.toContain("Open Relay");
    expect(html).toContain("Yes, fixed by Code60");
    // 4. Scheduled.
    expect(html).toContain("Code60 checks whether it is fixed");
    expect(html).toContain("Nothing, it is resolved");
    // 5. Retries.
    expect(html).toContain("No automatic repair exists");
    expect(html).toContain("Relay skipped, only you can do this");
    // Row actions sit in one menu per open row.
    expect(html).toContain('aria-label="Actions for Providers signed in: Claude"');
    expect(html).not.toContain('aria-label="Actions for Relay reconnected"');
    // Details stay collapsed until asked for.
    expect(html).not.toContain("KB-OPS-006");
  });

  it("lists a workflow task that is repairing as an in-progress row with live counters", () => {
    const loop = {
      workflowId: "W1",
      name: "Ship it",
      task: "Fix tests",
      taskIndex: 0,
      taskCount: 2,
      phase: "worker" as const,
      repairsUsed: 1,
      repairsAllowed: 2,
      retriesUsed: 0,
      retriesAllowed: 2,
      reason: "Two tests still fail.",
      since: "2026-12-03T10:50:00.000Z",
      updatedAt: "2026-12-03T10:55:00.000Z",
    };
    const html = view({ snapshot: { ...snapshot, loops: [loop] } });
    expect(html).toContain("In progress (1)");
    expect(html).toContain("Workflow: Ship it");
    expect(html).toContain("Task 1 of 2: Fix tests. Latest reason: Two tests still fail.");
    expect(html).toContain('aria-current="step">Workflow worker</li>');
    expect(html).toContain("Not escalated while repairs or retries are left.");
    expect(html).toContain("Not yet, the worker is on repair pass 1 of 2");
    expect(html).toContain("Verifier checks repair pass 1 of 2");
    expect(html).toContain("If it rejects: repair pass 2 of 2.");
    expect(html).toContain("Repair 1 of 2, retry 0 of 2");
    expect(html).toContain('id="debugger-actions-loop-W1"');
    // Expanded, it says what happens if the loop runs out.
    const open = view({ snapshot: { ...snapshot, loops: [loop] }, focusCaseId: "loop:W1" });
    expect(open).toContain("comes back here as a failed workflow problem");
  });

  it("shows Relay's question with Relay one click away, and Relay's readiness", () => {
    const asked: DebugCase = {
      ...relayCase,
      owner: "person",
      next: { action: "await_person", by: "2026-12-03T10:30:00.000Z" },
      relay: { briefs: 2, briefedAt: "2026-12-03T10:10:00.000Z", note: "Restart Code60." },
      question: {
        text: "Restart Code60 to reconnect me.",
        reason: "relay_asked",
        askedAt: "2026-12-03T10:12:00.000Z",
      },
    };
    const html = view({
      snapshot: { ...snapshot, open: [asked], autonomy: allOn },
      focusCaseId: asked.id,
    });
    expect(html).toContain("Relay asks: Restart Code60 to reconnect me.");
    expect(html).toContain('aria-label="Open Relay for Relay connection"');
    expect(html).toContain("Handed to Relay (brief 2 of 2).");
    expect(html).toContain("2 of 2 Relay briefs used, 0 left");
    expect(html).toContain("Hand unrepaired problems to Relay");
    expect(html).toContain("Relay is ready.");

    const busy = view({
      snapshot: { ...snapshot, open: [asked], autonomy: allOn, relayReady: false },
    });
    expect(busy).toContain("Relay is busy, stopped or not connected right now.");
  });

  it("expands the case a Debug action focused, with its fix, runbook and timeline", () => {
    const html = view({ focusCaseId: openCase.id });
    expect(html).toContain("debugger-focus-row");
    expect(html).toContain("Sign in to Claude again from Providers.");
    expect(html).toContain(
      "MCP Connection, Authentication, and Troubleshooting Recovery (KB-OPS-006)",
    );
    expect(html).toContain('aria-label="What happened"');
    expect(html).toContain("Detected by Health Check.");
    expect(html).toContain("Health Check: Action needed. Sign-in expired.");
  });

  it("explains automatic cases instead of asking a person to act", () => {
    const automatic = { ...openCase, remedy: "automatic" as const, trigger: "person" as const };
    const html = view({
      snapshot: { ...snapshot, open: [automatic], history: [] },
      focusCaseId: automatic.id,
    });
    expect(html).toContain("Code60 repairs this automatically during Maintenance.");
    expect(html).toContain("Detected by You, from Health Check");
    expect(html).toContain("Resolved (0)");
  });

  it("shows repair budgets, attempts, and why a repair cannot run", () => {
    const tried = {
      ...relayCase,
      attempts: [
        {
          repairId: "heal-relay-and-sidecars" as const,
          trigger: "automatic" as const,
          startedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
          endedAt: new Date(Date.now() - 4 * 60_000).toISOString(),
          outcome: "unresolved" as const,
          summary: "Recover Relay and sidecars: the problem is still there.",
        },
      ],
    };
    const ready = view({
      snapshot: { ...snapshot, open: [tried], autonomy: allOn },
      focusCaseId: tried.id,
    });
    expect(ready).toContain("Not yet, the last repair did not fix it");
    expect(ready).toContain("Repair attempt 2 of 3");
    expect(ready).toContain("1 of 3 repairs used this hour, 2 left");
    expect(ready).toContain(
      "Repair: Recover Relay and sidecars. Repair now runs it and checks again.",
    );
    expect(ready).toContain(
      "Repair started by Code60: Did not fix it. Recover Relay and sidecars: the problem is still there.",
    );
    expect(ready).toContain("Automatic repairs");
    expect(ready).toContain("Remove clean worktrees");

    const off = view({
      snapshot: { ...snapshot, open: [tried], autonomy: { ...allOn, sidecars: false } },
      focusCaseId: tried.id,
    });
    expect(off).toContain("Turn on Restart sidecars to let Code60 repair this.");
    expect(off).toContain("Repairs switched off, 1 repair tried");

    const running = view({
      snapshot: { ...snapshot, open: [tried], autonomy: allOn, repairing: [tried.id] },
    });
    expect(running).toContain("Code60 is running a repair now");
    expect(running).toContain("Repair running now");
    expect(running).toContain("In progress (1)");
  });

  it("shows empty, loading, failure and storage states", () => {
    const quiet = { ...snapshot, open: [], history: [], storageWarning: "Disk is read-only." };
    expect(view({ snapshot: quiet })).toContain(
      "Nothing needs attention. Diagnose everything checks again now.",
    );
    expect(view({ snapshot: quiet })).not.toContain("Show problems");
    expect(view({ snapshot: quiet })).toContain("Could not save Debugger cases.");
    expect(view({ snapshot: null, loading: true })).toContain("Loading problems…");
    expect(view({ failure: { message: "Could not load the Debugger." } })).toContain(
      "Could not load the Debugger.",
    );
  });
});
