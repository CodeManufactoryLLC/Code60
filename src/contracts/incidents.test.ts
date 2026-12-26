import { describe, expect, it } from "vitest";
import { isAssistantTool } from "./assistant-tools.js";
import { isRelayOnlyTool } from "./comms-tools.js";
import { DEBUG_LIMITS, DEBUG_STATE_FORMAT, parseDebugState } from "./debugger.js";
import { INCIDENT_TOOLS, isIncidentTool, parseIncidentArgs } from "./incidents.js";
import { MCP_TOOL_DEFINITIONS, mcpToolsForRole } from "./mcp-tools.js";
import {
  INCIDENT_BRIEF_TEMPLATE,
  isIncidentBriefPrompt,
  RELAY_OPERATING_ADDENDUM,
  renderIncidentBrief,
} from "./prompts.js";

const id = "3f2b8f0e-7a61-4a52-9d58-0d7a3d1f6c11";

describe("incident tools", () => {
  it("are offered to every orchestrator", () => {
    const names = (role: Parameters<typeof mcpToolsForRole>[0]) =>
      mcpToolsForRole(role).map((tool) => tool.name);
    for (const tool of INCIDENT_TOOLS) {
      expect(names("relay")).toContain(tool);
      expect(names("assistant")).toContain(tool);
      expect(names("project")).toContain(tool);
    }
    // A Custom Assistant has exactly Relay's tools, except the list of campaigns and the tools
    // that manage assistants.
    expect(names("assistant")).toEqual(
      names("relay").filter((name) => !isRelayOnlyTool(name) && !isAssistantTool(name)),
    );
    expect(INCIDENT_TOOLS.every(isIncidentTool)).toBe(true);
    expect(MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "incident")).toHaveLength(
      INCIDENT_TOOLS.length,
    );
  });

  it("accept only an incident id and one bounded question", () => {
    expect(parseIncidentArgs("code60_incident_list", undefined)).toEqual({});
    expect(parseIncidentArgs("code60_incident_repair", { id })).toEqual({ id });
    expect(parseIncidentArgs("code60_incident_ask", { id, question: "  Sign in?  " })).toEqual({
      id,
      question: "Sign in?",
    });
    for (const bad of [
      {},
      { id: "not-an-id" },
      { id, repair: "low-disk-guard" },
      { id, command: "rm -rf" },
    ])
      expect(() => parseIncidentArgs("code60_incident_repair", bad)).toThrow(
        "Invalid incident request",
      );
    expect(() =>
      parseIncidentArgs("code60_incident_ask", {
        id,
        question: "x".repeat(DEBUG_LIMITS.questionChars + 1),
      }),
    ).toThrow("Invalid incident request");
    expect(() => parseIncidentArgs("code60_incident_ask", { id, question: " " })).toThrow();
  });
});

