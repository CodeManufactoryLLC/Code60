import { randomBytes, randomUUID } from "node:crypto";
import {
  CAMPAIGN_RULE_LIMITS,
  type CampaignRule,
  type CampaignRuleAction,
  type CampaignRuleChange,
  type CampaignRuleOutcome,
  type CampaignRuleProposal,
  campaignRulesList,
  type RuleEdit,
  renderCampaignRuleAnswer,
  renderCampaignRuleStale,
} from "../../../bridge/index.js";
import type { PluginStore } from "../store.js";

/**
 * A campaign's rules, their history and the proposals that wait for the person. Every change to
 * the rules goes through `apply`, which only the person's own save and their answer to a card
 * reach: an agent can only add a proposal (INV-001, INV-002).
 */
export const RULE_TABLES =
  "CREATE TABLE IF NOT EXISTS code60_campaign_rules (" +
  "id TEXT NOT NULL, campaign_id TEXT NOT NULL, position INTEGER NOT NULL, text TEXT NOT NULL, " +
  "updated_at TEXT NOT NULL, PRIMARY KEY (campaign_id, id));" +
  "CREATE TABLE IF NOT EXISTS code60_campaign_rule_changes (" +
  "id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL, at TEXT NOT NULL, action TEXT NOT NULL, " +
  "rule_id TEXT NOT NULL, source TEXT NOT NULL, agent TEXT, before_text TEXT, after_text TEXT);" +
  "CREATE TABLE IF NOT EXISTS code60_campaign_rule_proposals (" +
  "id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL, action TEXT NOT NULL, rule_id TEXT, " +
  "text TEXT, current_text TEXT, state TEXT NOT NULL, stale_reason TEXT, agent TEXT NOT NULL, " +
  "assistant_id TEXT, created_at TEXT NOT NULL)";

/** The tables whose rows belong to one campaign, removed with it (A-015). */
export const RULE_ROW_TABLES = [
  "code60_campaign_rules",
  "code60_campaign_rule_changes",
  "code60_campaign_rule_proposals",
] as const;

/** The agent that proposes, as Code60 knows it from the session. */
export interface RuleProposer {
  /** The name the person knows it by: "Work Owner", or the assistant's name. */
  agent: string;
  /** The assistant; absent for the Work Owner. */
  assistantId?: string | undefined;
}

/** A message one proposing agent gets: absent `assistantId` for the Work Owner. */
export interface RuleMessage {
  text: string;
  assistantId?: string | undefined;
}

const readRule = (row: Record<string, unknown>): CampaignRule => ({
  id: String(row.id),
  text: String(row.text),
  updatedAt: String(row.updated_at),
});
const optional = <K extends string>(key: K, value: unknown): { [P in K]?: string } =>
  (value === null || value === undefined ? {} : { [key]: String(value) }) as { [P in K]?: string };
const readChange = (row: Record<string, unknown>): CampaignRuleChange => ({
  id: String(row.id),
  at: String(row.at),
  action: String(row.action) as CampaignRuleAction,
  ruleId: String(row.rule_id),
  source: String(row.source) as CampaignRuleChange["source"],
  ...optional("agent", row.agent),
  ...optional("before", row.before_text),
  ...optional("after", row.after_text),
});
const readProposal = (row: Record<string, unknown>): CampaignRuleProposal => ({
  id: String(row.id),
  action: String(row.action) as CampaignRuleAction,
  ...optional("ruleId", row.rule_id),
  ...optional("text", row.text),
  ...optional("current", row.current_text),
  state: String(row.state) as CampaignRuleProposal["state"],
  ...(row.stale_reason === null
    ? {}
    : { staleReason: String(row.stale_reason) as "changed" | "deleted" }),
  agent: String(row.agent),
  chat:
    row.assistant_id === null
      ? { kind: "owner" }
      : { kind: "assistant", id: String(row.assistant_id) },
  createdAt: String(row.created_at),
});

