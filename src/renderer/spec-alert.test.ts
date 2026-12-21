import { describe, expect, it, vi } from "vitest";
import { openSpecAlert, openWorkflowSpec, specAlertActions } from "./spec-alert.js";

const target = {
  kind: "spec" as const,
  projectId: "01900000-0000-4000-8000-000000000001",
  specId: "01900000-0000-4000-8000-000000000002",
};

describe("spec alerts", () => {
  it("opens the alert's spec in a dialog", () => {
    const notify = vi.fn();
    const request = vi.fn();
    openSpecAlert(target, "/data/projects.sqlite", specAlertActions(notify, request));
    expect(request).toHaveBeenCalledWith({ project: target.projectId, specId: target.specId });
    expect(notify).not.toHaveBeenCalled();
  });

  it("asks for a database before it can open a spec", () => {
    const notify = vi.fn();
    const request = vi.fn();
    openSpecAlert(target, null, specAlertActions(notify, request));
    expect(notify).toHaveBeenCalledWith("Connect to a database first.", "error");
    expect(request).not.toHaveBeenCalled();
  });
});

describe("opening a workflow", () => {
  const app = () => {
    const notify = vi.fn();
    const request = vi.fn();
    return { notify, request, actions: specAlertActions(notify, request) };
  };

  it("opens the spec it builds on its Workflow tab", async () => {
    const shown = app();
    const find = vi.fn(async () => ({ projectId: target.projectId, specId: target.specId }));
    await openWorkflowSpec("wf-1", "/data/projects.sqlite", 3, find, shown.actions);
    expect(find).toHaveBeenCalledWith(3, "wf-1");
    expect(shown.request).toHaveBeenCalledWith({
      project: target.projectId,
      specId: target.specId,
      tab: "workflow",
    });
  });

  it("says why it cannot: no database, no spec, or a failed lookup", async () => {
    const none = app();
    await openWorkflowSpec("wf-1", null, 3, vi.fn(), none.actions);
    await openWorkflowSpec("wf-1", "/data/projects.sqlite", undefined, vi.fn(), none.actions);
    expect(none.notify.mock.calls).toEqual([
      ["Connect to a database first.", "error"],
      ["Connect to a database first.", "error"],
    ]);
    const missing = app();
    await openWorkflowSpec("wf-1", "/data/projects.sqlite", 3, async () => null, missing.actions);
    expect(missing.notify).toHaveBeenCalledWith(
      "This workflow builds no spec. Ask the chat that started it.",
      "error",
    );
    const failed = app();
    await openWorkflowSpec(
      "wf-1",
      "/data/projects.sqlite",
      3,
      async () => {
        throw new Error("The database is closed.");
      },
      failed.actions,
    );
    expect(failed.notify).toHaveBeenCalledWith("The database is closed.", "error");
    expect([missing, failed].some((shown) => shown.request.mock.calls.length > 0)).toBe(false);
  });
});
