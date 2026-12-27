import { appendFile, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CHAT_STATE_EMPTY,
  CHAT_STATE_FOOTER,
  CHAT_STATE_HEADER,
  CHAT_STATE_LIMITS,
  CHAT_STATE_UNAVAILABLE,
  mcpToolsForRole,
  parseRecordState,
  renderChatState,
} from "../bridge/index.js";
import { ChatStateLog, foldChatState, parseStateLog } from "./chat-state-store.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function folder() {
  const root = await mkdtemp(join(tmpdir(), "code60-state-"));
  roots.push(root);
  return root;
}
let tick = 0;
const now = () => new Date(Date.UTC(2026, 11, 17, 12, 0, tick++));
const open = (root: string) => ChatStateLog.open(root, { now });
const file = (root: string) => join(root, ".code60", "state.jsonl");

describe("code60_record_state arguments", () => {
  it("accepts any one change, a phase with or without its reason, and done with one", () => {
    expect(parseRecordState({ goal: " Ship the parser " })).toEqual({ goal: "Ship the parser" });
    expect(parseRecordState({ phase: "review", reason: "Tests pass" })).toMatchObject({
      phase: "review",
    });
    // Refusing a whole record over a missing reason lost it in the live eval.
    expect(parseRecordState({ goal: "G", phase: "review" })).toEqual({
      goal: "G",
      phase: "review",
    });
    expect(parseRecordState({ done: true, reason: "Merged" })).toEqual({
      done: true,
      reason: "Merged",
    });
  });

  it("names the first problem in one line", () => {
    expect(() => parseRecordState({})).toThrow("Give at least one of");
    expect(() => parseRecordState({ done: true })).toThrow("reason: done needs a reason");
    expect(() => parseRecordState({ next: "Run tests", reason: "why" })).toThrow(
      "reason: reason goes with phase or done",
    );
    expect(() => parseRecordState({ done: true, reason: "Merged", next: "x" })).toThrow(
      "done closes the goal on its own",
    );
    expect(() => parseRecordState({ goal: "x".repeat(CHAT_STATE_LIMITS.goal + 1) })).toThrow(
      "goal:",
    );
    expect(() => parseRecordState({ goal: "x", extra: 1 })).toThrow();
  });

  it("is offered to every orchestrator", () => {
    for (const role of ["relay", "assistant", "project"] as const)
      expect(mcpToolsForRole(role).map((tool) => tool.name)).toContain("code60_record_state");
  });
});

