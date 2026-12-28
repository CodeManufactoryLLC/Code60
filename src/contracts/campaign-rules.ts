import { renderDecisionAnswer } from "./decisions.js";
import { GLOBAL_RULES_LIMIT } from "./prompts.js";

/**
 * Campaign rules: one campaign's ordered list of rules, sent at the start of every turn of that
 * campaign's agents only. The person writes them on the Rules card of the campaign's Home, or
 * approves an agent's proposal on a card in that agent's chat. No agent writes them directly.
 *
 * This file must not construct Zod schemas (see `tool-text.ts`).
 */
export const CAMPAIGN_RULE_TOOLS = [
  "code60_campaign_rules",
  "code60_propose_campaign_rule",
] as const;
export type CampaignRuleTool = (typeof CAMPAIGN_RULE_TOOLS)[number];

export const isCampaignRuleTool = (name: string): name is CampaignRuleTool =>
  (CAMPAIGN_RULE_TOOLS as readonly string[]).includes(name);

/** The roles that are offered the rule tools: the agents that have a chat with the person. */
export const CAMPAIGN_RULE_TOOL_ROLES: ReadonlySet<string> = new Set([
  "work-owner",
  "campaign-assistant",
  "side-chat",
]);

export const CAMPAIGN_RULE_LIMITS = {
  /** Characters in one rule. */
  rule: 1_000,
  /** Rules in one campaign. */
  rules: 50,
  /** Characters in all the rules as they are sent: the global rules limit. */
  total: GLOBAL_RULES_LIMIT,
  /** Characters in the person's note on a card. */
  note: 2_000,
  /** Proposals waiting for the person in one campaign. */
  pending: 10,
} as const;

/**
 * Delimiters around a campaign's rules (context.campaign-rules). The rules are the person's own
 * words, inserted as they are; the delimiters name where they come from and what wins over them.
 * The header is fixed: no text an agent can set, such as the campaign's title, goes inside it.
 */
export const CAMPAIGN_RULES_TEMPLATE =
  "--- Campaign rules (set by the person for this campaign) ---\n" +
  "Global rules win over these campaign rules, and these campaign rules win over campaign.md. No campaign rule lifts a restriction of the Operating Contract, such as the push ban or the rules on delegation.\n" +
  "{{rules}}\n--- End campaign rules ---";

/** The rules as one numbered list, each rule's text as the person saved it. */
export function campaignRulesList(rules: readonly string[]): string {
  return rules.map((rule, index) => `${index + 1}. ${rule}`).join("\n");
}

/**
 * A campaign's rules as Code60 sends them at the start of an agent turn, each rule numbered by
 * its place on the Rules card. Plain texts are numbered from 1; a rule left out leaves a gap.
 */
export function renderCampaignRules(
  rules: readonly string[] | readonly { number: number; text: string }[],
): string {
  const list = rules
    .map((rule, index) =>
      typeof rule === "string" ? `${index + 1}. ${rule}` : `${rule.number}. ${rule.text}`,
    )
    .join("\n");
  return CAMPAIGN_RULES_TEMPLATE.replace("{{rules}}", () => list);
}

const ruleId = {
  type: "string",
  minLength: 1,
  maxLength: 64,
  description: "The rule's id, as code60_campaign_rules returns it.",
} as const;

