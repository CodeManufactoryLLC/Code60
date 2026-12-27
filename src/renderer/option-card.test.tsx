import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { OptionCard } from "../bridge/index.js";
import {
  carryDrafts,
  EMPTY_DRAFT,
  missing,
  OptionCardForm,
  pick,
  toAnswer,
} from "./option-card.js";

const options = [{ label: "CSV", detail: "Opens in Excel.", recommended: true }, { label: "JSON" }];
const one = { label: "Format", question: "Which format?", answer: "one" as const, options };
const several = { ...one, label: "Columns", answer: "several" as const };
const text = { label: "Name", question: "What name?", answer: "text" as const };
const html = (
  questions: OptionCard["questions"],
  card: Partial<OptionCard & { sending: true }> = {},
) =>
  renderToStaticMarkup(
    <OptionCardForm
      card={{ id: "c", title: "Export", questions, askedAt: "", ...card }}
      busy={false}
      onAnswer={vi.fn()}
      onTakeBack={vi.fn()}
    />,
  );

describe("option card", () => {
  it("uses radio buttons to pick one and checkboxes to pick several, with nothing picked", () => {
    const single = html([one]);
    expect(single.match(/type="radio"/g)).toHaveLength(3);
    expect(single).not.toContain('type="checkbox"');
    expect(html([several]).match(/type="checkbox"/g)).toHaveLength(3);
    expect(single).not.toContain("checked");
    expect(single).toContain("CSV (recommended)");
  });

  it("shows steps only when there is more than one question", () => {
    const paged = html([one, text]);
    for (const label of ["You decide", "Previous", "Next"]) expect(paged).toContain(label);
    expect(paged).toContain("cds--progress");
    const single = html([one]);
    expect(single).toContain("Send");
    expect(single).not.toContain("Previous");
    expect(single).not.toContain("cds--progress");
  });

  it("has no button that answers by accident: Not now sends nothing, You decide says so", () => {
    for (const card of [html([one]), html([one, text])]) {
      expect(card).not.toContain("Skip");
      expect(card).toContain("Not now");
      expect(card).toContain("You decide");
      expect(card).toContain("Tells the agent you leave this decision to it");
    }
  });

  it("shows an answered card as waiting to be sent, with a way to change the answer", () => {
    const sending = html([one], { sending: true });
    expect(sending).toContain("Answered. Your answer is sent when the current reply ends.");
    expect(sending).toContain("Change answer");
    // The questions are not offered again while the answer is on its way.
    expect(sending).not.toContain('type="radio"');
    expect(sending).not.toContain("You decide");
    // Once the agent is being handed the answer there is nothing left to take back.
    const handed = renderToStaticMarkup(
      <OptionCardForm
        card={{ id: "c", title: "Export", questions: [one], askedAt: "", sending: true }}
        busy={false}
        onAnswer={vi.fn()}
      />,
    );
    expect(handed).toContain("Answered. Your answer is being sent.");
    expect(handed).not.toContain("Change answer");
  });

  it("marks a card the agent replaced in place", () => {
    expect(html([one])).not.toContain("Updated");
    expect(html([one], { revisedAt: "2026-12-20T10:00:00.000Z" })).toContain("Updated");
  });

  it("keeps the drafts of questions that did not change when a card is replaced", () => {
    const csv = pick("one", EMPTY_DRAFT, 0);
    const named = { ...EMPTY_DRAFT, text: "orders.csv" };
    // The second question moved first, the first one changed, and a new one was added.
    const changed = { ...one, question: "Which file format?" };
    expect(carryDrafts([one, text], [csv, named], [text, changed, several])).toEqual([
      named,
      EMPTY_DRAFT,
      EMPTY_DRAFT,
    ]);
    // Different choices make it a different question, even under the same words.
    const fewer = { ...one, options: [{ label: "CSV" }, { label: "XML" }] };
    expect(carryDrafts([one], [csv], [fewer])).toEqual([EMPTY_DRAFT]);
    expect(carryDrafts([one], [csv], [one])).toEqual([csv]);
  });

  it("replaces a single pick, toggles several, and treats Other as a pick", () => {
    const csv = pick("one", EMPTY_DRAFT, 0);
    expect(pick("one", csv, 1).picked).toEqual([1]);
    expect(pick("one", csv, "other")).toMatchObject({ picked: [], other: true });
    const both = pick("several", pick("several", EMPTY_DRAFT, 0), 1);
    expect(both.picked).toEqual([0, 1]);
    expect(pick("several", both, 0).picked).toEqual([1]);
    expect(pick("several", both, "other")).toMatchObject({ picked: [0, 1], other: true });
  });

  it("needs an answer, and leaves out words under an Other that is no longer picked", () => {
    expect(missing(one, EMPTY_DRAFT)).toBe("Choose an answer.");
    expect(missing(text, { ...EMPTY_DRAFT, text: "  " })).toBe("Enter an answer.");
    const other = { picked: [], other: true, text: " XML " };
    expect(missing(one, other)).toBeUndefined();
    expect(toAnswer(one, other)).toEqual({ picked: [], text: "XML" });
    expect(toAnswer(one, pick("one", other, 0))).toEqual({ picked: [0] });
  });
});
