import { describe, expect, it, vi } from "vitest";
import type { ApplicationClient, WorkflowRecord } from "../bridge/index.js";
import { emptyWorkflowClock } from "./workflow-activity.js";
import { readWorkflowDetail } from "./workflow-detail.js";

const record = {
  id: "workflow-1",
  definition: { name: "Release", tasks: [] },
  snapshot: { status: "completed", eventCursor: 1, tasks: [], accepted: [], attempts: [] },
} as unknown as WorkflowRecord;
const empty = { events: [], trimmed: false, clock: emptyWorkflowClock };
const api = (workflow: (request: { action: string }) => Promise<unknown>) =>
  ({ workflow: vi.fn(workflow) }) as unknown as Pick<ApplicationClient, "workflow">;

describe("readWorkflowDetail", () => {
  it("returns a damaged workflow's record and a failed history read instead of throwing", async () => {
    const read = await readWorkflowDetail(
      api(async ({ action }) => {
        if (action === "events") throw new Error("A folder or file this workflow uses is missing.");
        return {
          record,
          health: { state: "damaged", reason: "The workflow's branch is missing." },
        };
      }),
      record.id,
      empty,
      () => true,
    );
    expect(read).toEqual({
      detail: { record, health: { state: "damaged", reason: "The workflow's branch is missing." } },
      activity: empty,
      damage: "The workflow's branch is missing.",
      failure: "A folder or file this workflow uses is missing.",
    });
  });

  it("keeps the last read when the read fails, and shows the read's own error", async () => {
    const failed = await readWorkflowDetail(
      api(async () => Promise.reject(new Error("Unknown workflow."))),
      record.id,
      empty,
      () => true,
    );
    expect(failed).toMatchObject({ detail: undefined, failure: "Unknown workflow.", damage: "" });
    const partial = await readWorkflowDetail(
      api(async ({ action }) =>
        action === "read"
          ? { record, health: { state: "ok" }, error: "Unknown workflow." }
          : { events: [{ sequence: 1, time: "2026-12-12T12:00:00.000Z", kind: "status" }] },
      ),
      record.id,
      empty,
      () => true,
    );
    expect(partial).toMatchObject({ failure: "Unknown workflow.", damage: "" });
    expect(partial?.activity.events).toHaveLength(1);
  });

  it("returns nothing once the page no longer owns the refresh", async () => {
    let owned = true;
    const read = await readWorkflowDetail(
      api(async () => {
        owned = false;
        return { record };
      }),
      record.id,
      empty,
      () => owned,
    );
    expect(read).toBeNull();
  });
});
