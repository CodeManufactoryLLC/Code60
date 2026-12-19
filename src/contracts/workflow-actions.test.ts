import { describe, expect, it } from "vitest";
import { workflowActions, workflowDefaults, workflowEnded } from "./workflow-actions.js";
import type { WorkflowRecord } from "./workflows.js";

const record = (
  status: string | undefined,
  extra: {
    kinds?: ("question" | "permission" | "choice")[];
    stopPending?: boolean;
    state?: string;
  } = {},
) =>
  ({
    state: extra.state ?? "submitted",
    ...(extra.stopPending ? { stopPending: true } : {}),
    ...(status
      ? {
          snapshot: {
            status,
            decisions: (extra.kinds ?? []).map((kind, index) => ({
              id: `q${index}`,
              text: "?",
              taskIndex: 0,
              kind,
            })),
          },
        }
      : {}),
  }) as unknown as WorkflowRecord;

describe("Workflow actions shared by the player and chat tools", () => {
  it("allows only what each state allows", () => {
    expect(workflowActions(record("running"))).toEqual(["pause", "stop", "steer"]);
    expect(workflowActions(record("paused"))).toEqual(["resume", "stop", "steer"]);
    expect(workflowActions(record("pausing"))).toEqual(["stop"]);
    expect(workflowActions(record("needs_input", { kinds: ["question"] }))).toEqual([
      "pause",
      "stop",
      "steer",
      "answer",
    ]);
    expect(workflowActions(record("needs_input", { kinds: ["permission"] }))).not.toContain(
      "answer",
    );
    // A stop question's choices are answered as a question is, never as a permission.
    expect(workflowActions(record("paused", { kinds: ["choice"] }))).toContain("answer");
    for (const ended of ["completed", "failed", "cancelled"])
      expect(workflowActions(record(ended))).toEqual([]);
    expect(workflowActions(record(undefined))).toEqual([]);
  });

  it("keeps stop while a stop is still landing", () => {
    expect(workflowActions(record("cancelled", { stopPending: true }))).toContain("stop");
    expect(workflowEnded(record("cancelled", { stopPending: true }))).toBe(false);
    expect(workflowEnded(record("completed"))).toBe(true);
    expect(workflowEnded(record(undefined, { state: "preparation_failed" }))).toBe(true);
  });

  it("uses the New workflow wizard's defaults", () => {
    expect(workflowDefaults()).toEqual({ repairs: 2, retries: 2, autoApprove: true });
  });
});
