import { describe, expect, it } from "vitest";
import { mcpToolsForRole } from "./mcp-tools.js";
import { parseAskOptions, renderOptionsAnswer, renderOptionsSkipped } from "./option-cards.js";

const options = [{ label: "CSV", recommended: true }, { label: "JSON" }];
const format = { label: "Format", question: "Which format?", answer: "one" as const, options };
const columns = { label: "Columns", question: "Which?", answer: "several" as const, options };
const name = { label: "Name", question: "What name?", answer: "text" as const };
const card = { title: "Export", questions: [format, columns, name] };

describe("code60_ask_options", () => {
  it("is offered to every orchestrator", () => {
    for (const role of ["relay", "assistant", "workstream-assistant", "work-owner", "project"])
      expect(mcpToolsForRole(role as never).map((tool) => tool.name)).toContain(
        "code60_ask_options",
      );
  });

  it("takes a card, or takes one back", () => {
    expect(parseAskOptions(card)).toEqual(card);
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

describe("the person's message", () => {
  it("names each question with its answer, in order", () => {
    expect(
      renderOptionsAnswer(card, [
        { picked: [], text: "XML" },
        { picked: [1, 0], text: "Totals" },
        { picked: [], text: "orders.csv" },
      ]),
    ).toBe("Export\n- Format: XML\n- Columns: CSV, JSON, Totals\n- Name: orders.csv");
    expect(renderOptionsAnswer({ title: "T", questions: [format] }, [{ picked: [0] }])).toBe(
      "Which format?\nCSV",
    );
    expect(renderOptionsSkipped("Export")).toBe("Export\nSkipped. Use your own judgment.");
  });

  it.each([
    [[{ picked: [] }]],
    [[{ picked: [2] }]],
    [[{ picked: [0, 1] }]],
    [[{ picked: [0], text: "XML" }]],
    [[{ picked: [0] }, { picked: [0] }]],
  ])("refuses answers that do not fit (%#)", (answers) => {
    expect(() => renderOptionsAnswer({ title: "T", questions: [format] }, answers)).toThrow();
  });
});
