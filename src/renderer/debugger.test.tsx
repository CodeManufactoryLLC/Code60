import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DebugCase, DebugSnapshot } from "../bridge/index.js";
import {
  DebuggerView,
  type DebuggerViewProps,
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
  openedAt: "2026-12-03T10:00:00.000Z",
  updatedAt: "2026-12-03T10:00:00.000Z",
};

const fixedCase: DebugCase = {
  ...openCase,
  id: "00000000-0000-4000-8000-000000000002",
  subject: { kind: "relay" },
  title: "Relay reconnected",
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
    clearedOnRecheck: 0,
    closedByPerson: 0,
    autonomousRate: 1,
    medianMinutesToResolve: 125,
  },
  storageWarning: null,
  autonomy: null,
  repairing: [],
};

const relayCase: DebugCase = {
  ...openCase,
  id: "00000000-0000-4000-8000-000000000003",
  subject: { kind: "relay" },
  title: "Relay connection",
  remedy: "automatic",
  runbook: "KB-OPS-004",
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
      "Fixed automatically, last 7 days=1",
      "Cleared on recheck, last 7 days=0",
      "Closed by a person, last 7 days=0",
      "Fixed by Code60=100%",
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
    expect(text).toMatch(/, started by a person: Switched off\. Disabled by Heartbeat policy\.$/);
  });

  it("describes symptoms by where they came from", () => {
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
  });
});

describe("DebuggerView", () => {
  it("shows measures, open problems with their next step, and resolved history", () => {
    const html = view();
    expect(html).toContain("Open problems");
    expect(html).toContain("Providers signed in: Claude");
    expect(html).toContain("Agent provider");
    expect(html).toContain("Needs a person");
    expect(html).toContain("Check again");
    expect(html).toContain("Open Providers");
    expect(html).toContain("Close case");
    expect(html).toContain("Recently resolved");
    expect(html).toContain("Fixed automatically");
    expect(html).toContain("2 h 5 min");
    // Details stay collapsed until asked for.
    expect(html).not.toContain("Sign in to Claude again from Providers.");
  });

  it("expands the case a Debug action focused, with its fix, runbook and symptoms", () => {
    const html = view({ focusCaseId: openCase.id });
    expect(html).toContain("debugger-focus-row");
    expect(html).toContain("Sign in to Claude again from Providers.");
    expect(html).toContain(
      "MCP Connection, Authentication, and Troubleshooting Recovery (KB-OPS-006)",
    );
    expect(html).toContain("Health Check: Action needed. Sign-in expired.");
    expect(html).toContain("Code60&#x27;s checks");
  });

  it("explains automatic cases instead of asking a person to act", () => {
    const automatic = { ...openCase, remedy: "automatic" as const, trigger: "person" as const };
    const html = view({
      snapshot: { ...snapshot, open: [automatic], history: [] },
      focusCaseId: automatic.id,
    });
    expect(html).toContain("Code60 handles this");
    expect(html).toContain("Code60 repairs this automatically during Maintenance.");
    expect(html).toContain("by a person");
    expect(html).toContain("No resolved problems yet.");
    // No repair exists for a sign-in problem, so none is offered.
    expect(html).not.toContain("Repair now");
  });

  it("offers Repair now with what it runs, shows attempts, and explains when it cannot run", () => {
    const tried = {
      ...relayCase,
      attempts: [
        {
          repairId: "heal-relay-and-sidecars" as const,
          trigger: "automatic" as const,
          startedAt: "2026-12-03T10:01:00.000Z",
          endedAt: "2026-12-03T10:02:00.000Z",
          outcome: "unresolved" as const,
          summary: "Recover Relay and sidecars: the problem is still there.",
        },
      ],
    };
    const ready = view({
      snapshot: { ...snapshot, open: [tried], autonomy: allOn },
      focusCaseId: tried.id,
    });
    expect(ready).toContain('aria-label="Repair now: Relay connection"');
    expect(ready).toContain(
      "Repair: Recover Relay and sidecars. Repair now runs it and checks again.",
    );
    expect(ready).toContain(
      "Did not fix it. Recover Relay and sidecars: the problem is still there.",
    );
    expect(ready).toContain("Automatic repairs");
    expect(ready).toContain("Remove clean worktrees");

    const off = view({
      snapshot: { ...snapshot, open: [tried], autonomy: { ...allOn, sidecars: false } },
      focusCaseId: tried.id,
    });
    expect(off).toContain("Turn on Restart sidecars to let Code60 repair this.");
    expect(off).toMatch(/aria-label="Repair now: Relay connection"[^>]*disabled=""/);
    // With its repair switched off, the case needs a person.
    expect(off).toContain(">Needs a person</span>");

    const running = view({
      snapshot: { ...snapshot, open: [tried], autonomy: allOn, repairing: [tried.id] },
    });
    expect(running).toContain("Repairing…");
    expect(running).toContain("Repairing</");
  });

  it("shows empty, loading, failure and storage states", () => {
    const quiet = { ...snapshot, open: [], history: [], storageWarning: "Disk is read-only." };
    expect(view({ snapshot: quiet })).toContain(
      "Nothing needs attention. Diagnose everything checks again now.",
    );
    expect(view({ snapshot: quiet })).toContain("Could not save Debugger cases.");
    expect(view({ snapshot: null, loading: true })).toContain("Loading problems…");
    expect(view({ failure: { message: "Could not load the Debugger." } })).toContain(
      "Could not load the Debugger.",
    );
  });
});
