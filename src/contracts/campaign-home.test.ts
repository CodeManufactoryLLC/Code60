import { describe, expect, it } from "vitest";
import {
  CAMPAIGN_HOME_REFUSALS,
  CAMPAIGN_HOME_TOOL_NAME,
  MCP_CAMPAIGN_HOME_TOOL_DEFINITIONS,
  parseCampaignHomeArgs,
  parseCampaignHomeClaim,
} from "./campaign-home.js";
import { CAMPAIGN_TOOLS } from "./campaign-tools.js";
import { MCP_ROLES, MCP_TOOL_DEFINITIONS, mcpToolsForRole } from "./mcp-tools.js";
import { renderCampaignToolText } from "./tool-text.js";

const offered = (role: (typeof MCP_ROLES)[number]) =>
  mcpToolsForRole(role).some((tool) => tool.name === CAMPAIGN_HOME_TOOL_NAME);

describe("code60_open_campaign_home", () => {
  it("is offered to a campaign's Work Owner, assistants and side chats, and to no chat outside a campaign", () => {
    expect(MCP_ROLES.filter(offered)).toEqual(["campaign-assistant", "side-chat", "work-owner"]);
    for (const role of ["relay", "assistant", "project"] as const)
      expect(offered(role)).toBe(false);
  });

  it("has no input, so no call names a campaign or a chat", () => {
    for (const role of ["work-owner", "campaign-assistant"] as const) {
      const tool = mcpToolsForRole(role).find(({ name }) => name === CAMPAIGN_HOME_TOOL_NAME);
      expect(tool?.inputSchema).toEqual({
        type: "object",
        properties: {},
        required: [],
        additionalProperties: false,
      });
    }
    expect(() => parseCampaignHomeArgs(undefined)).not.toThrow();
    expect(() => parseCampaignHomeArgs({})).not.toThrow();
    for (const args of [{ campaign: "w" }, { chat: "run" }, { close: true }, [], "w", 1])
      expect(() => parseCampaignHomeArgs(args)).toThrow(CAMPAIGN_HOME_REFUSALS.input);
  });

  it("is one tool that only opens: it changes nothing Code60 keeps", () => {
    expect(MCP_CAMPAIGN_HOME_TOOL_DEFINITIONS).toHaveLength(1);
    const [tool] = MCP_CAMPAIGN_HOME_TOOL_DEFINITIONS;
    expect(tool).toMatchObject({ readOnly: true, destructive: false });
    // The campaigns plugin answers its own tools; this one is the host's.
    expect(CAMPAIGN_TOOLS as readonly string[]).not.toContain(CAMPAIGN_HOME_TOOL_NAME);
    expect(MCP_TOOL_DEFINITIONS.filter(({ name }) => name === CAMPAIGN_HOME_TOOL_NAME)).toEqual([
      tool,
    ]);
  });

  it("shows its description in the campaign tools' catalog entry, kept short", () => {
    const [tool] = MCP_CAMPAIGN_HOME_TOOL_DEFINITIONS;
    expect(tool?.description).toBe(
      "Opens the Campaign Home tab beside your chat, where the person sees this campaign's agents, tasks and pull requests. Returns only whether it opened, never what the tab shows.",
    );
    expect(renderCampaignToolText()).toContain(`${tool?.name}: ${tool?.description}`);
    // The whole listed tool, as a session's tool list carries it.
    expect(new TextEncoder().encode(JSON.stringify(tool)).length).toBeLessThanOrEqual(480);
  });

  it("takes a page's claim only as a request id and whether the tab was there", () => {
    const id = "6f1f7a0e-6a34-4a55-9d0c-3b1f5a2c9e10";
    expect(parseCampaignHomeClaim({ id, already: true })).toEqual({ id, already: true });
    for (const claim of [{ id }, { id: "x", already: false }, { id, already: false, chat: "c" }])
      expect(() => parseCampaignHomeClaim(claim)).toThrow("Invalid Campaign Home request");
  });
});