describe("working state fold", () => {
  const record = (change: object, at: string, scope?: string) => ({
    format: 1 as const,
    at,
    type: "record" as const,
    change: parseRecordState(change),
    ...(scope ? { scope } : {}),
  });

  it("replaces goal, phase and next, appends tried, and keeps one artifact per label", () => {
    const state = foldChatState([
      record({ goal: "Ship v2" }, "t1"),
      record({ phase: "planning", reason: "Started" }, "t2"),
      record({ phase: "building", reason: "Plan accepted", next: "Dispatch two workers" }, "t3"),
      record({ tried: { approach: "Patch in place", rejectedBecause: "Breaks the API" } }, "t4"),
      record({ artifact: { label: "PR", ref: "https://example.test/pull/1" } }, "t5"),
      record({ artifact: { label: "PR", ref: "https://example.test/pull/2" } }, "t6"),
    ]);
    expect(state).toEqual({
      goal: "Ship v2",
      phase: { name: "building", reason: "Plan accepted", at: "t3" },
      next: "Dispatch two workers",
      tried: [{ approach: "Patch in place", rejectedBecause: "Breaks the API", at: "t4" }],
      artifacts: [{ label: "PR", ref: "https://example.test/pull/2", at: "t6" }],
      updatedAt: "t6",
    });
  });

  it("clears the record on done and remembers the closed goal until a new one", () => {
    const closed = foldChatState([
      record({ goal: "Ship v2", next: "Merge" }, "t1"),
      record({ done: true, reason: "Merged" }, "t2"),
    ]);
    expect(closed).toEqual({
      tried: [],
      artifacts: [],
      closed: { goal: "Ship v2", reason: "Merged", at: "t2" },
      updatedAt: "t2",
    });
    const next = foldChatState([
      record({ goal: "Ship v2" }, "t1"),
      record({ done: true, reason: "Merged" }, "t2"),
      record({ goal: "Ship v3" }, "t3"),
    ]);
    expect(next.closed).toBeUndefined();
    expect(next.goal).toBe("Ship v3");
  });

  it("keeps only the newest tried approaches and artifacts", () => {
    const lines = Array.from({ length: CHAT_STATE_LIMITS.tried + 5 }, (_, index) =>
      record({ tried: { approach: `A${index}`, rejectedBecause: "no" } }, `t${index}`),
    );
    const state = foldChatState(lines);
    expect(state.tried).toHaveLength(CHAT_STATE_LIMITS.tried);
    expect(state.tried[0]?.approach).toBe("A5");
  });

  it("drops a rewound request's changes and keeps the rest", () => {
    const state = foldChatState([
      record({ goal: "Ship v2" }, "t1", "c1"),
      record({ phase: "building", reason: "Go" }, "t2", "c2"),
      record({ next: "Merge" }, "t3", "c2"),
      { format: 1, at: "t4", type: "rewind", scope: "c2" },
      record({ next: "Review" }, "t5", "c1"),
    ]);
    expect(state).toMatchObject({ goal: "Ship v2", next: "Review" });
    expect(state.phase).toBeUndefined();
  });

  it("skips unknown line types and a torn last line, and refuses a newer format", () => {
    const good = JSON.stringify({ format: 1, at: "t1", type: "record", change: { goal: "G" } });
    const unknown = JSON.stringify({ format: 1, at: "t2", type: "future", value: 1 });
    expect(parseStateLog(`${good}\n${unknown}\n{"format":1,"at"`)).toHaveLength(1);
    expect(() => parseStateLog(`{"format":1\n${good}\n`)).toThrow("not valid JSON");
    expect(() => parseStateLog(`${JSON.stringify({ format: 2, at: "t", type: "x" })}\n`)).toThrow(
      "A newer version of Code60",
    );
  });
});

describe("working state snapshot", () => {
  it("says how to start when nothing is recorded", () => {
    expect(renderChatState({ tried: [], artifacts: [] }, CHAT_STATE_LIMITS.snapshot)).toBe(
      CHAT_STATE_EMPTY,
    );
  });

  it("frames the record as data and shows newest entries first", () => {
    const text = renderChatState(
      {
        goal: "Ship\nv2",
        phase: { name: "review", reason: "Tests pass", at: "2026-12-17T12:00:00.000Z" },
        next: "Merge after CI",
        tried: [
          { approach: "A", rejectedBecause: "slow", at: "t1" },
          { approach: "B", rejectedBecause: "flaky", at: "t2" },
        ],
        artifacts: [{ label: "PR", ref: "https://example.test/pull/9", at: "t3" }],
      },
      CHAT_STATE_LIMITS.snapshot,
    );
    expect(text).toBe(
      [
        CHAT_STATE_HEADER,
        "Goal: Ship v2",
        "Phase: review (since 2026-12-17T12:00:00.000Z: Tests pass)",
        "Next: Merge after CI",
        "Tried and rejected, newest first:",
        "- B: rejected because flaky",
        "- A: rejected because slow",
        "Artifacts, newest first:",
        "- PR: https://example.test/pull/9",
        CHAT_STATE_FOOTER,
      ].join("\n"),
    );
  });

  it("stays within its limit, giving artifacts the room first", () => {
    const long = "x".repeat(290);
    const text = renderChatState(
      {
        goal: "g".repeat(CHAT_STATE_LIMITS.goal),
        phase: { name: "p".repeat(80), reason: "r".repeat(400), at: "t" },
        next: "n".repeat(400),
        tried: Array.from({ length: 20 }, (_, i) => ({
          approach: `${i}${long}`,
          rejectedBecause: long,
          at: "t",
        })),
        artifacts: [{ label: "PR", ref: "https://example.test/pull/1", at: "t" }],
      },
      CHAT_STATE_LIMITS.snapshot,
    );
    expect(text.length).toBeLessThanOrEqual(CHAT_STATE_LIMITS.snapshot);
    expect(text).toContain("- PR: https://example.test/pull/1");
    expect(text).toMatch(/\n\d+ older entries are not shown.\n/);
    expect(text.endsWith(CHAT_STATE_FOOTER)).toBe(true);
  });

  it("shows the closed goal until a new one is recorded", () => {
    expect(
      renderChatState(
        { tried: [], artifacts: [], closed: { goal: "Ship v2", reason: "Merged", at: "t9" } },
        CHAT_STATE_LIMITS.snapshot,
      ),
    ).toContain("Last goal, closed t9: Ship v2 Reason: Merged");
  });

  it("shows a phase recorded without a reason", () => {
    expect(
      renderChatState(
        { tried: [], artifacts: [], phase: { name: "discovery", reason: "", at: "t1" } },
        CHAT_STATE_LIMITS.snapshot,
      ),
    ).toContain("\nPhase: discovery (since t1)\n");
  });
});

