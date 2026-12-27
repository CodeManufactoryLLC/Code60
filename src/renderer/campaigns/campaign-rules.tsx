import { Accordion, AccordionItem } from "@carbon/react";
import { type ReactNode, useId, useState } from "react";
import {
  CAMPAIGN_RULE_LIMITS,
  type CampaignRule,
  type CampaignRuleChange,
  type CampaignRuleProposal,
} from "../../bridge/index.js";
import { Button } from "../carbon/button.js";
import { Textarea } from "../carbon/textarea.js";
import { errorMessage } from "../error-message.js";
import { ErrorNotice } from "../error-notice.js";
import { Modal } from "../modal.js";

/** One piece of a diff: text both have, text only the old one has, or only the new one. */
export interface DiffPart {
  kind: "same" | "removed" | "added";
  text: string;
}

/**
 * The words and spaces `after` removes from `before` and adds to it, in order, so that the
 * removed and same parts give `before` back and the added and same parts give `after`.
 */
export function ruleDiff(before: string, after: string): DiffPart[] {
  // Words, runs of space, and each other character alone, so "re-recorded," keeps its word.
  const token = /\s+|[\p{L}\p{N}_'-]+|[^\s\p{L}\p{N}_'-]/gu;
  const a = before.match(token) ?? [];
  const b = after.match(token) ?? [];
  // Longest common subsequence of tokens; rules are short (A-002), so a table is cheap.
  const rows = a.length + 1;
  const cols = b.length + 1;
  const table = new Uint16Array(rows * cols);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i * cols + j] =
        a[i] === b[j]
          ? (table[(i + 1) * cols + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * cols + j] ?? 0, table[i * cols + j + 1] ?? 0);
  const parts: DiffPart[] = [];
  const push = (kind: DiffPart["kind"], text: string) => {
    const last = parts[parts.length - 1];
    if (last?.kind === kind) last.text += text;
    else parts.push({ kind, text });
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      push("same", a[i] ?? "");
      i++;
      j++;
    } else if (
      i < a.length &&
      (j >= b.length || (table[(i + 1) * cols + j] ?? 0) >= (table[i * cols + j + 1] ?? 0))
    ) {
      // What goes comes before what replaces it, as a reader reads a change.
      push("removed", a[i] ?? "");
      i++;
    } else {
      push("added", b[j] ?? "");
      j++;
    }
  }
  return parts;
}

const MARKS: Record<string, string> = { " ": "·", "\t": "→", "\n": "↵", "\r": "↵" };

/**
 * Whitespace a reader could not otherwise see, marked: a middle dot for a space, an arrow for a
 * tab and a return symbol before a line break (L3). `all` marks every one, for a change of
 * whitespace alone; otherwise only the runs at the start and the end of the text, as `start` and
 * `end` allow. Text with nothing to mark comes back as it is.
 */
export function markWhitespace(
  text: string,
  { all = false, start = true, end = true }: { all?: boolean; start?: boolean; end?: boolean } = {},
): ReactNode {
  const lead = start ? (/^\s*/.exec(text)?.[0].length ?? 0) : 0;
  const trail = end ? (/\s*$/.exec(text)?.[0].length ?? 0) : 0;
  const marked = (at: number) =>
    /\s/.test(text[at] ?? "") && (all || at < lead || at >= text.length - trail);
  // By code unit throughout, as the lengths above are, so emoji before a space do not shift it.
  let any = false;
  for (let at = 0; at < text.length && !any; at++) any = marked(at);
  if (!any) return text;
  const nodes: ReactNode[] = [];
  let plain = "";
  for (let at = 0; at < text.length; at++) {
    const char = text[at] ?? "";
    if (!marked(at)) {
      plain += char;
      continue;
    }
    if (plain) nodes.push(plain);
    plain = "";
    const breaks = char === "\n" || char === "\r";
    // The mark is drawn from data-mark, so the page's text, and a copy of it, stays the rule's
    // own; a line break is kept as text after its mark, and CRLF is one break with one mark.
    nodes.push(
      <span key={at} className="campaign-rule-space" data-mark={MARKS[char] ?? "·"}>
        {breaks ? "" : char}
      </span>,
    );
    if (char === "\r" && text[at + 1] === "\n") at++;
    if (breaks) plain = "\n";
  }
  if (plain) nodes.push(plain);
  return nodes;
}

