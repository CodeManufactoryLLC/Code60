import { describe, expect, it } from "vitest";
import { DEBUG_LIMITS, DEBUG_STATE_FORMAT, parseDebugState } from "./debugger.js";
import { isFactoryTool } from "./factory-tools.js";
import { INCIDENT_TOOLS, isIncidentTool, parseIncidentArgs } from "./incidents.js";
import { MCP_TOOL_DEFINITIONS, mcpToolsForRole } from "./mcp-tools.js";
import {
  INCIDENT_BRIEF_TEMPLATE,
  incidentBriefWaitingSpecs,
  isIncidentBriefPrompt,
  RELAY_OPERATING_ADDENDUM,
  renderIncidentBrief,
} from "./prompts.js";
import { isRelaySpecChatTool } from "./spec-chat-tools.js";

const id = "3f2b8f0e-7a61-4a52-9d58-0d7a3d1f6c11";

describe("incident tools", () => {
  it("are offered to every orchestrator (SEC-1.3.8)", () => {
    const names = (role: Parameters<typeof mcpToolsForRole>[0]) =>
      mcpToolsForRole(role).map((tool) => tool.name);
    for (const tool of INCIDENT_TOOLS) {
      expect(names("relay")).toContain(tool);
      expect(names("assistant")).toContain(tool);
      expect(names("project")).toContain(tool);
    }
    // A Custom Assistant has exactly Relay's tools, except the Factory and Work Owner tools
    // (SEC-2.4.7).
    expect(names("assistant")).toEqual(
      names("relay").filter((name) => !isFactoryTool(name) && !isRelaySpecChatTool(name)),
    );
    // Only a project chat answers a decision of its spec's build.
    expect(names("project")).toContain("code60_decide_workflow");
    expect(names("relay")).not.toContain("code60_decide_workflow");
    expect(INCIDENT_TOOLS.every(isIncidentTool)).toBe(true);
    expect(MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "incident")).toHaveLength(
      INCIDENT_TOOLS.length,
    );
  });

  it("accept only an incident id and one bounded question (SEC-1.3.8)", () => {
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
      workflowQuestions: true,
      relayBriefs: [],
    });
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

  it("reads format 4 and validates the project in a Factory spec link", () => {
    const projectId = "01900000-0000-4000-8000-000000000001";
    const specId = "01900000-0000-4000-8000-000000000002";
    const at = "2026-12-14T10:00:00.000Z";
    const spec = {
      id: "01900000-0000-4000-8000-000000000003",
      signature: "0123456789abcdef",
      subject: { kind: "spec", id: specId },
      title: "Spec needs attention: Inbox alerts",
      trigger: "detector",
      state: "open",
      remedy: "guided",
      link: { kind: "spec", id: specId, projectId, label: "Open spec" },
      symptoms: [
        {
          source: "event",
          origin: "factory",
          code: "factory_attention",
          summary: "The Factory stopped on this spec and moved it to Needs attention.",
          observedAt: at,
        },
      ],
      openedAt: at,
      updatedAt: at,
    };
    const base = { revision: 3, lastHeartbeatRunId: null, relayEscalation: true, relayBriefs: [] };
    expect(parseDebugState({ ...base, format: 4, cases: [] })).toMatchObject({
      format: DEBUG_STATE_FORMAT,
      revision: 3,
    });
    expect(
      parseDebugState({
        ...base,
        workflowQuestions: true,
        format: DEBUG_STATE_FORMAT,
        cases: [spec],
      }).cases[0],
    ).toEqual(spec);
    // A spec link names its project; a page link cannot carry one.
    const { projectId: _project, ...unnamed } = spec.link;
    expect(() =>
      parseDebugState({
        ...base,
        workflowQuestions: true,
        format: DEBUG_STATE_FORMAT,
        cases: [{ ...spec, link: unnamed }],
      }),
    ).toThrow();
    expect(() =>
      parseDebugState({
        ...base,
        workflowQuestions: true,
        format: DEBUG_STATE_FORMAT,
        cases: [{ ...spec, link: { ...spec.link, kind: "page" } }],
      }),
    ).toThrow();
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

  it("reads formats 6 and 7 with a case for a Factory build waiting on a question", () => {
    const specId = "01900000-0000-4000-8000-000000000002";
    const at = "2026-12-16T10:00:00.000Z";
    const waiting = {
      id: "01900000-0000-4000-8000-000000000004",
      signature: "0123456789abcdef",
      subject: { kind: "spec", id: specId },
      title: "Spec waits for an answer: Inbox alerts",
      trigger: "detector",
      state: "open",
      remedy: "guided",
      link: {
        kind: "spec",
        id: specId,
        projectId: "01900000-0000-4000-8000-000000000001",
        label: "Open spec",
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
      openedAt: at,
      updatedAt: at,
    };
    const base = { revision: 1, lastHeartbeatRunId: null, relayEscalation: true, relayBriefs: [] };
    expect(DEBUG_STATE_FORMAT).toBe(8);
    expect(parseDebugState({ ...base, format: 6, cases: [waiting] }).cases[0]).toEqual(waiting);
    // Format 7 adds the owner chain as a reason and the time a person handed a case to Relay.
    const chained = {
      ...waiting,
      owner: "person",
      next: { action: "await_person", by: at },
      relay: { briefs: 1, briefedAt: at, handedAt: at },
      question: {
        text: "The spec's Work Owner and Relay did not settle this.",
        reason: "owner_chain",
        askedAt: at,
      },
    };
    expect(parseDebugState({ ...base, format: 7, cases: [chained] }).cases[0]).toEqual(chained);
    // A state saved before the owner chain still reads, with every earlier reason (REQ-2.3).
    const earlier = { ...chained, relay: { briefs: 1, briefedAt: at } };
    for (const reason of ["relay_budget", "relay_off", "relay_unavailable", "relay_daily_budget"])
      expect(
        parseDebugState({
          ...base,
          format: 6,
          cases: [{ ...earlier, question: { ...chained.question, reason } }],
        }).cases[0]?.question?.reason,
      ).toBe(reason);
    expect(() => parseDebugState({ ...base, format: 9, cases: [] })).toThrow(
      "A newer version of Code60 wrote Debugger state format 9.",
    );
  });

  it.each([2, 3, 4, 5, 6, 7])(
    "splits the shared switch in format %i without opting into reports",
    (format) => {
      for (const relayEscalation of [true, false]) {
        const old = {
          format,
          revision: 3,
          lastHeartbeatRunId: null,
          relayEscalation,
          relayBriefs: [],
          cases: [],
        };
        expect(parseDebugState(old)).toEqual({
          ...old,
          format: DEBUG_STATE_FORMAT,
          relayEscalation: false,
          workflowQuestions: relayEscalation,
        });
      }
    },
  );

  it("rejects an unknown format", () => {
    expect(() => parseDebugState({ format: 99, revision: 0, cases: [] })).toThrow();
  });
});

describe("incident brief prompts", () => {
  let next = 0;
  const randomUUID = () => `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`;
  const spec = { id: "00000000-0000-4000-8000-00000000a001", projectId: randomUUID() };
  const brief = (code: string, extra: object = { spec }) => ({
    id: randomUUID(),
    symptoms: [{ source: "event", code, summary: "Waits.", observedAt: "2026-12-16T00:00:00Z" }],
    ...extra,
  });

  it("marks only a rendered brief as an incident turn", () => {
    expect(isIncidentBriefPrompt(renderIncidentBrief([]))).toBe(true);
    expect(isIncidentBriefPrompt("Code60 incident brief.")).toBe(false);
    expect(isIncidentBriefPrompt(`Hello\n${renderIncidentBrief([])}`)).toBe(false);
  });

  it("reads the specs of factory_waiting cases only (SEC-1.3.9)", () => {
    expect(
      incidentBriefWaitingSpecs(
        renderIncidentBrief([
          brief("factory_waiting"),
          brief("spec_attention", { spec: { id: randomUUID(), projectId: randomUUID() } }),
          brief("factory_waiting", {}),
          brief("factory_waiting", { spec: { id: "../x", projectId: spec.projectId } }),
        ]),
      ),
    ).toEqual([spec]);
    expect(
      incidentBriefWaitingSpecs(JSON.stringify({ incidents: [brief("factory_waiting")] })),
    ).toEqual([]);
    const head = renderIncidentBrief([]).replace(/\{[\s\S]*$/, "");
    expect(incidentBriefWaitingSpecs(`${head}not json`)).toEqual([]);
    expect(incidentBriefWaitingSpecs(`${head}{"incidents": 1}`)).toEqual([]);
  });

  it("words the factory_waiting exception the same in the brief and Relay's addendum", () => {
    const sentence =
      "For a factory_waiting case, read the build with code60_factory_status and code60_read_workflow. Use code60_answer_workflow only when the workflow offers you that action, you have authority and the answer is clear. Otherwise send evidence or questions to its Work Owner with code60_send. Use code60_incident_ask when the person is needed.";
    expect(INCIDENT_BRIEF_TEMPLATE).toContain(sentence);
    expect(RELAY_OPERATING_ADDENDUM).toContain(sentence);
    expect(INCIDENT_BRIEF_TEMPLATE).toContain("start unrelated work");
    expect(RELAY_OPERATING_ADDENDUM).toContain("Do not dispatch workers, change plans");
  });
});