describe("ChatStateLog", () => {
  it("saves changes, survives a reopen and rewinds a request", async () => {
    const root = await folder();
    const log = await open(root);
    expect(log.snapshot()).toBe(CHAT_STATE_EMPTY);
    await log.record({ goal: "Ship v2" }, "c1");
    const { state } = await log.record({ phase: "building", reason: "Plan accepted" }, "c2");
    expect(state.phase?.name).toBe("building");

    const reopened = await open(root);
    expect(reopened.current()).toMatchObject({ goal: "Ship v2", phase: { name: "building" } });
    await reopened.rewind("c2");
    await reopened.rewind("never-used");
    expect(reopened.current()?.phase).toBeUndefined();
    const lines = (await readFile(file(root), "utf8")).trim().split("\n");
    expect(lines.map((line) => JSON.parse(line).type)).toEqual(["record", "record", "rewind"]);
    expect((await open(root)).current()).toMatchObject({ goal: "Ship v2" });
  });

  it("keeps cards across a reopen, closes them once and follows Undo", async () => {
    const root = await folder();
    const log = await open(root);
    const card = (title: string) => ({
      title,
      questions: [{ label: "Name", question: "Which name?", answer: "text" }],
    });
    const { cardId } = (await log.ask(card("A"), "c1")) as { cardId: string };
    const other = (await log.ask(card("B"), "c2")) as { cardId: string };
    const titles = (from: ChatStateLog) => from.openCards().map(({ title }) => title);
    const reopened = await open(root);
    expect(titles(reopened)).toEqual(["A", "B"]);
    // Cards are not working state.
    expect(reopened.snapshot()).toBe(CHAT_STATE_EMPTY);
    await reopened.close(cardId, "c3");
    await expect(reopened.close(cardId, "c3")).rejects.toThrow("no longer open");
    await reopened.ask({ withdraw: other.cardId }, "c3");
    expect(titles(await open(root))).toEqual([]);
    await reopened.rewind("c3");
    expect(titles(reopened)).toEqual(["A", "B"]);
    await reopened.rewind("c1");
    expect(titles(await open(root))).toEqual(["B"]);
    for (const title of ["C", "D", "E", "F"]) await reopened.ask(card(title), undefined);
    await expect(reopened.ask(card("G"), undefined)).rejects.toThrow("Withdraw one first");
  });

  it("replaces an open card in place, and follows Undo back to the first version", async () => {
    const root = await folder();
    const log = await open(root);
    const card = (title: string, question = "Which name?") => ({
      title,
      questions: [{ label: "Name", question, answer: "text" }],
    });
    const { cardId } = (await log.ask(card("A"), "c1")) as { cardId: string };
    await log.ask(card("B"), "c1");
    const [first] = log.openCards();
    expect(first?.revisedAt).toBeUndefined();
    // The same card, in the same place, asked at the same time: only its content is new.
    expect(
      await log.ask({ ...card("A2", "Which file name?"), replace: cardId }, "c2"),
    ).toMatchObject({ cardId, replaced: true });
    const revised = (await open(root)).openCards();
    expect(revised.map(({ id, title }) => [id === cardId, title])).toEqual([
      [true, "A2"],
      [false, "B"],
    ]);
    expect(revised[0]).toMatchObject({ askedAt: first?.askedAt });
    expect(Date.parse(revised[0]?.revisedAt ?? "")).toBeGreaterThan(
      Date.parse(first?.askedAt ?? ""),
    );
    // A card whose answer is on its way is not changed under the person.
    await expect(
      log.ask({ ...card("A3"), replace: cardId }, "c3", (id) => id === cardId),
    ).rejects.toThrow("already answered this card");
    await expect(
      log.ask({ ...card("X"), replace: "6f3c2a10-4b7e-4d21-9c8a-1e5d7b0f2a43" }, "c3"),
    ).rejects.toThrow("no longer open");
    await log.rewind("c2");
    expect(log.openCards().map(({ title, revisedAt }) => [title, revisedAt])).toEqual([
      ["A", undefined],
      ["B", undefined],
    ]);
  });

  it("records how a card ended, and reads a close written before outcomes were kept", async () => {
    const root = await folder();
    const log = await open(root);
    const card = { title: "A", questions: [{ label: "Name", question: "Which?", answer: "text" }] };
    const { cardId } = (await log.ask(card, "c1")) as { cardId: string };
    const other = (await log.ask({ ...card, title: "B" }, "c1")) as { cardId: string };
    await log.close(cardId, "c2", "delegated");
    await log.ask({ withdraw: other.cardId }, "c2");
    const lines = (await readFile(file(root), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines.filter(({ type }) => type === "close").map(({ outcome }) => outcome)).toEqual([
      "delegated",
      "withdrawn",
    ]);
    // An older close line has no outcome and still closes its card.
    const { cardId: third } = (await log.ask({ ...card, title: "C" }, "c3")) as { cardId: string };
    await appendFile(
      file(root),
      `${JSON.stringify({ format: lines[0].format, at: lines[0].at, type: "close", cardId: third })}\n`,
    );
    expect((await open(root)).openCards()).toEqual([]);
  });

  it("refuses bad arguments without writing", async () => {
    const root = await folder();
    const log = await open(root);
    await expect(log.record({ done: true }, undefined)).rejects.toThrow("needs a reason");
    await expect(readFile(file(root), "utf8")).rejects.toThrow();
  });

  it("starts the next change on a new line after a torn append", async () => {
    const root = await folder();
    const log = await open(root);
    await log.record({ goal: "G" }, undefined);
    await appendFile(file(root), '{"format":1,"at":"t","type":"rec');
    const reopened = await open(root);
    await reopened.record({ next: "N" }, undefined);
    expect((await open(root)).current()).toMatchObject({ goal: "G", next: "N" });
  });

  it("keeps a whole last line that lost only its newline", async () => {
    const root = await folder();
    await (await open(root)).record({ goal: "G" }, undefined);
    const line = JSON.stringify({ format: 1, at: "t", type: "record", change: { next: "N" } });
    await appendFile(file(root), line);
    await (await open(root)).record({ phase: "p", reason: "r" }, undefined);
    expect((await open(root)).current()).toMatchObject({
      goal: "G",
      next: "N",
      phase: { name: "p" },
    });
  });

  it("never changes a record it cannot read, and says it is unavailable", async () => {
    const root = await folder();
    const log = await open(root);
    await log.record({ goal: "G" }, undefined);
    const newer = `${JSON.stringify({ format: 2, at: "t", type: "record", change: {} })}\n`;
    await appendFile(file(root), newer);
    const before = await readFile(file(root), "utf8");
    const blocked = await open(root);
    expect(blocked.current()).toBeUndefined();
    expect(blocked.snapshot()).toBe(CHAT_STATE_UNAVAILABLE);
    await expect(blocked.record({ next: "N" }, undefined)).rejects.toThrow(
      "cannot change this chat's working state",
    );
    expect(await readFile(file(root), "utf8")).toBe(before);
  });

  it.skipIf(process.platform === "win32")("refuses a linked state file", async () => {
    const root = await folder();
    const outside = join(root, "outside.jsonl");
    await writeFile(outside, "");
    await (await open(root)).record({ goal: "G" }, undefined);
    await rm(file(root));
    await symlink(outside, file(root));
    const log = await open(root);
    expect(log.snapshot()).toBe(CHAT_STATE_UNAVAILABLE);
    expect(await readFile(outside, "utf8")).toBe("");
  });
});
