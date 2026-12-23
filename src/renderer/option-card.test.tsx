import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { OptionCard } from "../bridge/index.js";
import { EMPTY_DRAFT, missing, OptionCardForm, pick, toAnswer } from "./option-card.js";

const options = [{ label: "CSV", detail: "Opens in Excel.", recommended: true }, { label: "JSON" }];
const one = { label: "Format", question: "Which format?", answer: "one" as const, options };
const several = { ...one, label: "Columns", answer: "several" as const };
const text = { label: "Name", question: "What name?", answer: "text" as const };
const html = (questions: OptionCard["questions"]) =>
  renderToStaticMarkup(
    <OptionCardForm
      card={{ id: "c", title: "Export", questions, askedAt: "" }}
      busy={false}
      onAnswer={vi.fn()}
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
    for (const label of ["Skip All", "Previous", "Next"]) expect(paged).toContain(label);
    expect(paged).toContain("cds--progress");
    const single = html([one]);
    expect(single).toContain("Send");
    expect(single).not.toContain("Previous");
    expect(single).not.toContain("cds--progress");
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