/** A rule's change marked word by word: removed text struck through, added text underlined. */
export function RuleDiff({ before, after }: { before: string; after: string }) {
  return (
    <p className="campaign-rule-text campaign-rule-diff">
      {ruleDiff(before, after).map((part, index, parts) =>
        part.kind === "same" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: The parts never move.
          <span key={index}>
            {markWhitespace(part.text, { start: index === 0, end: index === parts.length - 1 })}
          </span>
        ) : part.kind === "removed" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: The parts never move.
          <del key={index}>
            <span className="cds--visually-hidden">Removed: </span>
            {markWhitespace(part.text, { all: !part.text.trim() })}
          </del>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: The parts never move.
          <ins key={index}>
            <span className="cds--visually-hidden">Added: </span>
            {markWhitespace(part.text, { all: !part.text.trim() })}
          </ins>
        ),
      )}
    </p>
  );
}

/** The heading of a proposal's card, naming the rule by its place when it still has one. */
export function proposalTitle(
  proposal: Pick<CampaignRuleProposal, "action" | "ruleId">,
  rules: readonly Pick<CampaignRule, "id">[],
): string {
  if (proposal.action === "create") return "New campaign rule";
  const number = rules.findIndex(({ id }) => id === proposal.ruleId) + 1;
  const which = number > 0 ? `campaign rule ${number}` : "a campaign rule";
  return proposal.action === "update" ? `Change ${which}` : `Delete ${which}`;
}

export type RuleAnswer =
  | { outcome: "approve"; note?: string }
  | { outcome: "edit"; text: string; note?: string }
  | { outcome: "decline"; note?: string };

/**
 * An agent's proposal, in its chat, for the person to answer (REQ-003 to REQ-011). A new rule
 * shows its exact text, an update or delete a diff against the rule's text. Nothing changes until
 * the person approves; an out-of-date card can only be declined (A-009).
 */
export function RuleProposalCard({
  proposal,
  rules,
  onAnswer,
}: {
  proposal: CampaignRuleProposal;
  rules: readonly Pick<CampaignRule, "id">[];
  onAnswer(answer: RuleAnswer): Promise<void>;
}) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(proposal.text ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const stale = proposal.state === "stale";
  const answer = async (value: RuleAnswer) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onAnswer(note.trim() ? { ...value, note } : value);
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  };
  const tooLong = text.length > CAMPAIGN_RULE_LIMITS.rule;
  return (
    <section
      className="campaign-question campaign-rule-proposal"
      aria-labelledby={`${id}-title`}
      data-action={proposal.action}
      data-state={proposal.state}
    >
      <header className="campaign-rule-proposal-header">
        <h3 id={`${id}-title`}>{proposalTitle(proposal, rules)}</h3>
        <span className="campaign-home-detail">Proposed by {proposal.agent}</span>
      </header>
      {stale && (
        <ErrorNotice
          title="Out of date"
          message={
            proposal.staleReason === "deleted"
              ? "The rule was deleted after this was proposed. It can only be declined."
              : "The rule changed after this was proposed. It can only be declined."
          }
        />
      )}
      {editing ? (
        <Textarea
          labelText="Rule text"
          hideLabel={false}
          rows={3}
          maxLength={CAMPAIGN_RULE_LIMITS.rule}
          value={text}
          disabled={busy}
          onChange={(event) => setText(event.target.value)}
        />
      ) : proposal.action === "create" ? (
        <p className="campaign-rule-text">{markWhitespace(proposal.text ?? "")}</p>
      ) : (
        <RuleDiff
          before={proposal.current ?? ""}
          after={proposal.action === "delete" ? "" : (proposal.text ?? "")}
        />
      )}
      <Textarea
        labelText="Note (optional)"
        hideLabel={false}
        rows={2}
        maxLength={CAMPAIGN_RULE_LIMITS.note}
        value={note}
        disabled={busy}
        onChange={(event) => setNote(event.target.value)}
      />
      {error && <ErrorNotice message={error} />}
      <div className="campaign-question-actions">
        {editing ? (
          <>
            <Button
              variant="primary"
              className="small"
              disabled={busy || stale || !text.trim() || tooLong}
              onClick={() => void answer({ outcome: "edit", text })}
            >
              Approve
            </Button>
            <Button
              variant="quiet"
              className="small"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setText(proposal.text ?? "");
              }}
            >
              Back
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="primary"
              className="small"
              disabled={busy || stale}
              onClick={() => void answer({ outcome: "approve" })}
            >
              Approve
            </Button>
            {proposal.action !== "delete" && (
              <Button
                variant="secondary"
                className="small"
                disabled={busy || stale}
                onClick={() => setEditing(true)}
              >
                Edit
              </Button>
            )}
            <Button
              variant="quiet"
              className="small"
              disabled={busy}
              onClick={() => void answer({ outcome: "decline" })}
            >
              Decline
            </Button>
          </>
        )}
      </div>
    </section>
  );
}

