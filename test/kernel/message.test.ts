import { describe, expect, it } from "vitest";
// @ts-expect-error The eval record script is plain JavaScript with no declarations.
import { promptFingerprint as recordFingerprint } from "../../scripts/eval-records.mjs";
import {
  agentActor,
  agentMessageSchema,
  builtInPromptText,
  PERSON,
  SYSTEM,
} from "../../src/contracts/index.js";
import {
  authoredPart,
  catalogPart,
  MessageDraft,
  promptFingerprint,
  textDigest,
} from "../../src/core/kernel/index.js";

describe("message drafts", () => {
  it("fingerprints text exactly as eval records do (VER-6.1.1)", () => {
    for (const text of ["", "plain", "ünïcödé\n{{field}}"])
      expect(promptFingerprint(text)).toBe(recordFingerprint(text));
  });

  it("marks a catalogued part edited only when its text is not the built-in one", () => {
    const base = { kind: "rules", author: PERSON, authority: "may-instruct" } as const;
    const builtIn = builtInPromptText("context.global-rules");
    expect(catalogPart("context.global-rules", base)).toEqual({
      ...base,
      promptId: "context.global-rules",
      fingerprint: promptFingerprint(builtIn),
    });
    expect(catalogPart("task.continue", base, "Carry on, please.")).toEqual({
      ...base,
      promptId: "task.continue",
      fingerprint: promptFingerprint("Carry on, please."),
      edited: true,
    });
    expect(builtInPromptText("contract.operating")).toContain("orchestration assistant");
    expect(() => builtInPromptText("nope" as never)).toThrow("Unknown prompt catalog ID");
  });

  it("keeps parts in delivered order and seals the exact text sent", () => {
    const draft = new MessageDraft()
      .append(authoredPart(PERSON), "do it")
      .prepend(authoredPart(SYSTEM, "notice", "data-only"), 12)
      .appendAll([{ ...authoredPart(agentActor("worker"), "quoted", "data-only"), chars: 3 }])
      .prepend(authoredPart(SYSTEM, "memory", "data-only"), -4);
    const sealed = draft.seal(
      {
        channel: "request",
        intent: "instruct",
        from: PERSON,
        to: agentActor("chat", "r1"),
        trace: { traceId: "c1", runId: "r1" },
      },
      "the delivered text",
    );
    expect(agentMessageSchema.parse(sealed)).toEqual(sealed);
    expect(sealed.parts.map((part) => [part.kind, part.chars])).toEqual([
      ["memory", 0],
      ["notice", 12],
      ["instruction", 5],
      ["quoted", 3],
    ]);
    expect(sealed.delivered).toEqual({ sha256: textDigest("the delivered text"), chars: 18 });
    expect(sealed.onBehalfOf).toBeUndefined();
  });
});
