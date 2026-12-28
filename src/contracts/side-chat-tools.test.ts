import { expect, it } from "vitest";
import { isAssistantTool } from "./assistant-tools.js";
import { isCampaignHomeTool } from "./campaign-home.js";
import { isCampaignRuleTool } from "./campaign-rules.js";
import { MCP_ROLES, mcpToolsForRole } from "./mcp-tools.js";
import { isScheduleTool, SCHEDULE_TOOLS } from "./schedule-tools.js";

const assistant = mcpToolsForRole("campaign-assistant");
const side = mcpToolsForRole("side-chat");

it("is a role of its own", () => {
  expect(MCP_ROLES).toContain("side-chat");
});

it("offers a side chat every campaign assistant tool except the schedule tools", () => {
  const names = (tools: readonly { name: string }[]) => tools.map(({ name }) => name);
  expect(names(side)).toEqual(names(assistant).filter((name) => !isScheduleTool(name)));
  for (const name of SCHEDULE_TOOLS) {
    expect(names(assistant)).toContain(name);
    expect(names(side)).not.toContain(name);
  }
});

it("offers it no tool a campaign assistant is not offered, each as the assistant gets it", () => {
  for (const tool of side) expect(assistant).toContainEqual(tool);
  expect(side.some(({ name }) => isAssistantTool(name))).toBe(false);
  expect(side.some(({ name }) => name === "code60_ask_person")).toBe(false);
});

it("keeps the campaign's rule tools, its Home tab, its tasks and its messages", () => {
  expect(side.some(({ name }) => isCampaignRuleTool(name))).toBe(true);
  expect(side.some(({ name }) => isCampaignHomeTool(name))).toBe(true);
  for (const name of ["code60_tasks", "code60_workspace", "code60_deliver", "code60_send"])
    expect(side.map((tool) => tool.name)).toContain(name);
  const dispatch = side.find(({ name }) => name === "code60_dispatch_agent");
  expect(dispatch?.inputSchema.required).toContain("campaignTask");
});
