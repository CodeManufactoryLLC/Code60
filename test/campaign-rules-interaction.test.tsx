import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CampaignRuleChange, CampaignRuleProposal } from "../src/bridge/index.js";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  return { ...actual, ...runtime.current.hooks };
});

import {
  CampaignRulesCard,
  changeSource,
  markWhitespace,
  proposalTitle,
  RuleDiff,
  RuleProposalCard,
  ruleDiff,
} from "../src/renderer/campaigns/campaign-rules.js";
import { Modal } from "../src/renderer/modal.js";
import { elements } from "./support/hook-harness.js";

type Node = ReturnType<typeof elements>[number];
type Fn = (...args: unknown[]) => unknown;
const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const words = (node: unknown): string =>
  Array.isArray(node)
    ? node.map(words).join("")
    : typeof node === "string"
      ? node
      : node && typeof node === "object" && "props" in node
        ? words((node as Node).props.children)
        : "";
const button = (node: unknown, label: string) =>
  elements(node).find((each) => "onClick" in each.props && words(each) === label);
const field = (node: unknown, label: string) => {
  const found = elements(node).find((each) => each.props.labelText === label);
  if (!found) throw new Error(`No field ${label}`);
  return found;
};
const click = async (node: unknown, label: string) => {
  const found = button(node, label);
  if (!found) throw new Error(`No button ${label}`);
  (found.props.onClick as Fn)();
  await settle();
};
const type = (node: unknown, label: string, value: string) =>
  (field(node, label).props.onChange as Fn)({ target: { value } });
const notices = (node: unknown) =>
  elements(node)
    .filter((each) => typeof each.props.message === "string")
    .map((each) => [each.props.title, each.props.message]);
async function shown<T>(component: () => T): Promise<T> {
  harness().render(component);
  await settle();
  return harness().render(component);
}

afterEach(() => harness().unmount());

const RULE = "Combine pending work onto one branch and one PR.";
const proposal = (change: Partial<CampaignRuleProposal> = {}): CampaignRuleProposal => ({
  id: "00000000-0000-4000-8000-000000000001",
  action: "create",
  text: RULE,
  state: "pending",
  agent: "Work Owner",
  chat: { kind: "owner" },
  createdAt: "2026-12-21T00:00:00.000Z",
  ...change,
});
const rules = [{ id: "R-1", text: "Keep PRs small.", updatedAt: "" }];

describe("a rule's diff", () => {
  it("marks only the words that change, and gives both texts back", () => {
    const before = "Skip anything that needs a prompt eval re-recorded.";
    const after =
      "Skip anything that needs a prompt eval re-recorded, unless it takes under 5 minutes.";
    const parts = ruleDiff(before, after);
    const join = (kind: string) =>
      parts
        .filter((part) => part.kind === "same" || part.kind === kind)
        .map(({ text }) => text)
        .join("");
    expect(join("removed")).toBe(before);
    expect(join("added")).toBe(after);
    // Only the added words are marked; the full stop is kept.
    expect(parts.filter(({ kind }) => kind !== "same")).toEqual([
      { kind: "added", text: ", unless it takes under 5 minutes" },
    ]);
    // A replaced word reads as the old one struck out, then the new one.
    expect(ruleDiff("Keep PRs small.", "Keep PRs tiny.")).toEqual([
      { kind: "same", text: "Keep PRs " },
      { kind: "removed", text: "small" },
      { kind: "added", text: "tiny" },
      { kind: "same", text: "." },
    ]);
    expect(ruleDiff("", "")).toEqual([]);
    expect(ruleDiff("All of it.", "")).toEqual([{ kind: "removed", text: "All of it." }]);
  });

  it("strikes removed words and underlines added ones", () => {
    const html = renderToStaticMarkup(<RuleDiff before="Keep PRs small." after="Keep PRs tiny." />);
    expect(html).toContain("<del>");
    expect(html).toContain("Removed: </span>small</del>");
    expect(html).toContain("Added: </span>tiny</ins>");
  });
});