/** Why a rule's text is refused, or undefined (A-002). */
export function ruleTextProblem(text: string): string | undefined {
  if (text.trim() === "") return "A rule cannot be empty.";
  if (text.includes("\0")) return "A rule cannot contain a NUL character.";
  // What the card shows must be what is stored and sent, in the same order (M3 of the review).
  if (HIDDEN.test(text))
    return "A rule cannot contain invisible or text-reordering characters, such as zero-width spaces, direction marks or control characters, because the card would not show them. Type the rule again without them.";
  // The rules go between delimiter lines of this shape, so a rule may not hold one (A-005).
  if (text.split(LINE_BREAKS).some((line) => DELIMITER.test(plainDashes(line))))
    return 'A rule cannot have a line that starts with "--- " and ends with " ---", because Code60 marks where the rules begin and end with such lines. Reword or remove that line.';
  if (text.length > CAMPAIGN_RULE_LIMITS.rule)
    return `A rule is at most ${CAMPAIGN_RULE_LIMITS.rule} characters; this one has ${text.length}.`;
  return undefined;
}

/**
 * Characters a card cannot show: format characters (zero-width, joiners, direction marks and
 * isolates, the byte order mark), controls other than tab and line breaks, the Unicode line and
 * paragraph separators, and unassigned or private-use code points.
 */
const HIDDEN = /[\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]|[^\P{Cc}\t\n\r]/u;
/** Every line break, Unicode's included. */
const LINE_BREAKS = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
const DELIMITER = /^-{3,}\s.*\s-{3,}$/;
/** A line as plain text, with every dash lookalike as a hyphen. */
const plainDashes = (line: string) =>
  line
    .normalize("NFKC")
    .replace(/[\p{Pd}\u2212\u2796\u2e3a\u2e3b]/gu, "-")
    .trim();

/** Why a set of rules is refused as a whole, or undefined (A-002). */
function rulesProblem(texts: readonly string[]): string | undefined {
  if (texts.length > CAMPAIGN_RULE_LIMITS.rules)
    return `A campaign has at most ${CAMPAIGN_RULE_LIMITS.rules} rules.`;
  const total = campaignRulesList(texts).length;
  if (total > CAMPAIGN_RULE_LIMITS.total)
    return `A campaign's rules are at most ${CAMPAIGN_RULE_LIMITS.total} characters in all; these would be ${total}.`;
  return undefined;
}

const sameProposer = (proposal: CampaignRuleProposal, assistantId: string | undefined) =>
  proposal.chat.kind === "owner" ? assistantId === undefined : proposal.chat.id === assistantId;