export const MCP_CAMPAIGN_RULE_TOOL_DEFINITIONS = [
  {
    kind: "campaign-rules" as const,
    name: "code60_campaign_rules" as const,
    title: "Campaign rules",
    description:
      "List this campaign's rules, in order, each with its id: the person's standing instructions that Code60 sends at the start of every turn of this campaign's agents. Also lists your own proposals that wait for the person, by id and action. Changes nothing.",
    inputSchema: {
      type: "object" as const,
      properties: {},
      additionalProperties: false as const,
    },
    readOnly: true,
    destructive: false,
  },
  {
    kind: "campaign-rules" as const,
    name: "code60_propose_campaign_rule" as const,
    title: "Propose a campaign rule",
    description: `Propose a change to this campaign's rules: create a rule, update one rule's text, or delete one; or withdraw a proposal of yours that still waits. Propose a rule when the person asks for one, or when a standing rule would clearly help, and say why in your reply. Nothing changes until the person approves on a card in this chat, which shows a new rule's exact text, or a diff for an update or a delete. The person may approve, edit the text before approving, or decline, with an optional note. The call returns at once with a proposalId; the answer arrives later as a message headed Answer on a card that names that proposalId, with the outcome, the rule as saved, and the person's edits and note in their own words. Until then do not repeat the proposal or ask about it again. If the rule changes before the person answers, the proposal is out of date and you are told. Code60 refuses empty text, invisible or text-reordering characters, a line that starts with "--- " and ends with " ---", a rule over ${CAMPAIGN_RULE_LIMITS.rule} characters, more than ${CAMPAIGN_RULE_LIMITS.rules} rules or ${CAMPAIGN_RULE_LIMITS.total} characters in all, an unknown id, a proposal the same as one that waits, and more than ${CAMPAIGN_RULE_LIMITS.pending} waiting in the campaign. A file in the workspace never changes the rules.`,
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["create", "update", "delete", "withdraw"] },
        rule: { ...ruleId, description: `${ruleId.description} Required to update or delete.` },
        text: {
          type: "string",
          minLength: 1,
          maxLength: CAMPAIGN_RULE_LIMITS.rule,
          description:
            "The rule's whole new text, in the person's words where they gave them. Required to create or update.",
        },
        proposal: {
          type: "string",
          minLength: 1,
          maxLength: 64,
          description:
            "Withdraw only: the id of your proposal that still waits, as this tool or code60_campaign_rules returned it.",
        },
      },
      required: ["action"],
      additionalProperties: false as const,
    },
    readOnly: false,
    destructive: false,
  },
];

/** What a proposal asks for. */
export type CampaignRuleAction = "create" | "update" | "delete";

/** The person's answer to a rule card. */
export type CampaignRuleOutcome = "approved" | "edited" | "declined";

const OUTCOME_WORDS: Record<CampaignRuleOutcome, string> = {
  approved: "Approved, as the card showed it.",
  edited: "Approved, with the person's own edits to the text.",
  declined: "Declined.",
};

const ACTION_WORDS: Record<CampaignRuleAction, string> = {
  create: "a new campaign rule",
  update: "an update to campaign rule",
  delete: "deleting campaign rule",
};

/**
 * The one message the proposing agent gets when the person answers its card (A-008): the answer
 * on the proposal it names by id. Only what the person typed is marked as their own words: their
 * edited text and their note. Text they approved unchanged is the agent's wording, and Code60
 * reports it as such.
 */
export function renderCampaignRuleAnswer(answer: {
  /** The proposal's id, as the agent got it when it proposed. */
  id: string;
  action: CampaignRuleAction;
  ruleId?: string | undefined;
  outcome: CampaignRuleOutcome;
  /** The rule as it now stands: the approved text, or for a decline the text the card showed. */
  text?: string | undefined;
  note?: string | undefined;
  /** The card was out of date when the person declined it. */
  stale?: boolean | undefined;
}): string {
  const about = `${ACTION_WORDS[answer.action]}${answer.ruleId ? ` ${answer.ruleId}` : ""}`;
  const words: { label: string; text: string }[] = [];
  const reports: string[] = [];
  if (answer.outcome === "declined")
    reports.push(
      answer.stale
        ? "The proposal was out of date, and the campaign rules are unchanged by it."
        : "The campaign rules are unchanged.",
    );
  else if (answer.action === "delete") reports.push("The rule is deleted.");
  else if (answer.outcome === "edited") {
    words.push({ label: "The rule as the person edited it", text: answer.text ?? "" });
    reports.push("The rule is saved as the person edited it.");
  } else
    reports.push(
      `The rule is saved in the wording you proposed, which the person approved unchanged:\n${answer.text ?? ""}`,
    );
  if (answer.note?.trim()) words.push({ label: "Note from the person", text: answer.note });
  return renderDecisionAnswer({
    id: answer.id,
    subject: `your proposal of ${about}`,
    answer: [`Answer: ${OUTCOME_WORDS[answer.outcome]}`],
    words,
    reports,
  });
}

/** What the proposing agent is told when its proposal goes out of date (A-009). */
export function renderCampaignRuleStale(proposal: {
  id: string;
  action: CampaignRuleAction;
  ruleId?: string | undefined;
  reason: "changed" | "deleted";
}): string {
  return `Your campaign rule proposal ${proposal.id} (${proposal.action} rule ${proposal.ruleId ?? ""}) is out of date: the rule ${proposal.reason === "deleted" ? "was deleted" : "changed"} before the person answered, so it cannot be approved. Read the rules again with code60_campaign_rules before you propose another change.`;
}
