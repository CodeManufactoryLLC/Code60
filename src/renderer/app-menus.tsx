import { useState } from "react";
import type { DesktopRun } from "../bridge/index.js";
import { ActionsMenu } from "./actions-menu.js";
import type { AppPagesProps } from "./app-page-props.js";
import { Button as AppButton } from "./carbon/button.js";
import { Modal } from "./modal.js";
import type { Command } from "./overlays.js";
import { labels as pollLabels } from "./polling.js";
import { findSessionRun } from "./session-presentation.js";
import { updateTabs } from "./tabs.js";
import { findWorktree } from "./worktrees.js";

type MenusProps = Pick<
  AppPagesProps,
  "state" | "project" | "api" | "busy" | "attempt" | "setError" | "setTabs"
> & {
  browseFiles(): Promise<void>;
  setSettingsSection(section: import("./tabs.js").SettingsSectionId): void;
  sessionCommands(run: DesktopRun): Command[];
};
export function AppMenus({
  state,
  project,
  api,
  busy,
  attempt,
  setError,
  setTabs,
  browseFiles,
  setSettingsSection,
  sessionCommands,
}: MenusProps) {
  const snapshot = state?.snapshot;
  const {
    scope,
    menu,
    configurationMenu,
    worktreeMenu,
    pollMenu,
    setConfigurationEditor,
    setConfigurationMenu,
    setWorktreeMenu,
    setPollMenu,
    setMenu,
  } = project;
  const workspace = scope.workspace;
  // Sessions lists every project's runs, so its menu finds the run in any of them.
  const menuRun = findSessionRun(state, menu?.id);
  const menuConfiguration = snapshot?.configurations.find(
    (entry) => entry.id === configurationMenu?.id,
  );
  // Worktrees lists every loaded project's worktrees, so its menu finds one in any of them.
  const menuWorktree =
    worktreeMenu?.workspace === (scope.database ?? "")
      ? findWorktree(state, worktreeMenu.id)
      : undefined;
  const menuSource = snapshot?.polling.sources.find((source) => source.key === pollMenu?.id);
  const [confirmStop, setConfirmStop] = useState<{ label: string; run(): void }>();

  return (
    <>
      {/* Menus render outside page panels, which clip their contents. */}
      {configurationMenu && menuConfiguration && (
        <ActionsMenu
          bounds={configurationMenu.bounds}
          label={`Actions for ${menuConfiguration.name}`}
          groups={[
            [
              {
                label: "Edit",
                icon: "document",
                disabled: busy,
                reason: "Wait for the current action to finish",
                run: () => {
                  setError("");
                  setConfigurationEditor(menuConfiguration);
                },
              },
            ],
            [
              {
                label: "Delete",
                icon: "trash-can",
                disabled: busy,
                reason: "Wait for the current action to finish",
                danger: true,
                run: () => void attempt(() => api.deleteConfiguration(menuConfiguration.id)),
              },
            ],
          ]}
          onClose={() => setConfigurationMenu(undefined)}
        />
      )}
      {worktreeMenu && menuWorktree && (
        <ActionsMenu
          bounds={worktreeMenu.bounds}
          label={`Actions for ${menuWorktree.worktree.path}`}
          groups={[
            [
              {
                label: "Browse project files",
                icon: "document",
                // Files open for the project the window shows.
                disabled: busy || menuWorktree.owner !== snapshot?.projectId,
                reason: busy
                  ? "Wait for the current action to finish"
                  : "Open a chat in this worktree's project to browse its files",
                run: () => void browseFiles(),
              },
            ],
          ]}
          onClose={() => setWorktreeMenu(undefined)}
        />
      )}
      {pollMenu && menuSource && (
        <ActionsMenu
          bounds={pollMenu.bounds}
          label={`Actions for ${pollLabels[menuSource.key]}`}
          groups={[
            [
              {
                label: "Poll now",
                icon: "renew",
                disabled: busy || menuSource.status === "unavailable",
                reason: busy
                  ? "Wait for the current action to finish"
                  : "Open a project to poll this source",
                run: () =>
                  void attempt(() =>
                    api.poll([menuSource.key], {
                      projectId: snapshot?.projectId ?? undefined,
                      databaseEpoch: snapshot?.databaseEpoch,
                    }),
                  ),
              },
            ],
            [
              {
                label: "Auto-Refresh settings",
                icon: "settings",
                disabled: false,
                run: () => {
                  setSettingsSection("polling-settings");
                  setTabs((current) => updateTabs(current, { type: "open", id: "settings" }));
                },
              },
            ],
          ]}
          onClose={() => setPollMenu(undefined)}
        />
      )}
      {menu && menuRun && (
        <ActionsMenu
          bounds={menu.bounds}
          label={`Actions for ${menuRun.record.agent} / ${menuRun.record.id.slice(-6)}`}
          groups={(() => {
            const items = sessionCommands(menuRun).map((command) => ({
              label: command.label,
              icon: command.icon ?? "document",
              disabled: command.disabled ?? false,
              reason: command.reason,
              danger: command.danger,
              run:
                command.id === "stop"
                  ? () =>
                      setConfirmStop({
                        label: `${menuRun.record.agent} / ${menuRun.record.id.slice(-6)}`,
                        run: command.run,
                      })
                  : command.run,
              id: command.id,
            }));
            const pick = (ids: string[]) => items.filter((item) => ids.includes(item.id));
            return [
              pick(["chat", "review", "browse"]),
              pick(["cancel", "finish", "resume", "stop"]),
              pick(["discard"]),
            ];
          })()}
          onClose={() => setMenu(undefined)}
        />
      )}
      {confirmStop && (
        <Modal
          size="sm"
          title="Stop leftover agent?"
          busy={busy}
          onClose={() => setConfirmStop(undefined)}
          footer={
            <>
              <AppButton
                variant="secondary"
                type="button"
                disabled={busy}
                onClick={() => setConfirmStop(undefined)}
              >
                Cancel
              </AppButton>
              <AppButton
                className="destructive"
                type="button"
                disabled={busy}
                onClick={() => {
                  const target = confirmStop;
                  setConfirmStop(undefined);
                  target.run();
                }}
              >
                Stop
              </AppButton>
            </>
          }
        >
          <p>Terminate the leftover agent process for {confirmStop.label}?</p>
        </Modal>
      )}
    </>
  );
}
