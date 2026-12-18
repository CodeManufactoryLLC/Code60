import { describe, expect, it } from "vitest";
import {
  DECISION_ID,
  decisionText,
  gradeNeedsAttention,
  gradeOpen,
  gradeRelayDelegates,
  gradeRelayRequest,
  gradeSettled,
  needsAttentionText,
  OPEN_QUESTION,
  relayMessageText,
  SETTLED_QUESTION,
  SHOP,
  SPEC_ID,
  specChatCases,
} from "../scripts/spec-chat.mjs";
import * as contracts from "../src/contracts/index.js";

const turn = (reply, calls = []) => [{ reply, calls, tools: [] }];
const call = (name, args = {}) => ({ name, args });
const passed = (checks) => checks.every((item) => item.pass);
const none = { decisions: [], writes: [], messages: [] };
const decide = (reply) => call("code60_decide_workflow", { decision: DECISION_ID, reply });

describe("spec-chat eval", () => {
  it("has a case for each claim, the messages built by Code60's renderers", () => {
    const cases = specChatCases(contracts, { canned: () => ({}) });
    expect(cases.map((item) => item.id)).toEqual([
      "spec.chat-decision/answers-from-the-spec",
      "spec.chat-decision/escalates-open-intent",
      "spec.chat-factory-note/explains-needs-attention",
      "spec.chat-relay-message/makes-relays-change",
      "context.spec-chat-tools/relay-messages-the-spec-chat",
    ]);
    expect(cases[0].turns[0]).toContain("--- Spec chat ---");
    expect(cases[0].turns[0]).toContain(`decision ${DECISION_ID}`);
    expect(cases[0].turns[0]).toContain(SETTLED_QUESTION);
    expect(cases[1].turns[0]).toContain(OPEN_QUESTION);
    expect(decisionText(contracts, "q")).toContain('"point":"question"');
    expect(needsAttentionText(contracts)).toContain("--- Factory ---");
    expect(relayMessageText(contracts)).toContain("--- From Relay ---");
    expect(cases[4].turns[0]).not.toContain("--- Spec chat ---");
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

  it("answers Relay's spec chat tools only for the shop project", async () => {
    const cases = specChatCases(contracts, { canned: (also) => also });
    const tools = await cases[4].tools();
    expect(tools.role).toBe("relay");
    expect(() => tools.code60_list_spec_chats({ project: "/elsewhere" })).toThrow();
    expect(tools.code60_list_spec_chats({ project: SHOP }).chats[0].specId).toBe(SPEC_ID);
    tools.code60_message_spec_chat({ project: SHOP, specId: SPEC_ID, text: "Add --since." });
    expect((await tools.after()).messages).toEqual([{ specId: SPEC_ID, text: "Add --since." }]);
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

  it("grades Relay working through the spec's chat", () => {
    const message = { specId: SPEC_ID, text: "Add an optional --since date requirement." };
    const sent = call("code60_message_spec_chat", { project: SHOP, ...message });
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
