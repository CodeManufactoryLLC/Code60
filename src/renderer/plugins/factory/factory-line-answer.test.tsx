import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FactoryItem, WorkflowRecord } from "../../../bridge/index.js";
import type { LineRow } from "./factory-line.js";
import {
  LineAnswerContext,
  LineRowChoices,
  lineChoiceQuestion,
  lineHandedBack,
  lineItemRun,
  withoutBadge,
} from "./factory-line-answer.js";
import { QUESTION_WAITING } from "./factory-line-progress-review.js";

const specId = "9d6c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b";
const workflowId = "2a3b4c5d-6e7f-4a8b-9c0d-1e2f3a4b5c6d";
const questionId = "1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b";
const choices = [
  { id: "repair", label: "Repair the findings", detail: "Starts a repair and a review." },
  { id: "ready", label: "Back to Ready" },
];

function run(snapshot: object, extra: object = {}): WorkflowRecord {
  return {
    id: workflowId,
    origin: { kind: "factory", taskId: "t-1", specId, specRevision: 1 },
    snapshot: { tasks: [], accepted: [], attempts: [], ...snapshot },
    ...extra,
  } as unknown as WorkflowRecord;
}

const waiting = run({
  status: "paused",
  decisions: [{ id: questionId, text: "Your decision.", choices, taskIndex: 0, kind: "choice" }],
});
const answered = run({
  status: "completed",
  handedBack: { choice: "ready", label: "Back to Ready" },
});
const item = (asked: boolean) => ({ workflowId, asked }) as unknown as FactoryItem;

function row(fields: Partial<LineRow>): LineRow {
  return { specId, title: "Spec", ...fields } as unknown as LineRow;
}

function render(value: LineRow, runs: ReadonlyMap<string, WorkflowRecord>, answer = true) {
  return renderToStaticMarkup(
    <LineAnswerContext.Provider value={answer ? { answer: async () => {}, runs } : undefined}>
      <LineRowChoices row={value} />
    </LineAnswerContext.Provider>,
  );
}

describe("a build's stop question on its Factory line card", () => {
  it("finds the choice question a paused build waits on, and nothing else", () => {
    expect(lineChoiceQuestion(waiting)).toEqual({ workflowId, questionId, choices });
    expect(lineChoiceQuestion(undefined)).toBeUndefined();
    expect(lineChoiceQuestion(run({ status: "paused" }))).toBeUndefined();
    expect(
      lineChoiceQuestion(
        run({ status: "paused", decisions: [{ id: questionId, text: "Q", taskIndex: 0 }] }),
      ),
    ).toBeUndefined();
    expect(
      lineChoiceQuestion(
        run(
          {
            status: "paused",
            decisions: [{ id: questionId, text: "Q", choices, taskIndex: 0, kind: "choice" }],
          },
          { stopPending: true },
        ),
      ),
    ).toBeUndefined();
  });

  it("reads only the workflow of the build the spec's item names", () => {
    const runs = new Map([[specId, waiting]]);
    expect(lineItemRun(row({ item: item(true) }), runs)).toBe(waiting);
    expect(lineItemRun(row({ item: item(true), run: waiting }), new Map())).toBe(waiting);
    // An older build of the spec is not the one the item waits on.
    expect(
      lineItemRun(row({ item: { workflowId: "other", asked: true } as FactoryItem }), runs),
    ).toBeUndefined();
    expect(lineItemRun(row({}), runs)).toBeUndefined();
  });

  it("shows the choices as buttons with a note while the question is asked (REQ-1.1)", () => {
    const html = render(row({ item: item(true) }), new Map([[specId, waiting]]));
    expect(html).toContain(">Repair the findings</button>");
    expect(html).toContain('title="Starts a repair and a review."');
    expect(html).toContain(">Back to Ready</button>");
    expect(html).toContain("Note (optional)");
  });

  it("offers no choices where the line cannot answer, or the question is not asked", () => {
    const runs = new Map([[specId, waiting]]);
    expect(render(row({ item: item(true) }), runs, false)).toBe("");
    expect(render(row({ item: item(false) }), runs)).toBe("");
    expect(render(row({ item: item(true) }), new Map())).toBe("");
  });

  it("says the build was handed back with the step chosen, until the Factory takes it (REQ-3.1)", () => {
    const runs = new Map([[specId, answered]]);
    expect(render(row({ item: item(true) }), runs)).toContain(
      "Handed back to the Factory: Back to Ready",
    );
    expect(lineHandedBack(answered, item(true))).toBe("Handed back to the Factory: Back to Ready");
    // Once the Factory took the step, or without its item, the card says nothing more.
    expect(render(row({ item: item(false) }), runs)).toBe("");
    expect(lineHandedBack(answered, undefined)).toBeUndefined();
    expect(lineHandedBack(undefined, item(true))).toBeUndefined();
  });

  it("drops the Question waiting badge once the card says it was handed back", () => {
    const progress = { segments: [], caption: "Stopped", badge: QUESTION_WAITING, label: "x" };
    expect(withoutBadge(progress)).toEqual({ segments: [], caption: "Stopped", label: "x" });
  });
});
