import { describe, expect, it } from "vitest";
import {
  DECISION_ANSWER_HEADING,
  DECISION_ANSWER_RULE,
  DECISION_KIND_LABELS,
  DECISION_KINDS,
  decisionAnswerSummary,
  decisionRefSchema,
  isDecisionAnswerText,
  OWN_WORDS_BELOW,
  orderDecisions,
  personWords,
  renderDecisionAnswer,
  waitedLabel,
} from "./decisions.js";

describe("one decision record", () => {
  it("names every kind of ask for the person", () => {
    for (const kind of DECISION_KINDS) expect(DECISION_KIND_LABELS[kind]).not.toBe("");
  });

  it("takes only a known kind and outcome, and no field a page could add", () => {
    const ref = { id: "c", kind: "options", title: "Export", outcome: "answered" };
    expect(decisionRefSchema.parse({ ...ref, reopens: true })).toEqual({ ...ref, reopens: true });
    expect(() => decisionRefSchema.parse({ ...ref, kind: "survey" })).toThrow();
    expect(() => decisionRefSchema.parse({ ...ref, outcome: "skipped" })).toThrow();
    expect(() => decisionRefSchema.parse({ ...ref, reopens: false })).toThrow();
    expect(() => decisionRefSchema.parse({ ...ref, text: "anything" })).toThrow();
  });
});

describe("the order decisions are shown in", () => {
  const at = (id: string, askedAt?: string) => ({ id, askedAt });

  it("puts the oldest ask first, whatever store it came from", () => {
    const ordered = orderDecisions([
      at("card", "2026-12-20T10:05:00.000Z"),
      at("question", "2026-12-20T10:00:00.000Z"),
      at("rule", "2026-12-20T10:02:00.000Z"),
    ]);
    expect(ordered.map(({ id }) => id)).toEqual(["question", "rule", "card"]);
  });

  it("keeps the given order for equal times, and puts an ask without a time last", () => {
    const same = "2026-12-20T10:00:00.000Z";
    const ordered = orderDecisions([
      at("untimed"),
      at("first", same),
      at("unreadable", "yesterday"),
      at("second", same),
    ]);
    expect(ordered.map(({ id }) => id)).toEqual(["first", "second", "untimed", "unreadable"]);
  });

  it("says how long an ask has waited", () => {
    const now = Date.parse("2026-12-20T12:00:00.000Z");
    expect(waitedLabel("2026-12-20T11:59:40.000Z", now)).toBe("just now");
    expect(waitedLabel("2026-12-20T11:55:00.000Z", now)).toBe("5 min ago");
    expect(waitedLabel("2026-12-20T09:00:00.000Z", now)).toBe("3 h ago");
    expect(waitedLabel("2026-12-18T12:00:00.000Z", now)).toBe("2 d ago");
    // A clock that is behind never shows a time in the future.
    expect(waitedLabel("2026-12-20T12:05:00.000Z", now)).toBe("just now");
    expect(waitedLabel(undefined, now)).toBe("");
    expect(waitedLabel("soon", now)).toBe("");
  });
});

describe("the answer an agent gets", () => {
  const text = renderDecisionAnswer({
    id: "q-1",
    subject: "Which format?",
    answer: ["Answer: CSV"],
    words: [{ label: "The person wrote", text: "Keep the header row." }],
    reports: ["The file changed after it was shown."],
  });

  it("names the decision, and keeps the person's words apart from Code60's reports", () => {
    expect(text).toBe(
      [
        DECISION_ANSWER_HEADING,
        DECISION_ANSWER_RULE,
        "Decision q-1: Which format?",
        "Answer: CSV",
        personWords("The person wrote", "Keep the header row."),
        "Code60 reports: The file changed after it was shown.",
      ].join("\n"),
    );
    // Only what the person typed sits between the marks for their own words.
    expect(personWords("Note", "Yes")).toBe(
      "Note:\n--- Person's own words ---\nYes\n--- End of person's own words ---",
    );
  });

  it("is recognized by its heading only at the start of a message", () => {
    expect(isDecisionAnswerText(text)).toBe(true);
    expect(isDecisionAnswerText(`Please read this:\n${text}`)).toBe(false);
    expect(isDecisionAnswerText(DECISION_ANSWER_HEADING)).toBe(false);
  });

  it("is shown in a transcript without the frame that is there for the agent", () => {
    expect(decisionAnswerSummary(text)).toEqual({
      subject: "Which format?",
      lines: [
        "Answer: CSV",
        "The person wrote: Keep the header row.",
        "Code60 reports: The file changed after it was shown.",
      ],
    });
    expect(decisionAnswerSummary("Which format? CSV")).toBeNull();
  });

  it("reads the person's own words back into the answer line they belong to", () => {
    const answered = renderDecisionAnswer({
      id: "c-1",
      subject: "Export",
      answer: [
        `- Columns: Order number, and ${OWN_WORDS_BELOW}`,
        "- Runs: In the background",
        `- File name: ${OWN_WORDS_BELOW}`,
      ],
      words: [
        { label: "Columns", text: "Refunds" },
        { label: "File name", text: "orders.csv\nor orders.tsv" },
        { label: "Note", text: "Thanks." },
      ],
    });
    expect(decisionAnswerSummary(answered)?.lines).toEqual([
      "- Columns: Order number, Refunds",
      "- Runs: In the background",
      "- File name: orders.csv",
      "or orders.tsv",
      // Words no line points to keep their own line.
      "Note: Thanks.",
    ]);
  });
});
