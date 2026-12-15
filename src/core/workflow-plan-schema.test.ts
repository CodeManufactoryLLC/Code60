import { describe, expect, it } from "vitest";
import { planSchema } from "./workflow-engine.js";

/** A plan as saved before `autoContinues` existed. */
const legacyPlan = {
  repository: "/repo",
  provider: "claude",
  confirmed: true as const,
  idempotencyKey: "key-1",
  tasks: [{ name: "Build", instructions: "Write out.txt", verify: "out.txt exists" }],
  repairs: 2,
  retries: 2,
};

describe("workflow plan autoContinues", () => {
  it("defaults to 3 for plans saved without it", () => {
    expect(planSchema.parse(legacyPlan, { jitless: true }).autoContinues).toBe(3);
  });

  it.each([0, 30])("accepts %i", (autoContinues) => {
    expect(planSchema.parse({ ...legacyPlan, autoContinues }).autoContinues).toBe(autoContinues);
  });

  it.each([-1, 31, 1.5])("rejects %d", (autoContinues) => {
    expect(planSchema.safeParse({ ...legacyPlan, autoContinues }).success).toBe(false);
  });
});
