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
import type { SearchOpening } from "./sidebar-search.js";
import type { PageTabs, SettingsSectionId } from "./tabs.js";
import type { Transcripts } from "./transcripts.js";
import type { useUpdates } from "./updates.js";
import type { MainTabArea } from "./work-area-tabs.js";
import type { KeptChat } from "./worker-chat-retention.js";

export interface AppPagesProps {
  providerManagement: import("./provider-management.js").ProviderManagement;
  api: ApplicationClient;
  state: ShownState | undefined;
  project: ReturnType<typeof useProjectScope> & {
    requestedWorkerId?: string | undefined;
    filePanel: SessionPanel;
    fileTabs: FileTabs;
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
  /** The Main Tab Area's chat and page tabs, which the strip lists over Chats and over pages. */
  mainTabs: MainTabArea;
  /** The result the sidebar's Search view asked to open, which opens here as a tab. */
  searchOpening: SearchOpening;
  settingsSection: SettingsSectionId | null;
  navigation: NavigationActions;
  navigationRuns: readonly DesktopRun[];
  /** Goes up at every open of a conversation, also of the one already shown. */
  conversationOpens: number;
  /** The chat the last counted open was for, by its event key; undefined for a worker's chat. */
  openedChat?: string | undefined;
  /** A Main Tab Area tab asked for that open: a switch back to the chat. */
  openedFromStrip?: boolean;
  /** Marks the opens the Main Tab Area's tabs ask for, so the count above can tell them apart. */
  stripOpens?: import("./conversation-opens.js").StripOpens;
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
  /** Opens the Project Selector; the chosen project is shown in Chats. */
  openProjectSelector(): void;
  /** Opens a stored project and stays on the page shown. */
  loadProject(path: string): void;
  connectDatabase(mode: import("../bridge/index.js").DatabaseMode): void;
  attempt(operation: () => Promise<unknown>, current?: () => boolean): Promise<boolean>;
  notify(text: string, tone?: ToastTone, action?: ToastMessage["action"]): void;
  openChat(id: string, compose?: boolean, eventIndex?: number): void;
  /** Shows a project's chat in this window: the one that is or started `runId`, if any. */
  showProject(projectId: string, runId?: string, current?: () => boolean): Promise<void>;
  openReview(id: string): void;
  openRelay(): Promise<void>;
  act(action: Action): Promise<boolean>;
  fileAction(action: FileTabAction): void;
  accept: (snapshot: import("../bridge/index.js").Snapshot) => void;
  alerts: AlertsState;
  openAlert(alert: AlertRecord): void;
  /** Whether the Chat Sidecar is toggled open (`true` by default). */
  sidecarOpen?: boolean;
  /** Opens the Sidecar by Code60's own choice for one chat alone, by its `shownChatKey`. */
  onRevealSidecar?(key: string): void;
  /** True once the user explicitly opened the Sidecar in the current toggle cycle (for mobile viewports). */
  mobileSidecarExplicit?: boolean;
  onSidecarOpenChange?(open: boolean): void;
  onSidecarAvailableChange?(available: boolean): void;
}