export type RuleSave =
  | { action: "create"; text: string }
  | { action: "update"; ruleId: string; text: string; expected: string }
  | { action: "delete"; ruleId: string; expected: string };

const SOURCE: Record<CampaignRuleChange["source"], string> = {
  person: "You",
  approved: "Approved",
  edited: "Approved with edits",
};
const ACTION: Record<CampaignRuleChange["action"], string> = {
  create: "Added",
  update: "Changed",
  delete: "Deleted",
};

/** Who made a change to the rules, as its history row says. */
export function changeSource(change: Pick<CampaignRuleChange, "source" | "agent">): string {
  return change.source === "person"
    ? SOURCE.person
    : `${SOURCE[change.source]}, proposed by ${change.agent ?? "an agent"}`;
}

/**
 * The rule being written: a new one, or one of the list by its id with the text it had when
 * Edit was pressed, which a save is checked against (L1).
 */
type Draft = { ruleId: string | null; text: string; opened?: string };

/**
 * A campaign's rules on its Home (REQ-001, A-011): every rule in order with Edit and Delete, Add,
 * and the history of changes newest first (A-012). The person's own save needs no card (A-001).
 */
export function CampaignRulesCard({
  rules,
  history,
  onSave,
}: {
  rules: readonly CampaignRule[];
  history: readonly CampaignRuleChange[];
  onSave(save: RuleSave): Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  /** The rule the person asked to delete, until they confirm or cancel (M5). */
  const [deletingId, setDeleting] = useState<string>();
  // Found by id, as a refresh brings new objects; a rule gone meanwhile closes the dialog.
  const deleting = rules.find(({ id }) => id === deletingId);
  if (deletingId !== undefined && !deleting) setDeleting(undefined);
  /** The text of an edit whose rule was deleted meanwhile, shown until dismissed (L1). */
  const [lost, setLost] = useState<string>();
  const run = async (save: RuleSave) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onSave(save);
      setDraft(undefined);
      setDeleting(undefined);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const editor = (current: Draft) => {
    const rule = rules.find(({ id }) => id === current.ruleId);
    return (
      <div className="campaign-rule-editor">
        <Textarea
          labelText={rule ? "Rule text" : "New rule"}
          hideLabel={false}
          rows={3}
          maxLength={CAMPAIGN_RULE_LIMITS.rule}
          value={current.text}
          disabled={busy}
          onChange={(event) => setDraft({ ...current, text: event.target.value })}
        />
        <div className="campaign-question-actions">
          <Button
            variant="primary"
            className="small"
            disabled={busy || !current.text.trim() || current.text === rule?.text}
            onClick={() =>
              void run(
                rule
                  ? {
                      action: "update",
                      ruleId: rule.id,
                      text: current.text,
                      expected: current.opened ?? rule.text,
                    }
                  : { action: "create", text: current.text },
              )
            }
          >
            Save
          </Button>
          <Button
            variant="quiet"
            className="small"
            disabled={busy}
            onClick={() => setDraft(undefined)}
          >
            Cancel
          </Button>
        </div>
      </div>
    );
  };
  // An edit whose rule went meanwhile holds nothing up; its text waits in a notice (L1).
  const gone =
    draft && draft.ruleId !== null && !rules.some(({ id }) => id === draft.ruleId)
      ? draft
      : undefined;
  // Its text moves to a notice of its own, which stays until the person dismisses it (L1).
  if (gone) {
    setLost(gone.text);
    setDraft(undefined);
  }
  const editing = gone ? undefined : draft;
  const unsaved = gone?.text ?? lost;
  // Add and History lead the card, so they show whatever the card's height cuts off below.
  return (
    <div className="campaign-rules">
      {unsaved !== undefined && (
        <ErrorNotice
          title="This rule was deleted"
          message={`It was deleted while you edited it, so your text was not saved: ${unsaved}`}
          action={{ label: "Dismiss", onClick: () => setLost(undefined) }}
        />
      )}
      {draft?.ruleId === null && editor(draft)}
      {error && !deleting && <ErrorNotice message={error} />}
      {!editing && rules.length < CAMPAIGN_RULE_LIMITS.rules && (
        <Button
          variant="secondary"
          className="small"
          disabled={busy}
          onClick={() => setDraft({ ruleId: null, text: "" })}
        >
          Add
        </Button>
      )}
      {history.length > 0 && (
        <Accordion size="sm">
          <AccordionItem
            title={`History (${history.length})`}
            open={historyOpen}
            onHeadingClick={({ isOpen }: { isOpen: boolean }) => setHistoryOpen(isOpen)}
          >
            <ol className="campaign-rule-history">
              {history.map((change) => (
                <li key={change.id}>
                  <span className="campaign-home-detail">
                    {ACTION[change.action]} {new Date(change.at).toLocaleString()} ·{" "}
                    {changeSource(change)}
                  </span>
                  {change.action === "create" ? (
                    <p className="campaign-rule-text">{markWhitespace(change.after ?? "")}</p>
                  ) : (
                    <RuleDiff before={change.before ?? ""} after={change.after ?? ""} />
                  )}
                </li>
              ))}
            </ol>
          </AccordionItem>
        </Accordion>
      )}
      {rules.length ? (
        <ol className="campaign-rules-list">
          {rules.map((rule) => (
            <li key={rule.id} className="campaign-rule">
              {draft?.ruleId === rule.id ? (
                editor(draft)
              ) : (
                <>
                  <p className="campaign-rule-text">{markWhitespace(rule.text)}</p>
                  {rule.problem && (
                    <ErrorNotice
                      title="Not sent to agents"
                      message={`${rule.problem} Edit or delete it.`}
                    />
                  )}
                  <div className="campaign-rule-actions">
                    <Button
                      variant="quiet"
                      className="small"
                      disabled={busy || !!editing}
                      aria-label={`Edit rule ${rules.indexOf(rule) + 1}`}
                      onClick={() =>
                        setDraft({ ruleId: rule.id, text: rule.text, opened: rule.text })
                      }
                    >
                      Edit
                    </Button>
                    <Button
                      variant="quiet"
                      className="small"
                      disabled={busy || !!editing}
                      aria-label={`Delete rule ${rules.indexOf(rule) + 1}`}
                      onClick={() => {
                        setError("");
                        setDeleting(rule.id);
                      }}
                    >
                      Delete
                    </Button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ol>
      ) : (
        !editing && <p className="campaign-home-empty">No campaign rules</p>
      )}
      {deleting && (
        <Modal
          title={`Delete rule ${rules.indexOf(deleting) + 1}?`}
          size="sm"
          busy={busy}
          onClose={() => setDeleting(undefined)}
          footer={
            <>
              <Button variant="secondary" disabled={busy} onClick={() => setDeleting(undefined)}>
                Cancel
              </Button>
              <Button
                className="destructive"
                disabled={busy}
                onClick={() =>
                  void run({ action: "delete", ruleId: deleting.id, expected: deleting.text })
                }
              >
                Delete
              </Button>
            </>
          }
        >
          <p className="campaign-rule-text">{markWhitespace(deleting.text)}</p>
          <p>The campaign's agents no longer get it from their next turn.</p>
          {error && <ErrorNotice message={error} />}
        </Modal>
      )}
    </div>
  );
}