describe("whitespace in a rule", () => {
  it("marks whitespace inside a change, and at a rule's start and end, and nowhere else", () => {
    // Only a double space became one: the change is whitespace alone.
    const html = renderToStaticMarkup(
      <RuleDiff before="Keep  PRs small." after="Keep PRs small." />,
    );
    expect(html).toContain("Removed: </span>");
    expect(html).toMatch(/<del>.*data-mark="·".*<\/del>/);
    // A change from one line to two shows the new line.
    expect(renderToStaticMarkup(<RuleDiff before="One. Two." after={"One.\nTwo."} />)).toContain(
      "↵",
    );
    // Added words keep their spaces as they are; only a change of whitespace alone is marked.
    expect(
      renderToStaticMarkup(<RuleDiff before="Keep PRs." after="Keep PRs, unless small." />),
    ).not.toContain("·");
    // Words and the spaces between them that did not change stay as they are.
    expect(
      renderToStaticMarkup(<RuleDiff before="Keep PRs small." after="Keep PRs tiny." />),
    ).not.toContain("·");
    expect(markWhitespace("Keep PRs small.")).toBe("Keep PRs small.");
    expect(renderToStaticMarkup(<>{markWhitespace(" Keep PRs small.\n")}</>)).toMatch(
      /^<span[^>]*data-mark="·"[^>]*> <\/span>Keep PRs small\.<span[^>]*data-mark="↵"[^>]*><\/span>/s,
    );
  });

  it("shows CRLF as one mark, and keeps a line break after a lone CR", () => {
    const marks = (text: string) =>
      [
        ...renderToStaticMarkup(<>{markWhitespace(text, { all: true })}</>).matchAll(
          /data-mark="([^"]*)"/g,
        ),
      ].map(([, mark]) => mark);
    expect(marks("a\r\nb")).toEqual(["↵"]);
    expect(marks("a\rb")).toEqual(["↵"]);
    expect(marks("a\nb")).toEqual(["↵"]);
    expect(marks("a b")).toEqual(["·"]);
    expect(marks("a\tb")).toEqual(["→"]);
  });

  it("copying marked text gives the text itself, and marks follow emoji", () => {
    // The page's text is what a copy takes; marks are drawn from an attribute, never text.
    // These tests have no DOM, so the text is read from the rendered nodes, as textContent
    // reads it: the text nodes in document order, and no attribute.
    for (const text of ["a b", "a\tb", "a\nb", "  Keep PRs small.\n"]) {
      const nodes = markWhitespace(text, { all: true });
      expect(words(nodes)).toBe(text);
      const spans = elements(nodes);
      expect(spans.length).toBeGreaterThan(0);
      for (const span of spans) {
        expect(span.type).toBe("span");
        expect(span.props["data-mark"]).toMatch(/^[·→↵]$/);
        expect(words(span)).not.toMatch(/[·→↵]/);
      }
    }
    // Trailing whitespace after astral characters is marked too.
    expect(renderToStaticMarkup(<>{markWhitespace("😀😀 ")}</>)).toContain('data-mark="·"');
  });

  it("shows a new rule's leading and trailing spaces on its card", async () => {
    const view = await shown(() =>
      RuleProposalCard({
        proposal: proposal({ text: "Keep PRs small. " }),
        rules,
        onAnswer: vi.fn() as never,
      }),
    );
    expect(renderToStaticMarkup(view as never)).toContain("Keep PRs small.<span");
  });
});

