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

import { MCP_ASSISTANT_TOOL_DEFINITIONS } from "./assistant-tools.js";
import { MCP_CAMPAIGN_RULE_TOOL_DEFINITIONS } from "./campaign-rules.js";
import { MCP_CAMPAIGN_TOOL_DEFINITIONS } from "./campaign-tools.js";
import { MCP_CHAT_STATE_TOOL_DEFINITIONS } from "./chat-state-tools.js";
import { MCP_KNOWLEDGE_TOOL_DEFINITIONS } from "./knowledge.js";
import { MCP_MEMORY_TOOL_DEFINITIONS } from "./memory-tools.js";
import { MCP_OPTION_CARD_TOOL_DEFINITIONS } from "./option-cards.js";
import { MCP_SCHEDULE_TOOL_DEFINITIONS } from "./schedule-tools.js";

interface DescribedTool {
  name: string;
  description: string;
}

/** One tool per line, as `name: description`, the form every tool catalog entry shows. */
export function renderToolText(tools: readonly DescribedTool[]): string {
  return tools.map((tool) => `${tool.name}: ${tool.description}`).join("\n");
}

export const renderMemoryToolText = (): string => renderToolText(MCP_MEMORY_TOOL_DEFINITIONS);
export const renderScheduleToolText = (): string => renderToolText(MCP_SCHEDULE_TOOL_DEFINITIONS);
export const renderStateToolText = (): string => renderToolText(MCP_CHAT_STATE_TOOL_DEFINITIONS);
export const renderOptionCardToolText = (): string =>
  renderToolText(MCP_OPTION_CARD_TOOL_DEFINITIONS);
export const renderCampaignToolText = (): string => renderToolText(MCP_CAMPAIGN_TOOL_DEFINITIONS);
export const renderAssistantToolText = (): string => renderToolText(MCP_ASSISTANT_TOOL_DEFINITIONS);
export const renderCampaignRuleToolText = (): string =>
  renderToolText(MCP_CAMPAIGN_RULE_TOOL_DEFINITIONS);
export const renderKnowledgeToolText = (): string => renderToolText(MCP_KNOWLEDGE_TOOL_DEFINITIONS);

/**
 * The catalog entry that holds the descriptions of each kind of MCP tool. Code
 * Mode's two tools are catalogued by `code-mode.ts`; they are not an `MCP_TOOL_DEFINITIONS` kind.
 */
export const TOOL_KIND_PROMPTS = {
  memory: "context.memory-tools",
  schedule: "context.schedule-tools",
  state: "context.state-tools",
  options: "context.option-tools",
  campaign: "context.campaign-tools",
  comms: "context.comms-tools",
  assistants: "context.assistant-tools",
  "campaign-rules": "context.campaign-rule-tools",
  knowledge: "context.knowledge-tools",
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
  "activity",
  "github",
  "incident",
  "table",
] as const;
