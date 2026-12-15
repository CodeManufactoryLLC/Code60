import { describe, expect, it } from "vitest";
import {
  completeStagedTasks,
  planExtension,
  type WorkflowTaskPlacement,
  workflowStageProblems,
} from "./workflow-stages.js";

interface Task extends WorkflowTaskPlacement {
  name?: string;
}
const staged: Task[] = [
  { name: "Build", id: "T1", stage: 1, lane: "Lane A" },
  { name: "Test", id: "T2", stage: 1, lane: "Lane B" },
  { name: "Review", id: "T3", stage: 3, lane: "Lane A", needs: ["T1"] },
];

describe("planExtension", () => {
  it("returns the added tasks unchanged for a plan without stages", () => {
    const added: Task[] = [{ name: "Repair" }, { name: "Repair again" }];
    const plain: Task[] = [{ name: "Build" }];
    expect(planExtension(plain, added)).toEqual(added);
    expect(planExtension([], added)).toEqual(added);
  });

  it("gives each added task an id, a stage after the last and Lane A", () => {
    const result = planExtension<Task>(staged, [{ name: "Repair" }, { name: "Repair again" }]);
    expect(result).toEqual([
      { name: "Repair", id: "R1", stage: 4, lane: "Lane A" },
      { name: "Repair again", id: "R2", stage: 5, lane: "Lane A" },
    ]);
    expect(workflowStageProblems([...staged, ...result])).toEqual([]);
  });

  it("keeps an id and a lane the caller supplied", () => {
    expect(
      planExtension(staged, [{ id: "Fix-1", lane: "Lane C" }, { lane: "Lane D" }, { id: "R1" }]),
    ).toEqual([
      { id: "Fix-1", stage: 4, lane: "Lane C" },
      { id: "R2", stage: 5, lane: "Lane D" },
      { id: "R1", stage: 6, lane: "Lane A" },
    ]);
  });

  it("skips an id that an existing task already uses", () => {
    const existing = [...staged, { id: "R2", stage: 4, lane: "Lane A" }];
    expect(planExtension<Task>(existing, [{}, {}]).map((task) => task.id)).toEqual(["R3", "R4"]);
    const earlier = planExtension(staged, [{}]);
    expect(planExtension([...staged, ...earlier], [{}])).toEqual([
      { id: "R2", stage: 5, lane: "Lane A" },
    ]);
  });

  it("throws the first problem of the extended plan", () => {
    expect(() => planExtension(staged, [{ id: "T1" }])).toThrow("Each task id must be unique.");
    expect(() => planExtension(staged, [{ needs: ["T9"] }])).toThrow(
      "R1 needs T9, which must be a task in an earlier stage.",
    );
  });
});

describe("completeStagedTasks", () => {
  it("fills the id and lane of a last task that has only a stage", () => {
    const result = completeStagedTasks([...staged, { name: "Repair", stage: 4 }]);
    expect(result).toEqual([...staged, { name: "Repair", id: "R1", stage: 4, lane: "Lane A" }]);
    expect(workflowStageProblems(result)).toEqual([]);
  });

  it("keeps what a task has and picks a free id and lane", () => {
    const result = completeStagedTasks([
      { id: "R1", stage: 1, lane: "Lane A" },
      { stage: 1 },
      { id: "Fix", stage: 2 },
      { stage: 2, lane: "Lane C" },
    ]);
    expect(result).toEqual([
      { id: "R1", stage: 1, lane: "Lane A" },
      { id: "R2", stage: 1, lane: "Lane B" },
      { id: "Fix", stage: 2, lane: "Lane A" },
      { id: "R3", stage: 2, lane: "Lane C" },
    ]);
    expect(workflowStageProblems(result)).toEqual([]);
  });

  it("returns complete and unstaged plans unchanged", () => {
    expect(completeStagedTasks(staged)).toEqual(staged);
    const plain: Task[] = [{ name: "Build" }, { name: "Test" }];
    expect(completeStagedTasks(plain)).toEqual(plain);
  });
});
