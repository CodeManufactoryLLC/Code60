import { describe, expect, it } from "vitest";
import type { OpenProject } from "../../bridge/index.js";
import {
  ALL_PROJECTS,
  loadedProjectId,
  ProjectFilter,
  pluginProjectIdentity,
  pluginProjects,
  projectLabel,
  selectedPluginProject,
  storedProjectId,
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

  const known = (n: number, path: string) => ({
    id: uuid(n),
    path,
    openedAt: `2026-12-0${n}T00:00:00.000Z`,
  });

  it("lists every known project once, marking which are loaded and which have work running", () => {
    const projects = pluginProjects(
      [known(3, "/c"), known(1, "/a"), known(3, "/c"), known(2, "/b")],
      [
        { ...open(uuid(11), "/a"), knownId: uuid(1) },
        { ...open(uuid(12), "/b", true), knownId: uuid(2) },
      ],
    );
    expect(projects).toEqual([
      { id: uuid(3), path: "/c", active: false, loaded: false },
      // Open with nothing running: loaded, so its Factory builds, though not active.
      { id: uuid(1), path: "/a", active: false, loaded: true },
      { id: uuid(2), path: "/b", active: true, loaded: true },
    ]);
  });

  it("selects the chosen project, then the active one, then the first, and names it by stored ID", () => {
    const loaded = [{ ...open(uuid(12), "/b", true), knownId: uuid(2) }];
    const projects = pluginProjects([known(1, "/a"), known(2, "/b")], loaded);
    expect(selectedPluginProject(projects, uuid(1))?.path).toBe("/a");
    expect(selectedPluginProject(projects, uuid(9))?.path).toBe("/b");
    expect(selectedPluginProject(pluginProjects([known(3, "/c")], []), undefined)?.path).toBe("/c");
    expect(selectedPluginProject([], undefined)).toBeUndefined();
    // An unloaded project is addressed by its stored ID, the same as a loaded one.
    expect(pluginProjectIdentity(projects[0], 4)).toEqual({ projectId: uuid(1), databaseEpoch: 4 });
    expect(pluginProjectIdentity(projects[0], undefined)).toBeUndefined();
    expect(pluginProjectIdentity(undefined, 4)).toBeUndefined();
    // The shown project's runtime maps to its stored ID, and back while it stays loaded.
    expect(storedProjectId(loaded, uuid(12))).toBe(uuid(2));
    expect(storedProjectId(loaded, null)).toBeUndefined();
    expect(storedProjectId(loaded, uuid(99))).toBeUndefined();
    expect(loadedProjectId(loaded, uuid(2))).toBe(uuid(12));
    expect(loadedProjectId(loaded, uuid(1))).toBeUndefined();
    expect(loadedProjectId(loaded, undefined)).toBeUndefined();
  });
});

describe("plugin project filter", () => {
  const projects = [
    { id: uuid(1), path: "/code/app", active: true, loaded: true },
    { id: uuid(2), path: "/code/api", active: false, loaded: false },
  ];
  type Option = { props: { value: string; text: string } };

  it("offers All projects and each project, and reports the choice", () => {
    const chosen: string[] = [];
    const filter = ProjectFilter({
      projects,
      value: ALL_PROJECTS,
      className: "filter",
      onChoose: (value) => chosen.push(value),
    });
    expect(filter?.props).toMatchObject({ labelText: "Project", inline: true, value: "" });
    expect(filter?.props.className).toBe("filter");
    const options = ((filter?.props.children ?? []) as [Option, Option[]]).flat();
    expect(options.map((option) => [option.props.value, option.props.text])).toEqual([
      ["", "All projects"],
      [uuid(1), "app"],
      [uuid(2), "api"],
    ]);
    filter?.props.onChange({ target: { value: uuid(2) } });
    expect(chosen).toEqual([uuid(2)]);
  });

  it("is hidden with one project", () => {
    expect(
      ProjectFilter({ projects: projects.slice(0, 1), value: "", onChoose: () => undefined }),
    ).toBeNull();
  });
});
