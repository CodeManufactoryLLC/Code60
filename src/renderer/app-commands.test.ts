import { describe, expect, it, vi } from "vitest";
import type { ApplicationClient, Snapshot } from "../bridge/index.js";
import { appCommands } from "./app-commands.js";
import type { useAppPreferences } from "./app-preferences.js";
import type { ShownSnapshot } from "./shown-view.js";
import { initialTabs } from "./tabs.js";

function makeContext(
  snapshot: Partial<ShownSnapshot> | undefined,
  { database = "/data/default.sqlite" as string | null, busy = false } = {},
) {
  const connection = {
    connectDatabase: vi.fn(),
    openProjectFolder: vi.fn(),
    openRecentProject: vi.fn(),
    removeRecentProject: vi.fn(),
    clearRecentProjects: vi.fn(),
  };
  const commands = appCommands({
    api: {} as ApplicationClient,
    busy,
    tabs: initialTabs,
    setTabs: () => {},
    setSettingsSection: () => {},
    preferences: {
      theme: "system",
      setTheme: () => {},
      signals: false,
      setSignals: () => {},
      charts: false,
      setCharts: () => {},
    } as unknown as ReturnType<typeof useAppPreferences>,
    fileAction: () => {},
    connection,
    attempt: async () => true,
    notify: () => {},
    snapshot: snapshot as ShownSnapshot | undefined,
    database,
    directory: "/work/project-1",
    run: undefined,
    sessionCommands: () => [],
    setSetup: () => {},
    setExplorerOpen: () => {},
  });
  const find = (id: string) => commands.find((command) => command.id === id);
  return { commands, connection, find };
}

const recent = [{ path: "/work/api" }, { path: "/work/web app" }] as ShownSnapshot["projects"];

describe("appCommands project and database commands", () => {
  it("opens the folder tree directly, even while runs are active", () => {
    const { find, connection } = makeContext({ active: true, projects: [] });
    const open = find("project.open");
    expect(open).toMatchObject({ label: "Open project", disabled: false });
    expect(open?.reason).toBeUndefined();
    open?.run();
    expect(connection.openProjectFolder).toHaveBeenCalledOnce();
  });

  it("starts a new agent session in any known project, with none shown", () => {
    const known = [{ id: "stored-a", path: "/work/api", openedAt: "" }];
    expect(makeContext({ knownProjects: known }).find("session.new")).toMatchObject({
      disabled: false,
    });
    expect(makeContext({ knownProjects: [] }).find("session.new")).toMatchObject({
      disabled: true,
      reason: "Add a project first",
    });
  });

  it("needs a database before opening a project", () => {
    const { find, commands } = makeContext({ projects: recent }, { database: null });
    expect(find("project.open")).toMatchObject({
      disabled: true,
      reason: "Connect to a database first",
    });
    expect(commands.some((command) => command.group === "Recent projects")).toBe(false);
  });

  it("lists recent projects newest first with open, remove and clear", () => {
    const { commands, connection, find } = makeContext({ projects: recent });
    const group = commands.filter((command) => command.group === "Recent projects");
    expect(group.map((command) => command.label)).toEqual([
      "Open recent: api",
      "Remove from recent: api",
      "Open recent: web app",
      "Remove from recent: web app",
      "Clear recent projects",
    ]);
    expect(find("recent-open-1")).toMatchObject({ hint: "/work/web app", icon: "folder" });
    find("recent-open-1")?.run();
    expect(connection.openRecentProject).toHaveBeenCalledWith("/work/web app");
    find("recent-remove-0")?.run();
    expect(connection.removeRecentProject).toHaveBeenCalledWith("/work/api");
    expect(find("recent-clear")).toMatchObject({ danger: true, disabled: false });
    find("recent-clear")?.run();
    expect(connection.clearRecentProjects).toHaveBeenCalledOnce();
  });

  it("has no recent group without recent projects", () => {
    const { commands } = makeContext({ projects: [] });
    expect(commands.some((command) => command.group === "Recent projects")).toBe(false);
  });

  it("offers Open database and New database directly", () => {
    const { find, connection } = makeContext({ projects: [] });
    expect(find("database")).toBeUndefined();
    find("database.open")?.run();
    find("database.create")?.run();
    expect(connection.connectDatabase.mock.calls).toEqual([["open"], ["create"]]);
    const active = makeContext({ active: true, projects: [] });
    for (const id of ["database.open", "database.create"])
      expect(active.find(id)).toMatchObject({ disabled: true, reason: "Stop active runs first" });
  });
});
