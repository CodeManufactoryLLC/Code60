import { z } from "zod";
import {
  DEBUG_LIMITS,
  type DebugDeepLink,
  type DebugEventCode,
  type DebugOwner,
  type DebugRepairId,
  type DebugSubjectKind,
} from "./debugger.js";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

/**
 * Relay's part of the escalation ladder (rung 3).
 * The Supervisor hands Relay a brief for each case it could not repair, and Relay acts on it
 * through these tools. They are offered to the built-in Relay only, never to Custom Assistants,
 * project chats or workers (`SEC-1.3.8`), and they can do nothing the repair catalog cannot.
 */
export const INCIDENT_TOOLS = [
  "code60_incident_list",
  "code60_incident_get",
  "code60_incident_probe",
  "code60_incident_repair",
  "code60_incident_ask",
  "code60_incident_close",
] as const;
export type IncidentTool = (typeof INCIDENT_TOOLS)[number];

export const isIncidentTool = (name: string): name is IncidentTool =>
  (INCIDENT_TOOLS as readonly string[]).includes(name);

const id = z.uuid();

const incidentSchemas = {
  code60_incident_list: z.strictObject({}),
  code60_incident_get: z.strictObject({ id }),
  code60_incident_probe: z.strictObject({ id }),
  code60_incident_repair: z.strictObject({ id }),
  code60_incident_ask: z.strictObject({
    id,
    question: z.string().trim().min(1).max(DEBUG_LIMITS.questionChars),
  }),
  code60_incident_close: z.strictObject({ id }),
};

export function parseIncidentArgs<T extends IncidentTool>(
  name: T,
  value: unknown,
): z.output<(typeof incidentSchemas)[T]> {
  const result = incidentSchemas[name].safeParse(value ?? {}, { jitless: true });
  if (!result.success) throw new Error("Invalid incident request");
  return result.data as z.output<(typeof incidentSchemas)[T]>;
}

/**
 * What Relay sees of one case: fixed codes, counts and the short summaries Health Check and
 * Maintenance already show in redacted reports. No paths, hostnames, addresses, logs or stderr.
 */
export interface IncidentBrief {
  id: string;
  title: string;
  subject: DebugSubjectKind;
  owner: DebugOwner;
  openedAt: string;
  /** Newest first. */
  symptoms: {
    source: "health-check" | "heartbeat" | "event";
    code: string;
    summary: string;
    observedAt: string;
  }[];
  /** What Code60 already tried, newest first. */
  attempts: { repair: DebugRepairId; outcome: string; endedAt: string }[];
  /** The catalog repair that fits, and whether it may run now. */
  repair: { id: DebugRepairId; label: string; available: boolean; reason?: string } | null;
  /** True when only a person can fix this (a sign-in or an install). */
  floor: boolean;
  /** How many more briefs Relay gets for this case before it goes to a person. */
  briefsLeft: number;
  /** The step a person would take, when Code60 knows one. */
  howToFix?: string;
  /** Where a person would go, as a page or settings label. */
  link?: string;
  question?: string;
  /**
   * The spec a spec case is about, by stored ids (`SEC-1.3.8`, amended 2026-12-16), so Relay can
   * find its build. Never a path or a title.
   */
  spec?: { id: string; projectId: string };
}

/** A tool result: the case after the call, and one fixed outcome code. */
export interface IncidentToolResult {
  outcome:
    | "ok"
    | "resolved"
    | "still_failing"
    | "retry_started"
    | "repair_unavailable"
    | "asked"
    | "not_found"
    | "not_open";
  incident?: IncidentBrief;
  incidents?: IncidentBrief[];
  detail?: string;
}

const idInput = {
  id: { type: "string", format: "uuid", description: "The incident id from the brief or list." },
};

export const MCP_INCIDENT_TOOL_DEFINITIONS = [
  {
    name: "code60_incident_list" as const,
    title: "List open incidents",
    description:
      "List Code60's open incidents: problems its own repairs have not cleared. Each has an owner (supervisor, relay or person), what was tried, and the repair that fits. Fixed codes and short summaries only.",
    properties: {},
    required: [] as string[],
    readOnly: true,
  },
  {
    name: "code60_incident_get" as const,
    title: "Read one incident",
    description: "Read one incident's current brief by id.",
    properties: idInput,
    required: ["id"],
    readOnly: true,
  },
  {
    name: "code60_incident_probe" as const,
    title: "Check an incident again",
    description:
      "Run the check that found this incident again. Read-only and passive: it never calls a provider. Returns resolved when the problem is gone.",
    properties: idInput,
    required: ["id"],
    readOnly: true,
  },
  {
    name: "code60_incident_repair" as const,
    title: "Repair an incident",
    description:
      "Run the one catalog repair that fits this incident, then check again. Only repairs Code60 already runs by itself are available, under the same switches and hourly budget; you cannot choose another action. Returns repair_unavailable with the reason when none may run, and retry_started when the repair started failed work again: its result arrives later, so do not wait for it.",
    properties: idInput,
    required: ["id"],
    readOnly: false,
  },
  {
    name: "code60_incident_ask" as const,
    title: "Ask the person",
    description:
      "Hand this incident to the person with one short question or instruction (300 characters at most), after you have checked and tried what you can. Say the same thing in your reply, with what you found and the one step you recommend. Do not include paths, secrets or log text.",
    properties: {
      ...idInput,
      question: { type: "string", minLength: 1, maxLength: DEBUG_LIMITS.questionChars },
    },
    required: ["id", "question"],
    readOnly: false,
  },
  {
    name: "code60_incident_close" as const,
    title: "Close a fixed incident",
    description:
      "Close an incident you fixed. Code60 runs its check first and closes it only when the check passes; otherwise it returns still_failing.",
    properties: idInput,
    required: ["id"],
    readOnly: false,
  },
].map((tool) => ({
  kind: "incident" as const,
  name: tool.name,
  title: tool.title,
  description: tool.description,
  inputSchema: {
    type: "object" as const,
    properties: tool.properties as Record<string, Record<string, unknown>>,
    required: tool.required,
    additionalProperties: false as const,
  },
  readOnly: tool.readOnly,
  destructive: false,
}));

/** One failure reported by the part of Code60 that failed, for the Supervisor to track. */
export interface IncidentEvent {
  /** Stable per subject and kind of failure, e.g. `job:<automation id>`. */
  key: string;
  subject: { kind: DebugSubjectKind; id?: string };
  code: DebugEventCode;
  title: string;
  summary: string;
  observedAt: string;
  howToFix?: string;
  link?: DebugDeepLink;
}