/** One campaign's rules in the connected database. Callers hold the database's write lock. */
export function campaignRules(store: PluginStore, campaign: string) {
  const rules = (): CampaignRule[] =>
    store
      .all(
        "SELECT * FROM code60_campaign_rules WHERE campaign_id = ? ORDER BY position, rowid",
        campaign,
      )
      .map(readRule);
  const proposals = (): CampaignRuleProposal[] =>
    store
      .all(
        "SELECT * FROM code60_campaign_rule_proposals WHERE campaign_id = ? " +
          "ORDER BY created_at, rowid",
        campaign,
      )
      .map(readProposal);
  const history = (): CampaignRuleChange[] =>
    store
      .all(
        "SELECT * FROM code60_campaign_rule_changes WHERE campaign_id = ? " +
          "ORDER BY at DESC, rowid DESC",
        campaign,
      )
      .map(readChange);
  const newRuleId = (): string => {
    const taken = new Set(rules().map(({ id }) => id));
    for (;;) {
      const id = `R-${randomBytes(4).toString("hex")}`;
      if (!taken.has(id)) return id;
    }
  };
  /** The rule texts as an edit would leave them, for the limits; throws on an unknown rule. */
  const after = (edit: RuleEdit): string[] => {
    const now = rules();
    if (edit.action === "create") return [...now.map(({ text }) => text), edit.text];
    if (!now.some(({ id }) => id === edit.ruleId))
      throw new Error(
        `There is no campaign rule ${edit.ruleId}. code60_campaign_rules lists them.`,
      );
    return edit.action === "delete"
      ? now.filter(({ id }) => id !== edit.ruleId).map(({ text }) => text)
      : now.map((rule) => (rule.id === edit.ruleId ? edit.text : rule.text));
  };
  /** Refuses an edit the limits do not allow, naming the limit. */
  const check = (edit: RuleEdit): void => {
    const problem =
      (edit.action === "delete" ? undefined : ruleTextProblem(edit.text)) ??
      rulesProblem(after(edit));
    if (problem) throw new Error(problem);
  };
  /**
   * Makes one change, records it, and marks every waiting proposal about the same rule out of
   * date (A-009). Gives the messages their agents get.
   */
  const apply = (
    edit: RuleEdit,
    source: CampaignRuleChange["source"],
    at: string,
    agent?: string,
    except?: string,
  ): { ruleId: string; messages: RuleMessage[] } => {
    check(edit);
    const before =
      edit.action === "create" ? undefined : rules().find(({ id }) => id === edit.ruleId)?.text;
    let ruleId: string;
    if (edit.action === "create") {
      ruleId = newRuleId();
      const last = store.get(
        "SELECT MAX(position) AS position FROM code60_campaign_rules WHERE campaign_id = ?",
        campaign,
      );
      store.run(
        "INSERT INTO code60_campaign_rules (id, campaign_id, position, text, updated_at) " +
          "VALUES (?, ?, ?, ?, ?)",
        ruleId,
        campaign,
        Number(last?.position ?? 0) + 1,
        edit.text,
        at,
      );
    } else if (edit.action === "update") {
      ruleId = edit.ruleId;
      store.run(
        "UPDATE code60_campaign_rules SET text = ?, updated_at = ? WHERE campaign_id = ? AND id = ?",
        edit.text,
        at,
        campaign,
        ruleId,
      );
    } else {
      ruleId = edit.ruleId;
      store.run(
        "DELETE FROM code60_campaign_rules WHERE campaign_id = ? AND id = ?",
        campaign,
        ruleId,
      );
    }
    store.run(
      "INSERT INTO code60_campaign_rule_changes (id, campaign_id, at, action, rule_id, source, " +
        "agent, before_text, after_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      randomUUID(),
      campaign,
      at,
      edit.action,
      ruleId,
      source,
      agent ?? null,
      before ?? null,
      edit.action === "delete" ? null : edit.text,
    );
    const reason = edit.action === "delete" ? "deleted" : "changed";
    const messages: RuleMessage[] = [];
    for (const proposal of proposals())
      if (proposal.id !== except && proposal.ruleId === ruleId && proposal.state === "pending") {
        store.run(
          "UPDATE code60_campaign_rule_proposals SET state = 'stale', stale_reason = ? WHERE id = ?",
          reason,
          proposal.id,
        );
        messages.push({
          text: renderCampaignRuleStale({ ...proposal, reason }),
          assistantId: proposal.chat.kind === "assistant" ? proposal.chat.id : undefined,
        });
      }
    return { ruleId, messages };
  };
  const remove = (id: string) =>
    store.run(
      "DELETE FROM code60_campaign_rule_proposals WHERE campaign_id = ? AND id = ?",
      campaign,
      id,
    ) > 0;

  return {
    rules,
    proposals,
    history,
    /** The rules as Code60 sends them, numbered; undefined while there are none. */
    texts: (): string[] => rules().map(({ text }) => text),

    /** The person's own save on the Rules card: no card (A-001). */
    save: (edit: RuleEdit, at: string) => apply(edit, "person", at),

    /** Checks and records an agent's proposal; its card waits for the person (REQ-003). */
    propose: (edit: RuleEdit, by: RuleProposer, at: string): CampaignRuleProposal => {
      const waiting = proposals();
      if (waiting.filter(({ state }) => state === "pending").length >= CAMPAIGN_RULE_LIMITS.pending)
        throw new Error(
          `This campaign already has ${CAMPAIGN_RULE_LIMITS.pending} rule proposals waiting for the person. Wait for their answers first.`,
        );
      const ruleId = edit.action === "create" ? undefined : edit.ruleId;
      const text = edit.action === "delete" ? undefined : edit.text;
      if (
        waiting.some(
          (other) =>
            other.state === "pending" &&
            other.action === edit.action &&
            other.ruleId === ruleId &&
            other.text === text,
        )
      )
        throw new Error("The same proposal already waits for the person.");
      check(edit);
      const current = ruleId ? rules().find(({ id }) => id === ruleId)?.text : undefined;
      if (edit.action === "update" && current === edit.text)
        throw new Error(`Campaign rule ${ruleId} already reads exactly so.`);
      const proposal: CampaignRuleProposal = {
        id: randomUUID(),
        action: edit.action,
        ...(ruleId === undefined ? {} : { ruleId }),
        ...(text === undefined ? {} : { text }),
        ...(current === undefined ? {} : { current }),
        state: "pending",
        agent: by.agent,
        chat:
          by.assistantId === undefined
            ? { kind: "owner" }
            : { kind: "assistant", id: by.assistantId },
        createdAt: at,
      };
      store.run(
        "INSERT INTO code60_campaign_rule_proposals (id, campaign_id, action, rule_id, text, " +
          "current_text, state, agent, assistant_id, created_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)",
        proposal.id,
        campaign,
        proposal.action,
        ruleId ?? null,
        text ?? null,
        current ?? null,
        by.agent,
        by.assistantId ?? null,
        at,
      );
      return proposal;
    },

    /** The agent takes back one of its own proposals that still waits. */
    withdraw: (id: string, assistantId: string | undefined): void => {
      const proposal = proposals().find((each) => each.id === id);
      if (!proposal || !sameProposer(proposal, assistantId))
        throw new Error(`You have no waiting rule proposal ${id}.`);
      remove(id);
    },

    /**
     * The person's answer to a card. Only a waiting proposal is applied, and only as the card
     * showed it or as the person edited it; an out-of-date one can only be declined (A-009).
     * Gives the messages for the agents: the proposer's answer first.
     */
    answer: (
      id: string,
      answer: { outcome: "approve" | "edit" | "decline"; text?: string; note?: string },
      at: string,
    ): RuleMessage[] => {
      const proposal = proposals().find((each) => each.id === id);
      if (!proposal) throw new Error("This rule proposal was already answered or withdrawn.");
      const to = proposal.chat.kind === "assistant" ? proposal.chat.id : undefined;
      const note = answer.note?.trim() ? answer.note : undefined;
      if (note && note.length > CAMPAIGN_RULE_LIMITS.note)
        throw new Error(`A note is at most ${CAMPAIGN_RULE_LIMITS.note} characters.`);
      const reply = (outcome: CampaignRuleOutcome, text: string | undefined) =>
        renderCampaignRuleAnswer({
          action: proposal.action,
          ruleId: proposal.ruleId,
          outcome,
          text,
          note,
          stale: proposal.state === "stale",
        });
      if (answer.outcome === "decline") {
        remove(id);
        return [{ text: reply("declined", proposal.text ?? proposal.current), assistantId: to }];
      }
      if (proposal.state !== "pending")
        throw new Error("This proposal is out of date. It can only be declined.");
      const current = proposal.ruleId
        ? rules().find(({ id: rule }) => rule === proposal.ruleId)?.text
        : undefined;
      if (proposal.ruleId && current !== proposal.current)
        throw new Error("This proposal is out of date. It can only be declined.");
      if (answer.outcome === "edit" && proposal.action === "delete")
        throw new Error("A proposal to delete a rule has no text to edit.");
      const text = answer.outcome === "edit" ? answer.text : proposal.text;
      if (answer.outcome === "edit" && text === undefined)
        throw new Error("Give the rule's edited text.");
      const edited = answer.outcome === "edit" && text !== proposal.text;
      const edit: RuleEdit =
        proposal.action === "create"
          ? { action: "create", text: text ?? "" }
          : proposal.action === "update"
            ? { action: "update", ruleId: proposal.ruleId ?? "", text: text ?? "" }
            : { action: "delete", ruleId: proposal.ruleId ?? "" };
      const applied = apply(edit, edited ? "edited" : "approved", at, proposal.agent, id);
      remove(id);
      const outcome = edited ? "edited" : "approved";
      return [
        {
          text: renderCampaignRuleAnswer({
            action: proposal.action,
            ruleId: applied.ruleId,
            outcome,
            text,
            note,
          }),
          assistantId: to,
        },
        ...applied.messages,
      ];
    },
  };
}
