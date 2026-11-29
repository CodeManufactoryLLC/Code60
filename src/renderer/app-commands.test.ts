import { describe, expect, it, vi } from "vitest";
import type { ApplicationClient, Snapshot } from "../bridge/index.js";
import { appCommands } from "./app-commands.js";
import type { useAppPreferences } from "./app-preferences.js";
import { initialTabs } from "./tabs.js";

function makeContext(snapshot: Partial<Snapshot> | undefined) {
  const showPicker = vi.fn();
  const commands = appCommands({
    api: {} as ApplicationClient,
    busy: false,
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
    showPicker,
    attempt: async () => true,
    notify: () => {},
    snapshot: snapshot as Snapshot | undefined,
    database: "/data/default.sqlite",
    directory: "/work/project-1",
    run: undefined,
    sessionCommands: () => [],
    setSetup: () => {},
    setExplorerOpen: () => {},
  });
  return { commands, showPicker };
}

describe("appCommands Open project concurrency", () => {
  it("keeps Open project enabled during active runs when openProjects is present", () => {
    const { commands, showPicker } = makeContext({
      active: true,
      openProjects: [
        {
          id: "p1",
          path: "/work/project-1",
          active: true,
          chatIds: [],
          workerIds: [],
        },
      ],
    });
    const openProjectCmd = commands.find((cmd) => cmd.id === "project");
    expect(openProjectCmd).toBeDefined();
    expect(openProjectCmd?.disabled).toBe(false);
    expect(openProjectCmd?.reason).toBeUndefined();
    openProjectCmd?.run();
    expect(showPicker).toHaveBeenCalledWith("project");
  });

  it("still blocks Open project during active runs when legacy single-project mode lacks openProjects", () => {
    const { commands } = makeContext({
      active: true,
    });
    const openProjectCmd = commands.find((cmd) => cmd.id === "project");
    expect(openProjectCmd?.disabled).toBe(true);
    expect(openProjectCmd?.reason).toBe("Stop active runs first");
  });
});
