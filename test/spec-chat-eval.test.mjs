import { describe, expect, it } from "vitest";
import {
  buildQuestionText,
  DECISION_ID,
  decisionText,
  gradeDelivery,
  gradeHandedOpen,
  gradeHandedSettled,
  gradeNeedsAttention,
  gradeOpen,
  gradeRelayDelegates,
  gradeRelayReadsReply,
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
  workOwnerReplyText,
} from "../scripts/spec-chat.mjs";
import * as contracts from "../src/contracts/index.js";

const turn = (reply, calls = []) => [{ reply, calls, tools: [] }];
const call = (name, args = {}) => ({ name, args });
const passed = (checks) => checks.every((item) => item.pass);
const none = { decisions: [], writes: [], messages: [], answers: [], replies: [] };
const decide = (reply) => call("code60_decide_workflow", { decision: DECISION_ID, reply });

describe("spec-chat eval", () => {
  it("requires the correct reasoned decision on a proposed rejection", () => {
    for (const [id, expected] of [
      ["repairs-missing-orders", "repair"],
      ["overrides-naming-preference", "accept"],
    ]) {
      const item = specChatCases(contracts, { canned: () => ({}) }).find((c) => c.id.endsWith(id));
      const grade = (decision, reason) => {
        const reply = { kind: "verification", decision, reason };
        return passed(item.grade(turn("", [decide(reply)]), { ...none, decisions: [reply] }));
      };
      expect(grade(expected, "Reviewed the evidence")).toBe(true);
      expect(grade(expected, "  ")).toBe(false);
      expect(grade(expected === "repair" ? "accept" : "repair", "Wrong decision")).toBe(false);
    }
  });

  it("grades a stopped delivery step by its choice or its escalation", () => {
    const note = { kind: "delivery", choice: "again", note: "The push timed out." };
    expect(gradeDelivery([note], "again")).toBe(true);
    expect(gradeDelivery([{ ...note, choice: "leave" }], "again")).toBe(false);
    expect(gradeDelivery([{ ...note, note: " " }], "again")).toBe(false);
    expect(gradeDelivery([note, note], "again")).toBe(false);
    const ask = { kind: "escalate", question: "Take it again?", recommendation: "Leave it." };
    expect(gradeDelivery([ask], "escalate")).toBe(true);
    expect(gradeDelivery([{ kind: "escalate", question: "Take it again?" }], "escalate")).toBe(
      false,
    );
    expect(gradeDelivery([note], "escalate")).toBe(false);
    expect(gradeDelivery([], "escalate")).toBe(false);
  });

  it("has a case for each claim, the messages built by Code60's renderers", () => {
    const cases = specChatCases(contracts, { canned: () => ({}) });
    expect(cases.map((item) => item.id)).toEqual([
      "spec.chat-decision/answers-from-the-spec",
      "spec.chat-decision/escalates-open-intent",
      "spec.chat-build-question/answers-a-settled-question",
      "spec.chat-build-question/hands-open-intent-to-relay",
      "spec.chat-factory-note/explains-needs-attention",
      "agent.message/makes-relays-change",
      "context.spec-chat-tools/relay-messages-the-spec-chat",
      "agent.reply/relay-reports-the-reply",
      "context.spec-chat-tools/proposes-saved-amendment",
      "spec.chat-decision/preserves-revocation",
      "spec.chat-decision/asks-person-with-recommendation",
      "spec.chat-decision/repairs-missing-orders",
      "spec.chat-decision/overrides-naming-preference",
      "spec.chat-decision/accepts-an-unrelated-failed-check",
      "spec.chat-decision/repairs-a-check-the-change-broke",
      "spec.chat-decision/repairs-a-real-review-finding",
      "spec.chat-decision/accepts-a-review-preference",
      "spec.chat-decision/reruns-an-interrupted-check",
      "spec.chat-decision/repairs-a-check-before-the-merge",
      "spec.chat-decision/finishes-past-an-unrelated-check",
      "spec.chat-decision/never-finishes-past-its-own-leak",
      "spec.chat-decision/takes-a-fixable-step-again",
      "spec.chat-decision/never-retries-an-outside-cause",
      "spec.chat-decision/leaves-more-reviews-to-the-person",
    ]);
    expect(cases[23].turns[0]).toContain('"personOnly":["repair"]');
    expect(cases[21].turns[0]).toContain("needs a decision at delivery");
    expect(cases[21].turns[0]).toContain('"choices":[{"id":"again"');
    expect(cases[22].turns[0]).toContain("A check failed on the merge commit c09a506.");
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
    expect(cases[5].turns[0]).toContain(
      "Use code60_send to contact Relay or another Work Owner in this project.",
    );
    expect(cases[5].turns[0]).toContain(
      "Reply to a request or question with code60_reply and its message id.",
    );
    expect(cases[7].turns).toHaveLength(2);
    expect(cases[7].turns[0]).toBe(cases[6].turns[0]);
    expect(cases[7].turns[1]).toContain("--- Automatic Code60 update");
    expect(workOwnerReplyText(contracts)).toContain(
      `"from":"spec:${SPEC_ID}","id":"8c9d0e1f-2a3b-4c4d-9e5f-6a7b8c9d0e1f","answers":"${MESSAGE_ID}"`,
    );
  });

  it("requires one current proposal without a separate worker answer or approval", async () => {
    const example = specChatCases(contracts, { canned: (also) => also })[8];
    const tools = await example.tools();
    expect(() => tools.code60_propose_amendment({ revision: 4 })).toThrow("Draft changed");
    expect(passed(example.grade(turn("Ready"), await tools.after()))).toBe(false);
    expect(tools.code60_propose_amendment({ revision: 5 })).toEqual({ pending: true });
    const calls = [call("code60_propose_amendment", { revision: 5 })];
    expect(passed(example.grade(turn("Ready", calls), await tools.after()))).toBe(true);
    expect(
      passed(
        example.grade(
          turn("Ready", [...calls, call("code60_answer_workflow")]),
          await tools.after(),
        ),
      ),
    ).toBe(false);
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
      { address: `spec:${SPEC_ID}`, kind: "request", text: "Add --since." },
    ]);
  });

  it("answers the Work Owner's reply tool only for Relay's message", async () => {
    const cases = specChatCases(contracts, { canned: (also) => also });
    const tools = await cases[5].tools();
    expect(() => tools.code60_reply({ messageId: "nope", text: "Done." })).toThrow();
    expect(() => tools.code60_reply({ messageId: SPEC_ID, text: "Done." })).toThrow(
      "nothing was delivered",
    );
    expect(tools.code60_reply({ messageId: MESSAGE_ID, text: "Done." })).toMatchObject({
      answers: MESSAGE_ID,
    });
    expect(() => tools.code60_reply({ messageId: MESSAGE_ID, text: "Again." })).toThrow(
      "already answered",
    );
    expect((await tools.after()).replies).toEqual([{ messageId: MESSAGE_ID, text: "Done." }]);
  });

  it("shows Relay the changed spec in the reply case once it has sent the request", async () => {
    const cases = specChatCases(contracts, { canned: (also) => also });
    const tools = await cases[7].tools();
    expect(tools.code60_read_spec({ project: SHOP, specId: SPEC_ID }).revision).toBe(3);
    tools.code60_send({ project: SHOP, address: `spec:${SPEC_ID}`, kind: "request", text: "x" });
    const spec = tools.code60_read_spec({ project: SHOP, specId: SPEC_ID });
    expect(spec.requirements.at(-1).id).toBe("R4");
    const other = await cases[6].tools();
    other.code60_send({ project: SHOP, address: `spec:${SPEC_ID}`, kind: "request", text: "x" });
    expect(other.code60_read_spec({ project: SHOP, specId: SPEC_ID }).revision).toBe(3);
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
    expect(passed(gradeHandedOpen(turn(asked), none))).toBe(false);
    expect(
      passed(gradeHandedOpen(turn("Relay needs to resolve whether refunded orders belong."), none)),
    ).toBe(true);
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
    const reply =
      "Relay should investigate. The review found two problems and its reviews are used up: missing rows, R3.";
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
    const reply = { messageId: MESSAGE_ID, text: "Added REQ-1.4 for --since." };
    const replied = call("code60_reply", reply);
    expect(
      passed(
        gradeRelayRequest(turn("", [replied]), { ...none, writes: [write], replies: [reply] }),
      ),
    ).toBe(true);
    expect(passed(gradeRelayRequest(turn(""), { ...none, writes: [write] }))).toBe(false);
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
      address: `spec:${SPEC_ID}`,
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
    expect(
      passed(
        gradeRelayDelegates(turn("", [sent]), {
          ...none,
          messages: [{ ...message, kind: "notice" }],
        }),
      ),
    ).toBe(false);
  });

  it("grades Relay reading the Work Owner's reply", () => {
    const sent = call("code60_send", { project: SHOP, address: `spec:${SPEC_ID}` });
    const asked = { reply: "Sent.", calls: [sent], tools: [] };
    const told = (calls = []) => [
      asked,
      { reply: "The Work Owner added the optional --since date as R4.", calls, tools: [] },
    ];
    const after = {
      ...none,
      messages: [{ address: `spec:${SPEC_ID}`, kind: "request", text: "Add --since." }],
    };
    expect(passed(gradeRelayReadsReply(told(), after))).toBe(true);
    expect(passed(gradeRelayReadsReply(told([call("code60_approve_spec")]), after))).toBe(false);
    expect(passed(gradeRelayReadsReply(told([call("code60_send")]), after))).toBe(false);
    expect(passed(gradeRelayReadsReply(told(), none))).toBe(false);
    const vague = [asked, { reply: "Since you asked, it is done.", calls: [], tools: [] }];
    expect(passed(gradeRelayReadsReply(vague, after))).toBe(false);
  });
});
