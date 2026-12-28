import { z } from "zod";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

/**
 * The tool by which a campaign's agent opens the Campaign Home tab in the Chat Sidecar of its own
 * chat. The campaign and the chat always come from the session Code60 keeps, never from the call,
 * so the tool takes no input. It only asks the page to show a tab: it cannot close one, open any
 * other kind of tab, or read what a tab shows.
 */
export const CAMPAIGN_HOME_TOOL_NAME = "code60_open_campaign_home";
/** The one-tool server a campaign's subagents get, which have no other Code60 tool server. */
export const CAMPAIGN_HOME_SERVER_NAME = "code60-campaign";
export const isCampaignHomeTool = (name: string): boolean => name === CAMPAIGN_HOME_TOOL_NAME;

/** The orchestrator roles offered the tool. A campaign's subagents get it from their own server. */
export const CAMPAIGN_HOME_TOOL_ROLES: ReadonlySet<string> = new Set([
  "work-owner",
  "campaign-assistant",
  "side-chat",
]);

/** What the tool returns. None of them carries anything Campaign Home shows. */
export const CAMPAIGN_HOME_RESULTS = {
  opened: "Opened the Campaign Home tab beside this chat.",
  already: "The Campaign Home tab was already open beside this chat.",
  unshown: "The Campaign Home tab could not be shown: no Code60 window answered.",
} as const;

/** Why the tool refuses. A refusal changes no tab. */
export const CAMPAIGN_HOME_REFUSALS = {
  none: "Could not open Campaign Home. This chat belongs to no campaign.",
  archived: "Could not open Campaign Home. This campaign is archived.",
  input: "Could not open Campaign Home. This tool takes no input.",
} as const;

/**
 * One of the campaign tools as the prompt catalog and the tool list see it (kind `campaign`), but
 * not one of the campaigns plugin's own (`CAMPAIGN_TOOLS`): Code60's host answers it.
 */
export const MCP_CAMPAIGN_HOME_TOOL_DEFINITIONS = [
  {
    kind: "campaign" as const,
    name: CAMPAIGN_HOME_TOOL_NAME,
    title: "Open Campaign Home",
    description:
      "Opens the Campaign Home tab beside your chat, where the person sees this campaign's agents, tasks and pull requests. Returns only whether it opened, never what the tab shows.",
    inputSchema: {
      type: "object" as const,
      properties: {} as Record<string, Record<string, unknown>>,
      required: [] as string[],
      additionalProperties: false as const,
    },
    // It changes only what the page shows, never Code60's or an agent's state.
    readOnly: true,
    destructive: false,
  },
];

/** Refuses any input: nothing in a call may name a campaign or a chat. */
export function parseCampaignHomeArgs(value: unknown): void {
  const given = value ?? {};
  if (typeof given !== "object" || Array.isArray(given) || Object.keys(given).length > 0)
    throw new Error(CAMPAIGN_HOME_REFUSALS.input);
}

/** Whose chat it is, as Code60 knows it: the campaign's Work Owner, an assistant or a subagent. */
export type CampaignHomeChat =
  { kind: "owner" } | { kind: "assistant"; id: string } | { kind: "worker"; id: string };

/** An agent's open that waits for the page to take it. It is gone once taken or given up. */
export interface CampaignHomeRequest {
  id: string;
  campaign: string;
  chat: CampaignHomeChat;
}

const claimSchema = z.strictObject({
  id: z.uuid(),
  /** The chat had a Campaign Home tab before this request. */
  already: z.boolean(),
});
/** The page takes one request: it adds the tab only when Code60 answers that the request stands. */
export type CampaignHomeClaim = z.output<typeof claimSchema>;
export function parseCampaignHomeClaim(value: unknown): CampaignHomeClaim {
  const result = claimSchema.safeParse(value, { jitless: true });
  if (!result.success) throw new Error("Invalid Campaign Home request");
  return result.data;
}
