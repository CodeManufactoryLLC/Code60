import { describe, expect, it, vi } from "vitest";
import type { Action, DesktopRun } from "../bridge/index.js";
import { createSessionCommands } from "./session-commands.js";

function worker(extra: Partial<DesktopRun> = {}): DesktopRun {
  return {
    record: {
      id: "20260101-aaaaaa",
      agent: "claude",
      status: "finished",
      firstPrompt: "",
      turns: 1,
      base: "abc",
      branch: "code60/a",
      worktree: "/w",
      ownerPid: 1,
      startedAt: "2026-01-01T00:00:00.000Z",
    },
    agentAlive: true,
    ...extra,
  } as DesktopRun;
}

function commands(target: DesktopRun, projectId: string | undefined) {
  const act = vi.fn(async (_action: Action) => true);
  const list = createSessionCommands(target, {
    busy: false,
    directory: "/repos/alpha",
    projectId,
    act,
    openChat: vi.fn(),
    browseFiles: vi.fn(async () => {}),
    reviewRun: vi.fn(async () => {}),
    resume: vi.fn(),
    setSelected: vi.fn(),
  });
  return { act, find: (id: string) => list.find((command) => command.id === id) };
}

describe("session commands", () => {
  it("name the run's own project, which the Sessions page may not be showing", () => {
    const { act, find } = commands(worker({ projectId: "runtime-b" }), "runtime-a");
    for (const id of ["cancel", "finish", "stop", "discard"]) find(id)?.run();
    expect(act.mock.calls.map(([action]) => action)).toEqual(
      ["cancel", "finish", "stop", "discard"].map((type) => ({
        type,
        id: "20260101-aaaaaa",
        projectId: "runtime-b",
      })),
    );
    expect(find("browse")).toMatchObject({
      disabled: true,
      reason: "Open this run's chat to browse its project's files",
    });
  });

  it("leave the project out for a Relay worker and browse the shown project", () => {
    const { act, find } = commands(worker(), "runtime-a");
    find("stop")?.run();
    expect(act).toHaveBeenCalledWith({ type: "stop", id: "20260101-aaaaaa" });
    expect(find("browse")?.disabled).toBe(false);
    expect(commands(worker({ projectId: "runtime-a" }), "runtime-a").find("browse")?.disabled).toBe(
      false,
    );
  });
});