describe("Debugger state format", () => {
  it("migrates format 1 with automatic reports off and no briefs spent", () => {
    const state = parseDebugState({
      format: 1,
      revision: 4,
      lastHeartbeatRunId: null,
      cases: [],
    });
    expect(state).toMatchObject({
      format: DEBUG_STATE_FORMAT,
      revision: 4,
      relayEscalation: false,
      relayBriefs: [],
    });
    expect(state).not.toHaveProperty("workflowQuestions");
  });

  it("keeps the format 2 turn history and disabled setting", () => {
    const state = parseDebugState({
      format: 2,
      revision: 7,
      lastHeartbeatRunId: null,
      relayEscalation: false,
      relayBriefs: ["2026-12-03T10:00:00.000Z"],
      cases: [],
    });
    expect(state).toMatchObject({
      format: DEBUG_STATE_FORMAT,
      revision: 7,
      relayEscalation: false,
      relayBriefs: ["2026-12-03T10:00:00.000Z"],
    });
  });

  it("keeps the format 3 revision", () => {
    const state = parseDebugState({
      format: 3,
      revision: 2,
      lastHeartbeatRunId: null,
      relayEscalation: true,
      relayBriefs: [],
      cases: [],
    });
    expect(state).toMatchObject({ format: DEBUG_STATE_FORMAT, revision: 2 });
  });

  it("keeps the format 5 turn history", () => {
    const state = parseDebugState({
      format: 5,
      revision: 6,
      lastHeartbeatRunId: null,
      relayEscalation: false,
      relayBriefs: ["2026-12-15T10:00:00.000Z"],
      cases: [],
    });
    expect(state).toMatchObject({
      format: DEBUG_STATE_FORMAT,
      revision: 6,
      relayEscalation: false,
      relayBriefs: ["2026-12-15T10:00:00.000Z"],
    });
  });

  const at = "2026-12-16T10:00:00.000Z";
  const job = {
    id: "01900000-0000-4000-8000-000000000010",
    signature: "0123456789abcdef",
    subject: { kind: "job", id: "job-1" },
    title: "Scheduled job: Checks",
    trigger: "detector",
    state: "open",
    remedy: "guided",
    link: { kind: "page", id: "automations", label: "Scheduled Jobs" },
    symptoms: [
      {
        source: "event",
        origin: "scheduler",
        code: "job_failed",
        summary: "The last run of this scheduled job failed.",
        observedAt: at,
      },
    ],
    openedAt: at,
    updatedAt: at,
  };
  const specId = "01900000-0000-4000-8000-000000000002";
  const spec = {
    ...job,
    id: "01900000-0000-4000-8000-000000000011",
    subject: { kind: "spec", id: specId },
    title: "Spec waits for an answer: Inbox alerts",
    link: {
      kind: "spec",
      id: specId,
      projectId: "01900000-0000-4000-8000-000000000001",
      label: "Open spec",
    },
    owner: "person",
    next: { action: "await_person", by: at },
    relay: { briefs: 1, briefedAt: at, handedAt: at },
    question: {
      text: "The spec's Work Owner and Relay did not settle this.",
      reason: "owner_chain",
      askedAt: at,
    },
    symptoms: [
      {
        source: "event",
        origin: "factory",
        code: "factory_waiting",
        summary: "The Factory's build of this spec waits for an answer.",
        observedAt: at,
      },
    ],
  };
  const requeued = {
    ...spec,
    id: "01900000-0000-4000-8000-000000000012",
    state: "resolved",
    resolution: "cleared",
    resolvedAt: at,
    symptoms: [{ ...spec.symptoms[0], code: "factory_attention" }],
    attempts: [
      {
        repairId: "requeue-spec",
        trigger: "relay",
        startedAt: at,
        endedAt: at,
        outcome: "started",
        summary: "Queued the spec again.",
      },
    ],
  };
  const workflow = {
    ...job,
    id: "01900000-0000-4000-8000-000000000013",
    subject: { kind: "workflow", id: specId },
    link: { kind: "page", id: "workflows", label: "Workflows" },
    floor: true,
    symptoms: [{ ...job.symptoms[0], origin: `workflow:${specId}`, code: "workflow_sign_in" }],
  };
  const base = { revision: 3, lastHeartbeatRunId: null, relayEscalation: true, relayBriefs: [at] };

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    "drops the workflow and spec cases of format %i and keeps every other case",
    (format) => {
      const state = parseDebugState({
        ...base,
        ...(format === 8 ? { workflowQuestions: true } : {}),
        format,
        cases: [workflow, job, spec, requeued],
      });
      expect(state).toEqual({
        ...base,
        format: DEBUG_STATE_FORMAT,
        // Only format 8 asked for consent to reports on its own.
        relayEscalation: format === 8,
        cases: [job],
      });
      // What was read is a state of the current format.
      expect(parseDebugState(state)).toEqual(state);
    },
  );

  it.each(["relay_budget", "relay_off", "relay_unavailable", "relay_daily_budget", "owner_chain"])(
    "reads a kept case an earlier version left with the person for %s",
    (reason) => {
      const asked = {
        ...job,
        owner: "person",
        next: { action: "await_person", by: at },
        relay: { briefs: 1, briefedAt: at },
        question: { text: "Open Scheduled Jobs.", reason, askedAt: at },
      };
      expect(
        parseDebugState({ ...base, workflowQuestions: false, format: 8, cases: [asked] }).cases,
      ).toEqual([asked]);
    },
  );

  it("refuses removed cases, their settings and spec links in the current format", () => {
    expect(DEBUG_STATE_FORMAT).toBe(9);
    const current = { ...base, format: DEBUG_STATE_FORMAT };
    expect(parseDebugState({ ...current, cases: [job] }).cases).toEqual([job]);
    for (const bad of [
      { ...current, cases: [spec] },
      { ...current, cases: [workflow] },
      { ...current, cases: [{ ...job, link: spec.link }] },
      { ...current, cases: [], workflowQuestions: true },
    ])
      expect(() => parseDebugState(bad)).toThrow();
    expect(() => parseDebugState({ ...base, format: 10, cases: [] })).toThrow(
      "A newer version of Code60 wrote Debugger state format 10.",
    );
  });

  it.each([2, 3, 4, 5, 6, 7])(
    "reads the shared switch of format %i without opting into reports",
    (format) => {
      for (const relayEscalation of [true, false])
        expect(
          parseDebugState({ ...base, format, relayEscalation, cases: [] }).relayEscalation,
        ).toBe(false);
    },
  );

  it("rejects an unknown format", () => {
    expect(() => parseDebugState({ format: 99, revision: 0, cases: [] })).toThrow();
  });
});

describe("incident brief prompts", () => {
  it("marks only a rendered brief as an incident turn", () => {
    expect(isIncidentBriefPrompt(renderIncidentBrief([]))).toBe(true);
    expect(isIncidentBriefPrompt("Code60 incident brief.")).toBe(false);
    expect(isIncidentBriefPrompt(`Hello\n${renderIncidentBrief([])}`)).toBe(false);
  });

  it("limits a brief to incident work in the brief and in Relay's addendum", () => {
    expect(INCIDENT_BRIEF_TEMPLATE).toContain(
      "Do not dispatch workers, change settings or start unrelated work for this brief.",
    );
    expect(RELAY_OPERATING_ADDENDUM).toContain(
      "Do not dispatch workers or resume other work because of a brief.",
    );
    for (const text of [INCIDENT_BRIEF_TEMPLATE, RELAY_OPERATING_ADDENDUM])
      expect(text).not.toMatch(/factory|workflow/i);
  });
});