describe("a rule proposal's card", () => {
  const card =
    (value: CampaignRuleProposal, onAnswer: Fn = vi.fn().mockResolvedValue(undefined)) =>
    () =>
      shown(() => RuleProposalCard({ proposal: value, rules, onAnswer: onAnswer as never }));

  it("REQ-003, REQ-006, REQ-007: shows a new rule's exact text, three choices and an empty note", async () => {
    const answer = vi.fn().mockResolvedValue(undefined);
    const view = await card(proposal(), answer)();
    expect(words(view)).toContain(RULE);
    expect(elements(view).some((each) => each.props.children === RULE)).toBe(true);
    for (const label of ["Approve", "Edit", "Decline"]) expect(button(view, label)).toBeDefined();
    expect(field(view, "Note (optional)").props.value).toBe("");
    await click(view, "Approve");
    expect(answer).toHaveBeenCalledWith({ outcome: "approve" });
    expect(proposalTitle(proposal(), rules)).toBe("New campaign rule");
  });

  it("REQ-009, REQ-010: approves the text as the person last edited it, with their note", async () => {
    const answer = vi.fn().mockResolvedValue(undefined);
    const show = card(proposal(), answer);
    await click(await show(), "Edit");
    type(await show(), "Rule text", "Combine pending work onto one branch unless it depends.");
    type(await show(), "Note (optional)", "Narrower.");
    await click(await show(), "Approve");
    expect(answer).toHaveBeenCalledWith({
      outcome: "edit",
      text: "Combine pending work onto one branch unless it depends.",
      note: "Narrower.",
    });
  });

  it("goes back from an edit to the text that was proposed, and refuses empty text", async () => {
    const show = card(proposal());
    await click(await show(), "Edit");
    type(await show(), "Rule text", "  ");
    expect(button(await show(), "Approve")?.props.disabled).toBe(true);
    await click(await show(), "Back");
    expect(words(await show())).toContain(RULE);
  });

  it("REQ-011: declines with a note, and says why an answer failed", async () => {
    const answer = vi.fn().mockRejectedValue(new Error("Already answered"));
    const show = card(proposal(), answer);
    type(await show(), "Note (optional)", "Too broad.");
    await click(await show(), "Decline");
    expect(answer).toHaveBeenCalledWith({ outcome: "decline", note: "Too broad." });
    expect(notices(await show())).toEqual([[undefined, "Already answered."]]);
  });

  it("REQ-004, REQ-005: shows an update and a delete as a diff of the rule", async () => {
    const update = await card(
      proposal({
        action: "update",
        ruleId: "R-1",
        current: "Keep PRs small.",
        text: "Keep PRs tiny.",
      }),
    )();
    const diff = elements(update).find((each) => each.type === RuleDiff);
    expect(diff?.props).toEqual({ before: "Keep PRs small.", after: "Keep PRs tiny." });
    expect(proposalTitle({ action: "update", ruleId: "R-1" }, rules)).toBe(
      "Change campaign rule 1",
    );

    const remove = await card(
      proposal({ action: "delete", ruleId: "R-1", current: "Keep PRs small.", text: undefined }),
    )();
    expect(elements(remove).find((each) => each.type === RuleDiff)?.props).toEqual({
      before: "Keep PRs small.",
      after: "",
    });
    // A delete has no text to edit.
    expect(button(remove, "Edit")).toBeUndefined();
    expect(proposalTitle({ action: "delete", ruleId: "R-9" }, rules)).toBe(
      "Delete a campaign rule",
    );
  });

  it("AC-09: an out-of-date card says so and can only be declined", async () => {
    const view = await card(
      proposal({
        action: "update",
        ruleId: "R-1",
        current: "Old",
        text: "New",
        state: "stale",
        staleReason: "changed",
      }),
    )();
    expect(notices(view)[0]?.[0]).toBe("Out of date");
    expect(button(view, "Approve")?.props.disabled).toBe(true);
    expect(button(view, "Edit")?.props.disabled).toBe(true);
    expect(button(view, "Decline")?.props.disabled).toBe(false);
    const gone = await card(proposal({ state: "stale", staleReason: "deleted" }))();
    expect(notices(gone)[0]?.[1]).toContain("was deleted");
  });
});

