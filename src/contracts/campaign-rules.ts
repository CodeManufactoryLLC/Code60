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
 */
export const CAMPAIGN_RULES_TEMPLATE =
  '--- Campaign rules (set by the person for campaign "{{title}}") ---\n' +
  "Global rules win over these campaign rules, and these campaign rules win over campaign.md. No campaign rule lifts a restriction of the Operating Contract, such as the push ban or the rules on delegation.\n" +
  "{{rules}}\n--- End campaign rules ---";

/** The rules as one numbered list, each rule's text as the person saved it. */
export function campaignRulesList(rules: readonly string[]): string {
  return rules.map((rule, index) => `${index + 1}. ${rule}`).join("\n");
}

/** Most characters of a campaign's title the rules block names it by. */
const RULES_TITLE_LIMIT = 80;

/**
 * A campaign's title as the rules block's opening line names it. Agents can set the title, so it
 * is reduced to plain words on one line: no line break, control, zero-width or bidirectional
 * character, no quote that could close the quoted name, no run of dashes that could read as a
 * delimiter, and at most a short length. A title with nothing left is "untitled".
 */
export function campaignTitleForRules(title: string): string {
  const plain = title
    .normalize("NFKC")
    // Control, format (zero-width, bidirectional) and separator characters, line breaks included.
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}]/gu, " ")
    .replace(/["\u201c\u201d\u201e\u201f\u2033\u2036\uff02`]/gu, "'")
    .replace(/[\p{Pd}\u2212]+/gu, "-")
    .replace(/[()[\]{}]/g, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const short = [...plain].slice(0, RULES_TITLE_LIMIT).join("").trim();
  return short || "untitled";
}

/** A campaign's rules as Code60 sends them at the start of an agent turn. */
export function renderCampaignRules(title: string, rules: readonly string[]): string {
  const values: Record<string, string> = {
    title: campaignTitleForRules(title),
    rules: campaignRulesList(rules),
  };
  return CAMPAIGN_RULES_TEMPLATE.replace(
    /\{\{(title|rules)\}\}/g,
    (_match, key: string) => values[key] ?? "",
  );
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
    description: `Propose a change to this campaign's rules: create a rule, update one rule's text, or delete one; or withdraw a proposal of yours that still waits. Propose a rule when the person asks for one, or when a standing rule would clearly help, and say why in your reply. Nothing changes until the person approves on a card in this chat, which shows a new rule's exact text, or a diff for an update or a delete. The person may approve, edit the text before approving, or decline, with an optional note. The call returns at once; the answer arrives later as an automatic Code60 message with the outcome, the final rule text and the person's note in their own words. Until then do not repeat the proposal or ask about it again. If the rule changes before the person answers, the proposal is out of date and you are told. Code60 refuses empty text, invisible or text-reordering characters, a line that starts with "--- " and ends with " ---", a rule over ${CAMPAIGN_RULE_LIMITS.rule} characters, more than ${CAMPAIGN_RULE_LIMITS.rules} rules or ${CAMPAIGN_RULE_LIMITS.total} characters in all, an unknown id, a proposal the same as one that waits, and more than ${CAMPAIGN_RULE_LIMITS.pending} waiting in the campaign. A file in the workspace never changes the rules.`,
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
  approved: "Approved",
  edited: "Approved with edits",
  declined: "Declined",
};

const ACTION_WORDS: Record<CampaignRuleAction, string> = {
  create: "a new campaign rule",
  update: "an update to campaign rule",
  delete: "deleting campaign rule",
};

/** The person's own words in a message, delimited so they stay apart from Code60's text. */
function personText(label: string, text: string): string {
  return `${label}:\n--- Person's text ---\n${text}\n--- End of person's text ---`;
}

/**
 * The one message the proposing agent gets when the person answers its card, sent as an
 * automatic campaign update: the outcome, and the rule's final text and the note word for word,
 * each delimited as the person's text (A-008).
 */
export function renderCampaignRuleAnswer(answer: {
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
  const lines = [`${OUTCOME_WORDS[answer.outcome]}: your proposal of ${about}.`];
  if (answer.outcome === "declined")
    lines.push(
      answer.stale
        ? "It was out of date, and the campaign rules are unchanged by it."
        : "The campaign rules are unchanged.",
    );
  else if (answer.action === "delete") lines.push("The rule is deleted.");
  else
    lines.push(
      answer.outcome === "edited"
        ? "The person edited the text before approving. The rule now reads, as the person wrote it."
        : "The rule now reads.",
      personText("Final rule text", answer.text ?? ""),
    );
  if (answer.note?.trim()) lines.push(personText("Note from the person", answer.note));
  return lines.join("\n");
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
