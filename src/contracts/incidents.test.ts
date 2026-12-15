import { describe, expect, it } from "vitest";
import { DEBUG_LIMITS, DEBUG_STATE_FORMAT, parseDebugState } from "./debugger.js";
import { INCIDENT_TOOLS, isIncidentTool, parseIncidentArgs } from "./incidents.js";
import { MCP_TOOL_DEFINITIONS, mcpToolsForRole } from "./mcp-tools.js";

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
    // A Custom Assistant has exactly Relay's tools.
    expect(names("assistant")).toEqual(names("relay"));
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
  it("migrates format 1 with Relay escalation on and no briefs spent", () => {
    const state = parseDebugState({
      format: 1,
      revision: 4,
      lastHeartbeatRunId: null,
      cases: [],
    });
    expect(state).toMatchObject({
      format: DEBUG_STATE_FORMAT,
      revision: 4,
      relayEscalation: true,
      relayBriefs: [],
    });
  });

  it("reads format 2 as it is, keeping its cases and its Relay settings", () => {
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

  it("reads format 3 as it is: it lacked only the repair that runs a job again", () => {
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

  it("rejects an unknown format", () => {
    expect(() => parseDebugState({ format: 99, revision: 0, cases: [] })).toThrow();
  });
});
