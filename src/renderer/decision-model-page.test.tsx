import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DecisionModelPage, decisionQuestion } from "./decision-model-page.js";

it("builds a choice question from one option on each line", () => {
  expect(
    decisionQuestion("choice", " What next? ", "retry: run it again\n\n escalate \nfix: a: b"),
  ).toEqual({
    id: "question",
    type: "choice",
    instructions: "What next?",
    options: [
      { label: "retry", description: "run it again" },
      { label: "escalate" },
      { label: "fix", description: "a: b" },
    ],
  });
});

it("builds score and yes-or-no questions", () => {
  expect(decisionQuestion("score", "How urgent?", "low\nhigh")).toEqual({
    id: "question",
    type: "score",
    instructions: "How urgent?",
    levels: ["low", "high"],
  });
  expect(decisionQuestion("boolean", "Did it fail?", "ignored")).toEqual({
    id: "question",
    type: "boolean",
    instructions: "Did it fail?",
  });
});

it("explains what an incomplete form needs", () => {
  expect(decisionQuestion("choice", " ", "a\nb")).toBe("Enter a question.");
  expect(decisionQuestion("choice", "Which?", "only")).toBe(
    "Enter 2 to 20 options, one on each line.",
  );
  expect(decisionQuestion("score", "Which?", "")).toBe("Enter 2 to 20 levels, one on each line.");
  expect(decisionQuestion("choice", "Which?", "a\n: text")).toBe(
    "Each option needs a label before the colon.",
  );
  expect(decisionQuestion("choice", "Which?", "a: x\na: y")).toBe(
    "Each option needs a different label.",
  );
});

it("renders a labelled form that says the page is a manual test", () => {
  const never = () => new Promise<never>(() => {});
  const html = renderToStaticMarkup(
    <DecisionModelPage
      api={{ decisionStatus: never, runDecision: never, cancelDecision: never }}
    />,
  );
  expect(html).toContain("Decision Model");
  expect(html).toContain("no Code60 function uses these answers");
  for (const label of [
    "Text to decide about",
    "Answer type",
    "Question",
    "Options, one on each line",
  ])
    expect(html).toContain(label);
  expect(html).toContain("Decide");
  expect(html).not.toContain("Cancel");
});
