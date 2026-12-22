/**
 * Tool descriptions as one text per tool family, for the prompt catalog (EVAL-1.1.1). The
 * descriptions are model-facing instructions (what to record, when to cancel, what is not
 * approval), so a changed description must be visible to the eval records like any other prompt.
 *
 * `TOOL_KIND_PROMPTS` says which catalog entry holds each kind of MCP tool, and
 * `UNCATALOGUED_TOOL_KINDS` lists the kinds that have none yet. `test/tool-catalog.test.ts` fails
 * for a kind in neither list, so a new tool family cannot ship unnoticed, and for any entry in the
 * second list that has since been catalogued, so that list only shrinks.
 *
 * This file must not construct Zod schemas; `index.ts` enables jitless mode before it builds them.
 */

import { MCP_CHAT_STATE_TOOL_DEFINITIONS } from "./chat-state-tools.js";
import { MCP_MEMORY_TOOL_DEFINITIONS } from "./memory-tools.js";
import { MCP_SCHEDULE_TOOL_DEFINITIONS } from "./schedule-tools.js";
import { MCP_SPEC_TOOL_DEFINITIONS } from "./spec-tools.js";
import { MCP_WORKFLOW_TOOL_DEFINITIONS } from "./workflow-tools.js";
import { MCP_WORKSTREAM_TOOL_DEFINITIONS } from "./workstream-tools.js";

interface DescribedTool {
  name: string;
  description: string;
}

/** One tool per line, as `name: description`, the form every tool catalog entry shows. */
export function renderToolText(tools: readonly DescribedTool[]): string {
  return tools.map((tool) => `${tool.name}: ${tool.description}`).join("\n");
}

export const renderMemoryToolText = (): string => renderToolText(MCP_MEMORY_TOOL_DEFINITIONS);
export const renderSpecToolText = (): string => renderToolText(MCP_SPEC_TOOL_DEFINITIONS);
export const renderScheduleToolText = (): string => renderToolText(MCP_SCHEDULE_TOOL_DEFINITIONS);
export const renderStateToolText = (): string => renderToolText(MCP_CHAT_STATE_TOOL_DEFINITIONS);
export const renderWorkflowToolText = (): string => renderToolText(MCP_WORKFLOW_TOOL_DEFINITIONS);
export const renderWorkstreamToolText = (): string =>
  renderToolText(MCP_WORKSTREAM_TOOL_DEFINITIONS);

/**
 * The catalog entry that holds the descriptions of each kind of MCP tool. The `factory` kind is
 * catalogued by `factory-tools.ts` and Code Mode's two tools by `code-mode.ts`, which are not
 * `MCP_TOOL_DEFINITIONS` kinds of their own.
 */
export const TOOL_KIND_PROMPTS = {
  memory: "context.memory-tools",
  spec: "context.spec-tools",
  schedule: "context.schedule-tools",
  state: "context.state-tools",
  workflow: "context.workflow-tools",
  workstream: "context.workstream-tools",
  factory: "context.factory-tools",
  "spec-chat": "context.spec-chat-tools",
  comms: "context.comms-tools",
} as const;

/**
 * MCP tool kinds whose descriptions are not in the prompt catalog yet. This list MUST only
 * shrink: catalogue a kind (add it to `TOOL_KIND_PROMPTS`) and remove it here.
 */
export const UNCATALOGUED_TOOL_KINDS = [
  // Blocked by an import cycle: `mcp-tools.ts` (where the control tools are defined) is reached
  // from `browser.ts` through `index.ts`, so the prompt catalog cannot import it. Move
  // `parseValue` out of `index.ts`, or the control definitions out of `mcp-tools.ts`, first.
  "control",
  "browser",
  "codebase",
  "knowledge",
  "activity",
  "github",
  "incident",
  "table",
] as const;
