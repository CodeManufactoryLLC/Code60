import { randomUUID } from "node:crypto";
import type { AgentSpec, Agents } from "../agents/index.js";
import {
  codebaseSearchToolsForRole,
  parseValue,
  renderWorkflowDraftPrompt,
  type WorkflowDraftReply,
  workflowDraftReplySchema,
} from "../contracts/index.js";
import { oneShot, type SessionResourceFactory, sessionResourceAgents } from "./kernel/index.js";

/** The read-only search tools a draft may call, when its session was given them. */
const READ_TOOLS: ReadonlySet<string> = new Set(
  codebaseSearchToolsForRole("bound").map((tool) => tool.name),
);

/**
 * Drafting only: no run records or workflow authority. The one tool it may call is the bound,
 * read-only codebase search of the chosen repository, when `agents` gives its session that
 * server; every other permission request is denied.
 */
export async function draftWorkflow(
  agents: Agents,
  spec: AgentSpec,
  input: string,
  signal: AbortSignal,
  /** The read-only codebase search of the chosen repository, when one was chosen. */
  search?: SessionResourceFactory,
): Promise<WorkflowDraftReply> {
  if (input.length > 160_000) throw new Error("Draft context exceeds its limit");
  const drafting = search
    ? sessionResourceAgents(agents, search, randomUUID(), 120_000, {
        idle: () => true,
        canRestore: () => false,
        reconnect: async () => {},
      })
    : agents;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(new Error("Workflow drafting timed out")), 120_000);
  const combined = AbortSignal.any([signal, abort.signal]);
  try {
    const { stopReason, text } = await oneShot(
      drafting,
      { ...spec, mcpServers: [] },
      renderWorkflowDraftPrompt(input),
      combined,
      {
        promptId: "utility.workflow-draft",
        allow: (request) => !!request.mcp?.tool && READ_TOOLS.has(request.mcp.tool),
        helperKind: "workflow-draft",
        outputLimit: 160_000,
        onOverflow: () => abort.abort(new Error("Workflow draft exceeds its limit")),
        exitError: () => new Error("Drafting provider exited"),
      },
    );
    if (stopReason !== "end_turn") throw new Error("Drafting did not finish");
    try {
      return parseValue(
        workflowDraftReplySchema,
        JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, "")),
      );
    } catch {
      throw new Error(
        "Provider returned an invalid workflow draft. Existing fields were preserved.",
      );
    }
  } finally {
    clearTimeout(timer);
  }
}
