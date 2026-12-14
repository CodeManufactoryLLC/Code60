import { describe, expect, it, vi } from "vitest";
import { openSpecAlert, specAlertActions } from "./spec-alert.js";

const target = {
  kind: "spec" as const,
  projectId: "01900000-0000-4000-8000-000000000001",
  specId: "01900000-0000-4000-8000-000000000002",
};

describe("spec alerts", () => {
  it("opens the alert's spec on the Specs page", () => {
    const notify = vi.fn();
    const request = vi.fn();
    const open = vi.fn();
    openSpecAlert(target, "/data/projects.sqlite", specAlertActions(notify, request, open));
    expect(request).toHaveBeenCalledWith({ project: target.projectId, specId: target.specId });
    expect(open).toHaveBeenCalledWith({ kind: "page", id: "specs" });
    expect(notify).not.toHaveBeenCalled();
  });

  it("asks for a database before it can open a spec", () => {
    const notify = vi.fn();
    const request = vi.fn();
    const open = vi.fn();
    openSpecAlert(target, null, specAlertActions(notify, request, open));
    expect(notify).toHaveBeenCalledWith("Connect to a database first.", "error");
    expect(request).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });
});
