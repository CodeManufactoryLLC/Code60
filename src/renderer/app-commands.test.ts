import { describe, expect, it, vi } from "vitest";
import type { ApplicationClient } from "../bridge/index.js";
import { appCommands } from "./app-commands.js";
import type { useAppPreferences } from "./app-preferences.js";
import type { ShownSnapshot } from "./shown-view.js";
import { initialTabs } from "./tabs.js";
import type { TerminalSource } from "./terminal-source.js";

function makeContext(
  snapshot: Partial<ShownSnapshot> | undefined,
  {
    database = "/data/default.sqlite" as string | null,
    busy = false,
    terminalSource = undefined as TerminalSource | undefined,
  } = {},
) {
  const notify = vi.fn();
  const fileAction = vi.fn();
  const connection = {
    connectDatabase: vi.fn(),
    openProjectSelector: vi.fn(),
    openProjectFolder: vi.fn(),
    addProject: vi.fn(),
    loadProject: vi.fn(),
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
    fileAction,
    connection,
    attempt: async () => true,
    notify,
    snapshot: snapshot as ShownSnapshot | undefined,
    database,
    run: undefined,
    sessionCommands: () => [],
    setSetup: () => {},
    terminalSource,
  });
  const find = (id: string) => commands.find((command) => command.id === id);
  return { commands, connection, find, notify, fileAction };
}

// Stored out of order: the recent list sorts them newest first.
const recent: NonNullable<ShownSnapshot["knownProjects"]> = [
  { id: "stored-web", path: "/work/web app", openedAt: "2026-12-01T00:00:00.000Z" },
  { id: "stored-api", path: "/work/api", openedAt: "2026-12-02T00:00:00.000Z" },
];

describe("appCommands routes to the chat's view switcher", () => {
  it("opens File Explorer as the chat's Files view and the terminal as its Terminal view", () => {
    const target: TerminalSource["target"] = { kind: "project" };
    const { find, fileAction } = makeContext(
      { knownProjects: recent },
      { terminalSource: { target, label: "api" } },
    );
    find("page.files")?.run();
    expect(fileAction).toHaveBeenLastCalledWith({ type: "browse" });
    find("terminal.open")?.run();
    expect(fileAction).toHaveBeenLastCalledWith({ type: "terminal", target, label: "api" });
  });
});

describe("appCommands project and database commands", () => {
  it("opens the Project Selector, even while runs are active", () => {
    const { find, connection } = makeContext({ active: true, knownProjects: [] });
    const open = find("project.open");
    expect(open).toMatchObject({ label: "Open project", disabled: false });
    expect(open?.reason).toBeUndefined();
    open?.run();
    expect(connection.openProjectSelector).toHaveBeenCalledOnce();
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
    const { find, commands } = makeContext({ knownProjects: recent }, { database: null });
    expect(find("project.open")).toMatchObject({
      disabled: true,
      reason: "Connect to a database first",
    });
    expect(commands.some((command) => command.group === "Projects")).toBe(false);
  });

  it("lists stored projects newest first with open, forget and forget all", () => {
    const { commands, connection, find } = makeContext({ knownProjects: recent });
    const group = commands.filter((command) => command.group === "Projects");
    expect(group.map((command) => command.label)).toEqual([
      "Open project: api",
      "Forget project: api",
      "Open project: web app",
      "Forget project: web app",
      "Forget all projects",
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

  it("has no Projects group without stored projects", () => {
    const { commands } = makeContext({ knownProjects: [] });
    expect(commands.some((command) => command.group === "Projects")).toBe(false);
  });

  it("offers Open database and New database directly", () => {
    const { find, connection } = makeContext({ knownProjects: [] });
    expect(find("database")).toBeUndefined();
    find("database.open")?.run();
    find("database.create")?.run();
    expect(connection.connectDatabase.mock.calls).toEqual([["open"], ["create"]]);
    const active = makeContext({ active: true, knownProjects: [] });
    for (const id of ["database.open", "database.create"])
      expect(active.find(id)).toMatchObject({ disabled: true, reason: "Stop active runs first" });
  });
});

describe("Refresh projects", () => {
  it("says so once every project was refreshed", async () => {
    const { find, notify } = makeContext({ knownProjects: [] });
    expect(find("project.poll")).toMatchObject({ label: "Refresh projects", disabled: false });
    find("project.poll")?.run();
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith("Projects refreshed.", "info"));
  });
});