describe("the Rules card on Home", () => {
  const history: CampaignRuleChange[] = [
    {
      id: "h2",
      at: "2026-12-21T00:01:00.000Z",
      action: "update",
      ruleId: "R-1",
      source: "edited",
      agent: "Researcher",
      before: "Keep PRs small.",
      after: "Keep PRs tiny.",
    },
    {
      id: "h1",
      at: "2026-12-21T00:00:00.000Z",
      action: "create",
      ruleId: "R-1",
      source: "person",
      after: "Keep PRs small.",
    },
  ];
  const card =
    (onSave: Fn, list = rules, changes = history) =>
    () =>
      shown(() => CampaignRulesCard({ rules: list, history: changes, onSave: onSave as never }));

  it("shows on a rule that its agents are not sent it, and why", async () => {
    const failing = [
      { id: "R-1", text: "Keep PRs small.", updatedAt: "", problem: "A rule cannot have a line." },
      { id: "R-2", text: "Ask first.", updatedAt: "" },
    ];
    const view = await card(vi.fn(), failing, [])();
    const notice = elements(view).find((each) => each.props.title === "Not sent to agents");
    expect(notice?.props.message).toBe("A rule cannot have a line. Edit or delete it.");
    expect(elements(view).filter((each) => each.props.title === "Not sent to agents")).toHaveLength(
      1,
    );
  });

  it("A-011: says when there are none, and adds one", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const show = card(save, [], []);
    expect(words(await show())).toContain("No campaign rules");
    await click(await show(), "Add");
    type(await show(), "New rule", "Keep PRs small.");
    await click(await show(), "Save");
    expect(save).toHaveBeenCalledWith({ action: "create", text: "Keep PRs small." });
  });

  it("REQ-002: edits a rule in place and deletes one, each from the text shown", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const show = card(save);
    const view = await show();
    expect(words(view)).toContain("Keep PRs small.");
    const edit = elements(view).find((each) => each.props["aria-label"] === "Edit rule 1");
    ((edit as Node).props.onClick as Fn)();
    expect(button(await show(), "Save")?.props.disabled).toBe(true);
    type(await show(), "Rule text", "Keep PRs under 400 lines.");
    await click(await show(), "Save");
    expect(save).toHaveBeenLastCalledWith({
      action: "update",
      ruleId: "R-1",
      text: "Keep PRs under 400 lines.",
      expected: "Keep PRs small.",
    });
  });

  it("saves an edit against the text it was opened from, not the text shown since", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    let list = rules;
    const show = () =>
      shown(() => CampaignRulesCard({ rules: list, history: [], onSave: save as never }));
    const edit = elements(await show()).find((each) => each.props["aria-label"] === "Edit rule 1");
    ((edit as Node).props.onClick as Fn)();
    // A refresh brings the rule as someone else saved it meanwhile.
    list = [{ id: "R-1", text: "Keep PRs tiny.", updatedAt: "" }];
    type(await show(), "Rule text", "Keep PRs under 400 lines.");
    await click(await show(), "Save");
    expect(save).toHaveBeenLastCalledWith({
      action: "update",
      ruleId: "R-1",
      text: "Keep PRs under 400 lines.",
      expected: "Keep PRs small.",
    });
  });

  it("keeps the typed text in a notice when the rule being edited is gone", async () => {
    let list = rules;
    const show = () =>
      shown(() => CampaignRulesCard({ rules: list, history: [], onSave: vi.fn() as never }));
    const edit = elements(await show()).find((each) => each.props["aria-label"] === "Edit rule 1");
    ((edit as Node).props.onClick as Fn)();
    type(await show(), "Rule text", "Keep PRs under 400 lines.");
    list = [];
    const gone = await show();
    const notice = elements(gone).find((each) => each.props.title === "This rule was deleted");
    expect(notice?.props.message).toContain("Keep PRs under 400 lines.");
    // Nothing else is held up while the notice shows.
    expect(button(gone, "Add")?.props.disabled).toBe(false);
    // Add starts a new rule and keeps the notice, with the text, until it is dismissed.
    await click(gone, "Add");
    const adding = await show();
    expect(field(adding, "New rule").props.value).toBe("");
    const kept = elements(adding).find((each) => each.props.title === "This rule was deleted");
    expect(kept?.props.message).toContain("Keep PRs under 400 lines.");
    ((kept as Node).props.action as { onClick(): void }).onClick();
    await click(await show(), "Cancel");
    const after = await show();
    expect(elements(after).some((each) => each.props.title === "This rule was deleted")).toBe(
      false,
    );
    expect(words(after)).toContain("No campaign rules");
  });

  it("the delete dialog follows its rule by id across a refresh, and closes when it goes", async () => {
    let list = [{ id: "R-0", text: "First.", updatedAt: "" }, ...rules];
    const show = () =>
      shown(() => CampaignRulesCard({ rules: list, history: [], onSave: vi.fn() as never }));
    const remove = elements(await show()).find(
      (each) => each.props["aria-label"] === "Delete rule 2",
    );
    ((remove as Node).props.onClick as Fn)();
    // A refresh brings new objects for the same rules.
    list = list.map((rule) => ({ ...rule }));
    expect(elements(await show()).find((each) => each.type === Modal)?.props.title).toBe(
      "Delete rule 2?",
    );
    list = list.filter(({ id }) => id !== "R-1");
    expect(elements(await show()).some((each) => each.type === Modal)).toBe(false);
  });

  it("asks before deleting a rule, and deletes only on Delete", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const show = card(save);
    const ask = async () => {
      const remove = elements(await show()).find(
        (each) => each.props["aria-label"] === "Delete rule 1",
      );
      ((remove as Node).props.onClick as Fn)();
      const modal = elements(await show()).find((each) => each.type === Modal);
      if (!modal) throw new Error("No confirmation");
      return modal;
    };
    const first = await ask();
    expect(first.props.title).toBe("Delete rule 1?");
    expect(words(first)).toContain("Keep PRs small.");
    expect(save).not.toHaveBeenCalled();
    await click(first.props.footer, "Cancel");
    expect(elements(await show()).some((each) => each.type === Modal)).toBe(false);
    expect(save).not.toHaveBeenCalled();
    await click((await ask()).props.footer, "Delete");
    expect(save).toHaveBeenLastCalledWith({
      action: "delete",
      ruleId: "R-1",
      expected: "Keep PRs small.",
    });
    expect(elements(await show()).some((each) => each.type === Modal)).toBe(false);
  });

  it("keeps the draft and says why a save failed, and cancels", async () => {
    const save = vi.fn().mockRejectedValue(new Error("A rule is at most 1000 characters"));
    const show = card(save, [], []);
    await click(await show(), "Add");
    type(await show(), "New rule", "x");
    await click(await show(), "Save");
    const failed = await show();
    expect(notices(failed)).toEqual([[undefined, "A rule is at most 1000 characters."]]);
    expect(field(failed, "New rule").props.value).toBe("x");
    await click(failed, "Cancel");
    expect(words(await show())).toContain("No campaign rules");
  });

  it("puts Add and History above the rules, so a long list never hides them", async () => {
    const many = [1, 2, 3, 4].map((n) => ({ id: `R-${n}`, text: `Rule ${n}`, updatedAt: "" }));
    const view = await card(vi.fn(), many)();
    const order = elements(view)
      .map((each) =>
        each.type === "ol"
          ? "list"
          : typeof each.props.onHeadingClick === "function"
            ? "history"
            : words(each) === "Add" && "onClick" in each.props
              ? "add"
              : undefined,
      )
      .filter(Boolean);
    expect(order.slice(0, 3)).toEqual(["add", "history", "list"]);
  });

  it("A-012: lists the history newest first, naming who made each change", async () => {
    const show = card(vi.fn());
    const item = elements(await show()).find(
      (each) => typeof each.props.onHeadingClick === "function",
    );
    expect(item?.props.title).toBe("History (2)");
    ((item as Node).props.onHeadingClick as Fn)({ isOpen: true });
    const opened = elements(await show()).find(
      (each) => typeof each.props.onHeadingClick === "function",
    );
    expect(opened?.props.open).toBe(true);
    expect(words(opened)).toMatch(
      /Changed .*Approved with edits, proposed by Researcher.*Added .*You/s,
    );
    expect(changeSource({ source: "approved", agent: "Work Owner" })).toBe(
      "Approved, proposed by Work Owner",
    );
    expect(changeSource({ source: "approved" })).toBe("Approved, proposed by an agent");
  });
});
