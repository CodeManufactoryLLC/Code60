import { describe, expect, it } from "vitest";
import type { WorkflowRecord } from "../bridge/index.js";
import { workflowHandedBack } from "./workflow-activity.js";
import { needsFactoryItem } from "./workflow-view.js";

const specId = "9d6c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b";
const factory = { kind: "factory", taskId: "t-1", specId, specRevision: 1 };
const handedBack = { choice: "repair", label: "Repair the findings" };

const record = (snapshot: object | undefined, extra: object = { origin: factory }) =>
  ({ id: "w-1", ...extra, ...(snapshot ? { snapshot } : {}) }) as unknown as WorkflowRecord;

describe("a Factory build's Handed back status", () => {
  const answered = record({ status: "completed", handedBack });

  it("reads the Factory item only for a completed build with a step chosen", () => {
    expect(needsFactoryItem(answered)).toBe(true);
    expect(needsFactoryItem(record({ status: "completed" }))).toBe(false);
    expect(needsFactoryItem(record({ status: "running", handedBack }))).toBe(false);
    expect(needsFactoryItem(record({ status: "completed", handedBack }, {}))).toBe(false);
    expect(needsFactoryItem(record(undefined))).toBe(false);
  });

  it("names the chosen step and the spec while the Factory has not taken it (REQ-3.1)", () => {
    expect(workflowHandedBack(answered, { asked: true })).toEqual({
      text: "Handed back to the Factory: Repair the findings",
      specId,
    });
  });

  it("is absent, so the workflow shows Completed, once taken or while the item is unknown", () => {
    expect(workflowHandedBack(answered, undefined)).toBeUndefined();
    expect(workflowHandedBack(answered, { asked: false })).toBeUndefined();
    expect(workflowHandedBack(answered, {})).toBeUndefined();
    expect(
      workflowHandedBack(
        record({ status: "completed", handedBack }, { origin: factory, stopPending: true }),
        {
          asked: true,
        },
      ),
    ).toBeUndefined();
    expect(workflowHandedBack(record({ status: "running", handedBack }), { asked: true })).toBe(
      undefined,
    );
    expect(workflowHandedBack(record({ status: "completed" }), { asked: true })).toBeUndefined();
    expect(
      workflowHandedBack(record({ status: "completed", handedBack }, {}), { asked: true }),
    ).toBeUndefined();
  });
});
