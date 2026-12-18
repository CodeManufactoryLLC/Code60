import { describe, expect, it } from "vitest";
import { type FactoryTokenTurn, factoryStageTokens } from "./factory.js";
import type { ProjectTaskStatus } from "./tasks.js";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 18, 10, minute)).toISOString();
const turn = (minute: number, tokens: number, extra: Partial<FactoryTokenTurn> = {}) => ({
  startedAt: at(minute),
  tokens,
  review: false,
  ...extra,
});
const moves: { status: ProjectTaskStatus; at: string }[] = [
  { status: "factory-building", at: at(10) },
  { status: "factory-review", at: at(20) },
];

describe("factoryStageTokens", () => {
  it("counts a chat turn before any move in Spec", () => {
    expect(factoryStageTokens([turn(1, 50, { chat: true })], moves)).toEqual({
      totalTokens: 50,
      stages: [{ status: "spec", totalTokens: 50 }],
    });
    expect(factoryStageTokens([turn(1, 7, { chat: true })], []).stages).toEqual([
      { status: "spec", totalTokens: 7 },
    ]);
  });

  it("counts a chat turn after a move by the stage it started in", () => {
    expect(factoryStageTokens([turn(12, 30, { chat: true })], moves).stages).toEqual([
      { status: "factory-building", totalTokens: 30 },
    ]);
  });

  it("keeps reviews in In review and pre-history workflow turns in Building", () => {
    expect(factoryStageTokens([turn(1, 9, { review: true })], moves).stages).toEqual([
      { status: "factory-review", totalTokens: 9 },
    ]);
    expect(factoryStageTokens([turn(1, 9, { review: true, chat: true })], []).stages).toEqual([
      { status: "factory-review", totalTokens: 9 },
    ]);
    expect(factoryStageTokens([turn(1, 11)], []).stages).toEqual([
      { status: "factory-building", totalTokens: 11 },
    ]);
    expect(factoryStageTokens([turn(1, 11)], moves).stages).toEqual([
      { status: "factory-building", totalTokens: 11 },
    ]);
  });

  it("totals every turn across stages", () => {
    const turns = [
      turn(1, 100, { chat: true }),
      turn(2, 20),
      turn(12, 30, { chat: true }),
      turn(15, 40),
      turn(16, 5, { review: true }),
      turn(25, 6, { chat: true }),
    ];
    const spent = factoryStageTokens(turns, moves);
    expect(spent.totalTokens).toBe(turns.reduce((sum, { tokens }) => sum + tokens, 0));
    expect(spent.stages).toEqual([
      { status: "spec", totalTokens: 100 },
      { status: "factory-building", totalTokens: 90 },
      { status: "factory-review", totalTokens: 11 },
    ]);
    expect(spent.stages.reduce((sum, stage) => sum + stage.totalTokens, 0)).toBe(spent.totalTokens);
  });
});
