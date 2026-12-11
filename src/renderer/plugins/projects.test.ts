import { describe, expect, it } from "vitest";
import type { OpenProject } from "../../bridge/index.js";
import {
  pluginProjectIdentity,
  pluginProjects,
  projectLabel,
  selectedPluginProject,
} from "./projects.js";

const uuid = (n: number) => `01900000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const open = (id: string, path: string, active = false): OpenProject => ({
  id,
  path,
  active,
  chatIds: [],
  workerIds: [],
});

describe("plugin project picker", () => {
  it("labels projects by folder name on any host", () => {
    expect(projectLabel("/Users/me/code/app/")).toBe("app");
    expect(projectLabel("C:\\work\\api")).toBe("api");
    expect(projectLabel("/")).toBe("/");
  });

  it("lists open projects first, then recent ones that are not open", () => {
    const projects = pluginProjects(
      [open(uuid(1), "/a"), open(uuid(2), "/b", true)],
      [
        { path: "/c", openedAt: "2026-12-03T00:00:00.000Z", id: "id/c" },
        { path: "/a", openedAt: "2026-12-02T00:00:00.000Z", id: "id/a" },
        { path: "/c", openedAt: "2026-12-01T00:00:00.000Z", id: "id/c" },
      ],
    );
    expect(projects).toEqual([
      { key: `open:${uuid(1)}`, path: "/a", projectId: uuid(1), active: false },
      { key: `open:${uuid(2)}`, path: "/b", projectId: uuid(2), active: true },
      { key: "recent:/c", path: "/c", active: false },
    ]);
  });

  it("selects the chosen project, then the active one, then the first", () => {
    const projects = pluginProjects(
      [open(uuid(1), "/a"), open(uuid(2), "/b", true)],
      [{ path: "/c", openedAt: "2026-12-03T00:00:00.000Z", id: "id/c" }],
    );
    expect(selectedPluginProject(projects, `open:${uuid(1)}`)?.path).toBe("/a");
    expect(selectedPluginProject(projects, "recent:/c")?.path).toBe("/c");
    expect(selectedPluginProject(projects, "recent:/gone")?.path).toBe("/b");
    const recentOnly = pluginProjects(
      [],
      [{ path: "/c", openedAt: "2026-12-03T00:00:00.000Z", id: "id/c" }],
    );
    expect(selectedPluginProject(recentOnly, undefined)?.path).toBe("/c");
    expect(selectedPluginProject([], undefined)).toBeUndefined();
    expect(pluginProjectIdentity(projects[0], 4)).toEqual({ projectId: uuid(1), databaseEpoch: 4 });
    expect(pluginProjectIdentity(projects[2], 4)).toEqual({ projectPath: "/c", databaseEpoch: 4 });
    expect(pluginProjectIdentity(projects[0], undefined)).toBeUndefined();
    expect(pluginProjectIdentity(undefined, 4)).toBeUndefined();
  });
});
