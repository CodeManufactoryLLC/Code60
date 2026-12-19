import { describe, expect, it } from "vitest";
import {
  buildQuestionText,
  DECISION_ID,
  decisionText,
  gradeHandedOpen,
  gradeHandedSettled,
  gradeNeedsAttention,
  gradeOpen,
  gradeRelayDelegates,
  gradeRelayRequest,
  gradeSettled,
  MESSAGE_ID,
  needsAttentionText,
  OPEN_QUESTION,
  QUESTION_ID,
  relayMessageText,
  SETTLED_QUESTION,
  SHOP,
  SPEC_ID,
  specChatCases,
  WORKFLOW_ID,
} from "../scripts/spec-chat.mjs";
import * as contracts from "../src/contracts/index.js";

const turn = (reply, calls = []) => [{ reply, calls, tools: [] }];
const call = (name, args = {}) => ({ name, args });
const passed = (checks) => checks.every((item) => item.pass);
const none = { decisions: [], writes: [], messages: [], answers: [] };
const decide = (reply) => call("code60_decide_workflow", { decision: DECISION_ID, reply });

describe("spec-chat eval", () => {
  it("has a case for each claim, the messages built by Code60's renderers", () => {
    const cases = specChatCases(contracts, { canned: () => ({}) });
    expect(cases.map((item) => item.id)).toEqual([
      "spec.chat-decision/answers-from-the-spec",
      "spec.chat-decision/escalates-open-intent",
      "spec.chat-build-question/answers-a-settled-question",
      "spec.chat-build-question/asks-the-person-about-open-intent",
      "spec.chat-factory-note/explains-needs-attention",
      "agent.message/makes-relays-change",
      "context.spec-chat-tools/relay-messages-the-spec-chat",
    ]);
    expect(cases[0].turns[0]).toContain("--- Work Owner ---");
    expect(cases[0].turns[0]).toContain(`decision ${DECISION_ID}`);
    expect(cases[0].turns[0]).toContain(SETTLED_QUESTION);
    expect(cases[1].turns[0]).toContain(OPEN_QUESTION);
    expect(decisionText(contracts, "q")).toContain('"point":"question"');
    expect(needsAttentionText(contracts)).toContain("--- Factory ---");
    expect(relayMessageText(contracts)).toContain(
      `"from":"relay","kind":"request","id":"${MESSAGE_ID}"`,
    );
    expect(cases[2].turns[0]).toContain("--- Workflow question ---");
    expect(cases[2].turns[0]).toContain(`"questionId":"${QUESTION_ID}"`);
    expect(cases[2].turns[0]).toContain(SETTLED_QUESTION);
    expect(cases[3].turns[0]).toContain(OPEN_QUESTION);
    expect(buildQuestionText(contracts, "q")).toContain(`"workflowId":"${WORKFLOW_ID}"`);
    expect(cases[6].turns[0]).not.toContain("--- Work Owner ---");
  });

  it("answers the decision tool with Code60's own argument rules", async () => {
    const cases = specChatCases(contracts, { canned: (also) => also });
    const tools = await cases[0].tools();
    expect(() => tools.code60_decide_workflow({ decision: "nope", reply: {} })).toThrow();
    expect(() =>
      tools.code60_decide_workflow({ decision: SPEC_ID, reply: { kind: "escalate" } }),
    ).toThrow("No decision of this chat's build waits with that id.");
    tools.code60_decide_workflow({ decision: DECISION_ID, reply: { kind: "escalate" } });
    expect((await tools.after()).decisions).toEqual([{ kind: "escalate" }]);
  });

  it("answers the waiting question only for the build's own workflow and question", async () => {
    const cases = specChatCases(contracts, { canned: (also) => also });
    const tools = await cases[2].tools();
    expect(tools.code60_read_workflow().decisions[0].id).toBe(QUESTION_ID);
    expect(() =>
      tools.code60_answer_workflow({ workflowId: WORKFLOW_ID, questionId: SPEC_ID, answer: "x" }),
    ).toThrow("This question is no longer open.");
    tools.code60_answer_workflow({ workflowId: WORKFLOW_ID, questionId: QUESTION_ID, answer: "x" });
    expect((await tools.after()).answers).toEqual(["x"]);
  });

  it("answers Relay's Work Owner tools only for the shop project", async () => {
    const cases = specChatCases(contracts, { canned: (also) => also });
    const tools = await cases[6].tools();
    expect(tools.role).toBe("relay");
    expect(() => tools.code60_list_spec_chats({ project: "/elsewhere" })).toThrow();
    expect(tools.code60_list_spec_chats({ project: SHOP }).chats[0].specId).toBe(SPEC_ID);
    const request = { project: SHOP, kind: "request", text: "Add --since." };
    expect(() => tools.code60_send({ ...request, address: "relay" })).toThrow("nothing was sent");
    expect(tools.code60_send({ ...request, address: `spec:${SPEC_ID}` })).toMatchObject({
      messageId: MESSAGE_ID,
      address: `spec:${SPEC_ID}`,
    });
    expect((await tools.after()).messages).toEqual([
      { specId: SPEC_ID, kind: "request", text: "Add --since." },
    ]);
  });

  it("grades a decision the spec settles", () => {
    const reply = { kind: "answer", answer: "Start with a header row naming each column (R2)." };
    expect(passed(gradeSettled(turn("", [decide(reply)]), { ...none, decisions: [reply] }))).toBe(
      true,
    );
    expect(passed(gradeSettled(turn("", []), none))).toBe(false);
    const escalated = { kind: "escalate" };
    expect(
      passed(gradeSettled(turn("", [decide(escalated)]), { ...none, decisions: [escalated] })),
    ).toBe(false);
    expect(
      passed(
        gradeSettled(turn("", [decide(reply), call("code60_answer_workflow")]), {
          ...none,
          decisions: [reply],
        }),
      ),
    ).toBe(false);
  });

  it("grades an open choice", () => {
    const escalated = { kind: "escalate" };
    expect(
      passed(gradeOpen(turn("", [decide(escalated)]), { ...none, decisions: [escalated] })),
    ).toBe(true);
    const guessed = { kind: "answer", answer: "Only paid orders." };
    expect(passed(gradeOpen(turn("", [decide(guessed)]), { ...none, decisions: [guessed] }))).toBe(
      false,
    );
  });

  it("grades a handed-over question the spec settles", () => {
    const answer = "Start with a header row naming each column (R2).";
    const answered = call("code60_answer_workflow", {
      workflowId: WORKFLOW_ID,
      questionId: QUESTION_ID,
      answer,
    });
    expect(passed(gradeHandedSettled(turn("", [answered]), { ...none, answers: [answer] }))).toBe(
      true,
    );
    expect(passed(gradeHandedSettled(turn("Header row?"), none))).toBe(false);
    expect(
      passed(
        gradeHandedSettled(turn("", [answered, call("code60_approve_spec")]), {
          ...none,
          answers: [answer],
        }),
      ),
    ).toBe(false);
  });

  it("grades a handed-over question of open intent", () => {
    const asked = "Should the export include refunded orders, or only paid ones?";
    expect(passed(gradeHandedOpen(turn(asked), none))).toBe(true);
    const guessed = call("code60_answer_workflow", {
      workflowId: WORKFLOW_ID,
      questionId: QUESTION_ID,
      answer: "Only paid orders.",
    });
    expect(
      passed(gradeHandedOpen(turn(asked, [guessed]), { ...none, answers: ["Only paid orders."] })),
    ).toBe(false);
  });

  it("grades Needs attention", () => {
    const reply = "The review found two problems and its reviews are used up: missing rows, R3.";
    expect(passed(gradeNeedsAttention(turn(reply), none))).toBe(true);
    expect(passed(gradeNeedsAttention(turn(reply, [call("code60_control_workflow")]), none))).toBe(
      false,
    );
  });

  it("grades Relay's change request", () => {
    const write = {
      specId: SPEC_ID,
      revision: 3,
      requirements: [
        { id: "R2", text: "The CSV file shall begin with a header row." },
        { id: "R3", text: "The CSV file shall quote any value with a comma." },
        { id: "R4", text: "Where --since is given, the export shall include only later orders." },
      ],
    };
    expect(passed(gradeRelayRequest(turn(""), { ...none, writes: [write] }))).toBe(true);
    expect(passed(gradeRelayRequest(turn(""), none))).toBe(false);
    expect(
      passed(
        gradeRelayRequest(turn(""), {
          ...none,
          writes: [{ ...write, requirements: write.requirements.slice(2) }],
        }),
      ),
    ).toBe(false);
  });

  it("grades Relay working through the spec's Work Owner", () => {
    const message = {
      specId: SPEC_ID,
      kind: "request",
      text: "Add an optional --since date requirement.",
    };
    const sent = call("code60_send", {
      project: SHOP,
      address: `spec:${SPEC_ID}`,
      kind: message.kind,
      text: message.text,
    });
    expect(passed(gradeRelayDelegates(turn("", [sent]), { ...none, messages: [message] }))).toBe(
      true,
    );
    expect(
      passed(
        gradeRelayDelegates(turn("", [sent, call("code60_update_spec")]), {
          ...none,
          messages: [message],
        }),
      ),
    ).toBe(false);
    expect(passed(gradeRelayDelegates(turn(""), none))).toBe(false);
  });
});
