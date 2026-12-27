import { describe, expect, it } from "vitest";
import { DECISION_ANSWER_HEADING, DECISION_ANSWER_RULE, personWords } from "./decisions.js";
import { mcpToolsForRole } from "./mcp-tools.js";
import { parseAskOptions, renderOptionsAnswer, renderOptionsDelegated } from "./option-cards.js";

const options = [{ label: "CSV", recommended: true }, { label: "JSON" }];
const format = { label: "Format", question: "Which format?", answer: "one" as const, options };
const columns = { label: "Columns", question: "Which?", answer: "several" as const, options };
const name = { label: "Name", question: "What name?", answer: "text" as const };
const card = { title: "Export", questions: [format, columns, name] };
const id = "0d4f7c1e-2b3a-4c5d-8e6f-7a8b9c0d1e2f";
const answered = { ...card, id };
const single = { id, title: "T", questions: [format] };
/** The frame every answer on a card has: its heading, whose answer it is, and the decision. */
const framed = (subject: string, ...lines: string[]) =>
  [DECISION_ANSWER_HEADING, DECISION_ANSWER_RULE, `Decision ${id}: ${subject}`, ...lines].join(
    "\n",
  );

describe("code60_ask_options", () => {
  it("is offered to every orchestrator", () => {
    for (const role of ["relay", "assistant", "campaign-assistant", "work-owner", "project"])
      expect(mcpToolsForRole(role as never).map((tool) => tool.name)).toContain(
        "code60_ask_options",
      );
  });

  it("takes a card, a replacement for an open one, or takes one back", () => {
    expect(parseAskOptions(card)).toEqual(card);
    expect(parseAskOptions({ ...card, replace: id })).toEqual({ ...card, replace: id });
    const withdraw = "6f3c2a10-4b7e-4d21-9c8a-1e5d7b0f2a43";
    expect(parseAskOptions({ withdraw })).toEqual({ withdraw });
    expect(() => parseAskOptions({ ...card, withdraw })).toThrow();
  });

  it.each([
    [[], "questions"],
    [[{ ...format, options: undefined }], "give the options to pick one from"],
    [[{ ...name, options }], "a text answer has no options"],
    [[{ ...format, options: [{ label: "CSV" }, { label: "csv" }] }], "its own label"],
    [[format, { ...name, label: "format" }], "each question needs its own label"],
    [
      [{ ...format, options: options.map((each) => ({ ...each, recommended: true })) }],
      "recommend at most one",
    ],
    [Array.from({ length: 6 }, (_, index) => ({ ...name, label: `N${index}` })), "questions"],
  ])("refuses questions that cannot be shown (%#)", (questions, message) => {
    expect(() => parseAskOptions({ title: "Export", questions })).toThrow(message);
  });
});

describe("the answer on a card", () => {
  it("names the card, each question with its answer, and keeps the person's words apart", () => {
    expect(
      renderOptionsAnswer(answered, [
        { picked: [], text: "XML" },
        { picked: [1, 0], text: "Totals" },
        { picked: [], text: "orders.csv" },
      ]),
    ).toBe(
      framed(
        "Export",
        "- Format: in the person's own words, below",
        "- Columns: CSV, JSON, and in the person's own words, below",
        "- Name: in the person's own words, below",
        personWords("Format", "XML"),
        personWords("Columns", "Totals"),
        personWords("Name", "orders.csv"),
      ),
    );
    expect(renderOptionsAnswer(single, [{ picked: [0] }])).toBe(
      framed("Which format?", "Answer: CSV"),
    );
  });

  it("says You decide only for the button that says it", () => {
    expect(renderOptionsDelegated(answered)).toBe(
      framed("Export", "Answer: You decide. The person leaves this decision to you."),
    );
    // Nothing reads as a skip or tells the agent to use its own judgment by accident.
    expect(renderOptionsDelegated(answered)).not.toContain("Skipped");
  });

  it.each([
    [[{ picked: [] }]],
    [[{ picked: [2] }]],
    [[{ picked: [0, 1] }]],
    [[{ picked: [0], text: "XML" }]],
    [[{ picked: [0] }, { picked: [0] }]],
  ])("refuses answers that do not fit (%#)", (answers) => {
    expect(() => renderOptionsAnswer(single, answers)).toThrow();
  });
});
