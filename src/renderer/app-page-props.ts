import type { Dispatch, SetStateAction } from "react";
import type { Action, AlertRecord, ApplicationClient, DesktopRun } from "../bridge/index.js";
import type { AlertsState } from "./alerts.js";
import type { useAppPreferences } from "./app-preferences.js";
import type { FileTabAction, FileTabs } from "./file-tabs.js";
import type { FileBrowser } from "./files.js";
import type { NavigationActions } from "./navigation-actions.js";
import type { ToastMessage, ToastTone } from "./overlays.js";
import type { useProjectScope } from "./project-scope.js";
import type { SessionPanel } from "./session-panel.js";
import type { ShownState } from "./shown-view.js";
import type { PageTabs, SettingsSectionId } from "./tabs.js";
import type { Transcripts } from "./transcripts.js";
import type { useUpdates } from "./updates.js";
import type { KeptChat } from "./worker-chat-retention.js";

export interface AppPagesProps {
  providerManagement: import("./provider-management.js").ProviderManagement;
  api: ApplicationClient;
  state: ShownState | undefined;
  project: ReturnType<typeof useProjectScope> & {
    filePanel: SessionPanel;
    fileTabs: FileTabs;
    explorerOpen: boolean;
    setExplorerOpen: Dispatch<SetStateAction<boolean>>;
    /** Worker chats kept rendered, oldest shown first; see `worker-chat-retention.ts`. */
    keptWorkers?: readonly KeptChat[];
    /** A kept chat, by its key, started or settled a request. */
    onWorkerBusyChange?(key: string, busy: boolean): void;
    explicitProjectFiles?: boolean;
    showConversationFiles?(): void;
  };
  preferences: ReturnType<typeof useAppPreferences>;
  updates: ReturnType<typeof useUpdates>;
  tabs: PageTabs;
  settingsSection: SettingsSectionId | null;
  navigation: NavigationActions;
  navigationRuns: readonly DesktopRun[];
  splash: boolean;
  busy: boolean;
  error: string;
  workerId: string | undefined;
  fileBrowser: FileBrowser;
  transcripts: Transcripts;
  orchestratorConfigured: boolean;
  setTabs: Dispatch<SetStateAction<PageTabs>>;
  setSettingsSection(section: SettingsSectionId | null): void;
  setError(message: string): void;
  /** Opens the host folder tree and opens the chosen folder as a project. */
  openProjectFolder(): void;
  connectDatabase(mode: import("../bridge/index.js").DatabaseMode): void;
  attempt(operation: () => Promise<unknown>, current?: () => boolean): Promise<boolean>;
  notify(text: string, tone?: ToastTone, action?: ToastMessage["action"]): void;
  openChat(id: string, compose?: boolean, eventIndex?: number): void;
  /** Shows a project's chat in this window: the one that is or started `runId`, if any. */
  showProject(projectId: string, runId?: string, current?: () => boolean): Promise<void>;
  openReview(id: string): void;
  openRelay(): Promise<void>;
  /** The spec an alert or a workflow link asked the Specs page to show; new for each request. */
  requestedSpec?: import("./spec-alert.js").SpecRequest | undefined;
  /** Opens the spec a workflow builds, on its Workflow tab. */
  onOpenWorkflow(workflowId: string): void;
  chatHistoryOpen: boolean;
  onChatHistoryOpenChange(open: boolean): void;
  act(action: Action): Promise<boolean>;
  fileAction(action: FileTabAction): void;
  accept: (snapshot: import("../bridge/index.js").Snapshot) => void;
  alerts: AlertsState;
  openAlert(alert: AlertRecord): void;
}
