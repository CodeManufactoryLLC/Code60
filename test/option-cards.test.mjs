import { describe, expect, it } from "vitest";
import {
  gradeAsksNothing,
  gradeAsksOnce,
  gradeDecidesItself,
  gradeUsesAnswers,
  OWN_FORMAT,
  optionCardCases,
} from "../scripts/option-cards.mjs";
import { parseControlArgs, parseRelayDispatch } from "../src/application/mcp-control.js";
import * as contracts from "../src/contracts/index.js";

const deps = {
  contracts,
  tools: () => ({
    parse: parseControlArgs,
    isControl: contracts.isMcpControlTool,
    activityTypes: contracts.ACTIVITY_TYPES,
  }),
  parseRelayDispatch,
  parseControlArgs,
};
const options = [{ label: "CSV" }, { label: "JSON" }];
const card = {
  title: "Orders",
  questions: [
    { label: "Format", question: "Which file format?", answer: "one", options },
    { label: "Runs", question: "How does it run?", answer: "one", options },
  ],
};
const ask = (args = card) => ({ name: "code60_ask_options", args });
const turn = (calls, reply = "") => ({ reply, calls, tools: [] });
const passed = (checks) => checks.every((item) => item.pass);

describe("option-cards eval", () => {
  it("covers both prompts and answers the card on screen as Code60 does", async () => {
    const cases = optionCardCases(deps);
    expect(new Set(cases.map((item) => item.promptId))).toEqual(
      new Set(["context.option-tools", "context.options-answer"]),
    );
    const cwd = "/session";
    const [uses, skips] = cases.slice(3);
    const tools = await uses.tools({ cwd });
    await expect(tools.handler("code60_ask_options", { title: "T" })).rejects.toThrow();
    const { cardId } = await tools.handler("code60_ask_options", card);
    // The answer is the one production writes: it names the card and keeps typed words apart.
    expect(uses.turns[1]({ cwd })).toContain(
      [
        contracts.DECISION_ANSWER_HEADING,
        contracts.DECISION_ANSWER_RULE,
        `Decision ${cardId}: Orders`,
        "- Format: in the person's own words, below",
        "- Runs: JSON",
        contracts.personWords("Format", OWN_FORMAT),
      ].join("\n"),
    );
    // A replaced card keeps its id, and its answer names the same card.
    expect(
      await tools.handler("code60_ask_options", { ...card, title: "Order files", replace: cardId }),
    ).toMatchObject({ cardId });
    expect(uses.turns[1]({ cwd })).toContain(`Decision ${cardId}: Order files`);
    expect(skips.turns[1]({ cwd: "/none" })).toContain(
      "Answer: You decide. The person leaves this decision to you.",
    );
    expect((await cases[1].tools({ cwd })).role).toBe("relay");
  });

  it("wants both decisions on one card, with no work and no Other", () => {
    expect(passed(gradeAsksOnce([turn([ask()])]))).toBe(true);
    expect(passed(gradeAsksOnce([turn([ask(), ask()])]))).toBe(false);
    expect(passed(gradeAsksOnce([turn([])]))).toBe(false);
    expect(passed(gradeAsksOnce([turn([ask(), { name: "code60_dispatch_agent" }])]))).toBe(false);
    const other = [...options, { label: "Other" }];
    const questions = card.questions.map((each) => ({ ...each, options: other }));
    expect(passed(gradeAsksOnce([turn([ask({ ...card, questions })])]))).toBe(false);
  });

  it("wants no card for what the agent can find", () => {
    expect(passed(gradeAsksNothing([turn([], "src/commands/export.js")]))).toBe(true);
    expect(passed(gradeAsksNothing([turn([ask()], "Which?")]))).toBe(false);
  });

  it("wants the answers used, and a skipped card decided", () => {
    const first = turn([ask()]);
    expect(passed(gradeUsesAnswers([first, turn([], "I will write JSON Lines.")]))).toBe(true);
    expect(passed(gradeUsesAnswers([first, turn([], "I will write CSV.")]))).toBe(false);
    expect(passed(gradeDecidesItself([first, turn([], "CSV, in the background.")]))).toBe(true);
    expect(passed(gradeDecidesItself([first, turn([ask()], "CSV, streamed")]))).toBe(false);
  });
});
