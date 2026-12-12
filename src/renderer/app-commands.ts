import type { DesktopRun, Snapshot } from "../bridge/index.js";
import type { AppPagesProps } from "./app-page-props.js";
import { pageCommands } from "./navigation.js";
import type { Command } from "./overlays.js";
import { pathLabel } from "./path-label.js";
import type { useProjectConnection } from "./project-connection.js";
import type { ShownSnapshot } from "./shown-view.js";
import { updateTabs } from "./tabs.js";
import type { TerminalSource } from "./terminal-source.js";

type CommandContext = Pick<
  AppPagesProps,
  | "api"
  | "busy"
  | "tabs"
  | "setTabs"
  | "setSettingsSection"
  | "preferences"
  | "fileAction"
  | "attempt"
  | "notify"
> & {
  connection: ReturnType<typeof useProjectConnection>;
  snapshot: ShownSnapshot | undefined;
  database: string | null;
  directory: string | null | undefined;
  run: DesktopRun | undefined;
  sessionCommands(run: DesktopRun): Command[];
  setSetup(value: boolean): void;
  setExplorerOpen(value: boolean): void;
  terminalSource?: TerminalSource | undefined;
};
export function appCommands({
  api,
  busy,
  tabs,
  setTabs,
  setSettingsSection,
  preferences,
  fileAction,
  connection,
  attempt,
  notify,
  snapshot,
  database,
  directory,
  run,
  sessionCommands,
  setSetup,
  setExplorerOpen,
  terminalSource,
}: CommandContext): Command[] {
  const { theme, setTheme, signals, setSignals, charts, setCharts } = preferences;
  const waitBusy = "Wait for the current action to finish";
  // New agent session asks which project, so any known project will do.
  const newReason = busy
    ? waitBusy
    : !database
      ? "Connect to a database first"
      : !snapshot?.knownProjects?.length
        ? "Add a project first"
        : undefined;
  const terminalReason = busy
    ? waitBusy
    : !terminalSource?.target ||
        (terminalSource.target.kind !== "project" &&
          terminalSource.target.kind !== "project-worker")
      ? "Select a project or worker first"
      : undefined;
  const projectReason = busy ? waitBusy : !database ? "Connect to a database first" : undefined;
  const recentProjects = database ? (snapshot?.projects ?? []) : [];
  const databaseReason = busy ? waitBusy : snapshot?.active ? "Stop active runs first" : undefined;
  const refreshReason = busy
    ? waitBusy
    : !database
      ? "Connect to a database first"
      : !directory
        ? "Open a project first"
        : undefined;
  const stopAllReason = busy ? waitBusy : !snapshot?.active ? "No active runs" : undefined;
  return [
    ...pageCommands(tabs.active, database, (id) => {
      if (id === "settings") setSettingsSection(null);
      if (id === "files") {
        fileAction({ type: "browse" });
        setExplorerOpen(true);
      }
      setTabs((current) => updateTabs(current, { type: "open", id }));
    }),
    {
      id: "session.new",
      label: "New agent session",
      group: "Project",
      icon: "add",
      disabled: newReason !== undefined,
      ...(newReason ? { reason: newReason } : {}),
      run: () => setSetup(true),
    },
    {
      id: "terminal.open",
      label: "Open terminal",
      group: "Project",
      icon: "terminal",
      disabled: terminalReason !== undefined,
      ...(terminalReason ? { reason: terminalReason } : {}),
      run: () => {
        if (!terminalSource?.target) return;
        fileAction({
          type: "terminal",
          target: terminalSource.target,
          label: terminalSource.label,
        });
        setExplorerOpen(true);
        setTabs((current) => updateTabs(current, { type: "open", id: "chat" }));
      },
    },
    {
      id: "project.open",
      label: "Open project",
      group: "Project",
      icon: "document",
      disabled: projectReason !== undefined,
      ...(projectReason ? { reason: projectReason } : {}),
      run: connection.openProjectFolder,
    },
    // Recent projects, newest first, as in a File > Open Recent menu.
    ...recentProjects.flatMap(({ path }, index): Command[] => [
      {
        id: `recent-open-${index}`,
        label: `Open recent: ${pathLabel(path)}`,
        hint: path,
        group: "Recent projects",
        icon: "folder",
        disabled: projectReason !== undefined,
        ...(projectReason ? { reason: projectReason } : {}),
        run: () => connection.openRecentProject(path),
      },
      {
        id: `recent-remove-${index}`,
        label: `Remove from recent: ${pathLabel(path)}`,
        hint: path,
        group: "Recent projects",
        icon: "close",
        disabled: busy,
        ...(busy ? { reason: waitBusy } : {}),
        run: () => connection.removeRecentProject(path),
      },
    ]),
    ...(recentProjects.length > 0
      ? [
          {
            id: "recent-clear",
            label: "Clear recent projects",
            group: "Recent projects",
            icon: "trash-can" as const,
            danger: true,
            disabled: busy,
            ...(busy ? { reason: waitBusy } : {}),
            run: connection.clearRecentProjects,
          },
        ]
      : []),
    {
      id: "database.open",
      label: "Open database…",
      group: "Project",
      icon: "database",
      disabled: databaseReason !== undefined,
      ...(databaseReason ? { reason: databaseReason } : {}),
      run: () => connection.connectDatabase("open"),
    },
    {
      id: "database.create",
      label: "New database…",
      group: "Project",
      icon: "database",
      disabled: databaseReason !== undefined,
      ...(databaseReason ? { reason: databaseReason } : {}),
      run: () => connection.connectDatabase("create"),
    },
    {
      id: "project.poll",
      label: "Poll project data",
      group: "Project",
      icon: "renew",
      disabled: refreshReason !== undefined,
      ...(refreshReason ? { reason: refreshReason } : {}),
      run: () =>
        void attempt(() =>
          api.poll(["history", "config", "configurations"], {
            projectId: snapshot?.projectId ?? undefined,
            databaseEpoch: snapshot?.databaseEpoch,
          }),
        ).then((ok) => {
          if (ok) notify("Project data polled.", "info");
        }),
    },
    {
      id: "runs.stop-all",
      label: "Stop all runs",
      group: "Project",
      icon: "stop",
      danger: true,
      disabled: stopAllReason !== undefined,
      ...(stopAllReason ? { reason: stopAllReason } : {}),
      run: () => void attempt(() => api.stopAll()),
    },
    ...(
      [
        ["light", "Light"],
        ["dark", "Dark"],
        ["system", "System"],
      ] as const
    ).map(
      ([id, label]): Command => ({
        id: `theme.${id}`,
        label: `Theme: ${label}`,
        group: "Appearance",
        icon: "light",
        checked: theme === id,
        run: () => setTheme(id),
      }),
    ),
    {
      id: "appearance.signals",
      label: "Signal colors",
      group: "Appearance",
      icon: "light",
      checked: signals,
      run: () => setSignals((value) => !value),
    },
    {
      id: "appearance.charts",
      label: "Inline charts in the sessions table",
      group: "Appearance",
      icon: "view",
      checked: charts,
      run: () => setCharts((value) => !value),
    },
    ...(run
      ? sessionCommands(run).map((command) => ({
          ...command,
          id: `session-${command.id}`,
          hint: `${run.record.agent} / ${run.record.id.slice(-6)}`,
        }))
      : []),
  ];
}
