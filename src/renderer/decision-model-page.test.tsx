import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
  DecisionAnswerView,
  DecisionModelPage,
  decisionQuestion,
  decisionStateLabel,
  requestDecision,
} from "./decision-model-page.js";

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
  // Packages leave the model out, so the page must not call it bundled.
  expect(html).toContain("<dt>Model</dt>");
  expect(html).not.toContain("Bundled model");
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

const shared = { id: "question", confidence: 0.4321, actProbability: 0.9, stateTruncated: false };

it("shows a choice with the probability of each option", () => {
  const html = renderToStaticMarkup(
    <DecisionAnswerView
      answer={{
        ...shared,
        type: "choice",
        choice: "fix",
        probabilities: [
          { label: "retry", probability: 0.1744 },
          { label: "fix", probability: 0.7499 },
        ],
      }}
    />,
  );
  expect(html).toContain("Answer: fix");
  expect(html).toContain("<caption>Probability of each answer</caption>");
  expect(html).toContain('<th scope="row">retry</th><td>17.4%</td>');
  expect(html).toContain('<th scope="row">fix</th><td>75.0%</td>');
  expect(html).toContain("<dt>Confidence</dt><dd>43.2%</dd>");
  expect(html).toContain("<dd>90.0%</dd>");
  expect(html).not.toContain("did not read the end");
});

it("shows a score as an expected level with numbered levels", () => {
  const html = renderToStaticMarkup(
    <DecisionAnswerView
      answer={{
        ...shared,
        type: "score",
        score: 1.5,
        probabilities: [
          { label: "low", probability: 0.25 },
          { label: "high", probability: 0.75 },
        ],
      }}
    />,
  );
  expect(html).toContain("Expected level: 1.50 (levels start at 0)");
  expect(html).toContain('<th scope="col">Level</th>');
  expect(html).toContain('<th scope="row">1: high</th><td>75.0%</td>');
});

it("shows yes and no, and says when the end of the text was not read", () => {
  const answer = { ...shared, type: "boolean" as const, stateTruncated: true };
  const yes = renderToStaticMarkup(
    <DecisionAnswerView answer={{ ...answer, probability: 0.879 }} />,
  );
  expect(yes).toContain("Answer: Yes");
  expect(yes).toContain('<th scope="row">Yes</th><td>87.9%</td>');
  expect(yes).toContain('<th scope="row">No</th><td>12.1%</td>');
  expect(yes).toContain(
    '<p role="status">The text was too long. The model did not read the end of it.</p>',
  );
  expect(
    renderToStaticMarkup(<DecisionAnswerView answer={{ ...answer, probability: 0.2 }} />),
  ).toContain("Answer: No");
});

const form = {
  state: "The tests failed.",
  type: "boolean" as const,
  instructions: "Failed?",
  entries: "",
};

it("sends the form as one question and returns the result", async () => {
  const sent: unknown[] = [];
  const result = { requestId: "id", model: "Laya", answers: [], inputTokens: 9, milliseconds: 3 };
  const outcome = await requestDecision(
    {
      runDecision: async (request) => {
        sent.push(request);
        return result;
      },
    },
    "id",
    form,
  );
  expect(outcome).toEqual({ result });
  expect(sent).toEqual([
    {
      requestId: "id",
      state: "The tests failed.",
      questions: [{ id: "question", type: "boolean", instructions: "Failed?" }],
    },
  ]);
});

it("does not call the model for an incomplete form and reports a failed decision", async () => {
  let calls = 0;
  const api = {
    runDecision: async () => {
      calls++;
      throw new Error("Wait for the current decision or cancel it.");
    },
  };
  expect(await requestDecision(api, "id", { ...form, instructions: "" })).toEqual({
    error: "Enter a question.",
  });
  expect(await requestDecision(api, "id", { ...form, state: " " })).toEqual({
    error: "Enter the text to decide about.",
  });
  expect(calls).toBe(0);
  expect(await requestDecision(api, "id", form)).toEqual({
    error: "Wait for the current decision or cancel it.",
  });
});

it("says the model is not installed and names the script that adds it", () => {
  expect(decisionStateLabel({ available: false, loaded: false })).toBe(
    "Not installed. In a source checkout, run npm run prepare:decision-model.",
  );
  expect(decisionStateLabel({ available: true, loaded: false })).toMatch(/^Not loaded\./);
  expect(decisionStateLabel({ available: true, loaded: true })).toBe("Loaded in memory");
});
