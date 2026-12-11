import { describe, expect, it, vi } from "vitest";
import type { ApplicationClient, DesktopRun } from "../bridge/index.js";
import { bindRunProjects, withRunProject } from "./run-project.js";

const run = (id: string, projectId?: string, pending: string[] = []) =>
  ({
    record: { id },
    ...(projectId ? { projectId } : {}),
    view: { pending: pending.map((permission) => ({ id: permission })) },
  }) as unknown as DesktopRun;

describe("withRunProject", () => {
  const runs = [run("a", "project-a", ["ask-1"]), run("relay-worker")];

  it("names the project of the run an action addresses", () => {
    expect(withRunProject({ type: "finish", id: "a" }, runs)).toEqual({
      type: "finish",
      id: "a",
      projectId: "project-a",
    });
  });

  it("finds a permission's run by its pending request", () => {
    expect(
      withRunProject({ type: "permission", id: "ask-1", answer: "allow" }, runs),
    ).toMatchObject({ projectId: "project-a" });
  });

  it("leaves Relay workers, unknown runs and named projects as they are", () => {
    for (const action of [
      { type: "finish" as const, id: "relay-worker" },
      { type: "finish" as const, id: "missing" },
      { type: "finish" as const, id: "a", projectId: "chosen" },
    ])
      expect(withRunProject(action, runs)).toEqual(action);
    expect(withRunProject({ type: "finish", id: "a" }, undefined)).toEqual({
      type: "finish",
      id: "a",
    });
  });

  it("binds a client so every run action reads the latest runs", async () => {
    const action = vi.fn(async () => undefined);
    let current: DesktopRun[] = [];
    const api = bindRunProjects({ action } as unknown as ApplicationClient, () => current);
    current = runs;
    await api.action({ type: "stop", id: "a" });
    expect(action).toHaveBeenCalledWith({ type: "stop", id: "a", projectId: "project-a" });
  });
});
