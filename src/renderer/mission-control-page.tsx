import { Pause, Play } from "@carbon/icons-react";
import { Button, Checkbox, Dropdown, InlineNotification, MenuButton } from "@carbon/react";
import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type ApplicationClient,
  loadedProjects,
  MISSION_CONTROL_WINDOWS,
  type MissionControlWindow,
  type TerminalTarget,
} from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";
import { ChatHistoryPanel } from "./chat-history-panel.js";
import { conversationId } from "./chats.js";
import { ErrorNotice } from "./error-notice.js";
import { Icon } from "./icons.js";
import { renderCarbonMenuItems, renderGroupedCarbonMenuItems } from "./menu-items.js";
import {
  CHART_CURVE_STYLES,
  CHART_SMOOTHING_MODES,
  type ChartCurveStyle,
  type ChartSmoothingMode,
} from "./mission-control-chart.js";
import {
  type MissionControlChatContext,
  MissionControlChatDrawer,
} from "./mission-control-chat-drawer.js";
import { type MissionControlDataState, useMissionControlData } from "./mission-control-data.js";
import { MissionControlEventStream } from "./mission-control-events.js";
import { MissionControlHeartbeatSidebar } from "./mission-control-heartbeat.js";
import {
  addPanel,
  LAYOUT_PRESET_LABELS,
  LAYOUT_PRESETS,
  type LayoutPreset,
  loadLayout,
  type PanelConfig,
  type PanelInstance,
  presetLayout,
  saveLayout,
  updatePanelConfig,
  type WorkbenchLayout,
  windowsInUse,
} from "./mission-control-layout.js";
import { eventLogText, snapshotJson } from "./mission-control-panel-text.js";
import { MissionControlTrendsPanel, WINDOW_LABELS } from "./mission-control-trends-panel.js";
import { MissionControlWorkbench } from "./mission-control-workbench.js";
import { addPanelActions } from "./mission-control-workbench-actions.js";
import { MissionControlWorkflows } from "./mission-control-workflows.js";
import { TerminalPanel } from "./terminal-panel.js";
import { useDocumentVisible } from "./use-document-visible.js";
import type { ReadWorkflowFactoryItem } from "./workflow-activity.js";

const MissionControlMonacoPanel = lazy(() => import("./mission-control-monaco-panel.js"));

const MISSION_CONTROL_TERMINAL_TARGET: TerminalTarget = { kind: "relay" };

// Chart preferences saved before panels had their own settings seed the first Trends panel.
const CURVE_STORAGE_KEY = "code60.missionControl.curveStyle";
const SMOOTHING_STORAGE_KEY = "code60.missionControl.smoothingMode";
const SAVE_DELAY_MS = 250;

function readStoredOption<T extends string>(key: string, allowed: readonly T[]): T | undefined {
  try {
    const stored = globalThis.localStorage?.getItem(key);
    if (stored && (allowed as readonly string[]).includes(stored)) return stored as T;
  } catch {
    // Ignore storage access errors in restricted/SSR contexts.
  }
  return undefined;
}

/** The Trends settings carried over from the single-chart page. */
export function legacyTrendsConfig(): PanelConfig {
  const curve = readStoredOption<ChartCurveStyle>(CURVE_STORAGE_KEY, CHART_CURVE_STYLES);
  const smoothing = readStoredOption<ChartSmoothingMode>(
    SMOOTHING_STORAGE_KEY,
    CHART_SMOOTHING_MODES,
  );
  return { ...(curve ? { curve } : {}), ...(smoothing ? { smoothing } : {}) };
}

/** Distinct telemetry errors across the windows in use, for one notice each. */
export function telemetryErrors(state: MissionControlDataState): string[] {
  return [...new Set(Object.values(state.errors).filter((error) => !!error))];
}

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type FullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

function getFullscreenElement(): Element | null {
  if (typeof document === "undefined") return null;
  const doc = document as FullscreenDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

function requestDocumentFullscreen(): Promise<void> | null {
  if (typeof document === "undefined") return null;
  const root = document.documentElement as FullscreenElement | null;
  if (!root) return null;
  if (typeof root.requestFullscreen === "function") {
    return Promise.resolve(root.requestFullscreen());
  }
  if (typeof root.webkitRequestFullscreen === "function") {
    return Promise.resolve(root.webkitRequestFullscreen());
  }
  return null;
}

function exitDocumentFullscreen(): Promise<void> | null {
  if (typeof document === "undefined") return null;
  const doc = document as FullscreenDocument;
  if (!getFullscreenElement()) return null;
  if (typeof doc.exitFullscreen === "function") {
    return Promise.resolve(doc.exitFullscreen());
  }
  if (typeof doc.webkitExitFullscreen === "function") {
    return Promise.resolve(doc.webkitExitFullscreen());
  }
  return null;
}

export function MissionControlPage({
  api,
  active,
  chatContext,
  factoryItem,
  onOpenFactorySpec,
}: {
  api: Pick<ApplicationClient, "missionControlSnapshot"> &
    Partial<
      Pick<
        ApplicationClient,
        | "workflow"
        | "heartbeat"
        | "onHeartbeatChanged"
        | "openTerminal"
        | "writeTerminal"
        | "resizeTerminal"
        | "closeTerminal"
        | "onTerminalEvent"
      >
    >;
  active: boolean;
  chatContext?: MissionControlChatContext;
  /** Reads a Factory build's item, so the Workflows list shows an answered stop question. */
  factoryItem?: ReadWorkflowFactoryItem | undefined;
  /** Opens a handed-back build's spec on the Factory line (REQ-3.2). */
  onOpenFactorySpec?: ((specId: string) => void) | undefined;
}) {
  const visible = useDocumentVisible();
  const [pageWindow, setPageWindow] = useState<MissionControlWindow>("15m");
  const [layout, setLayout] = useState<WorkbenchLayout>(() =>
    loadLayout(() => presetLayout("default", legacyTrendsConfig())),
  );
  const [historyOpen, setHistoryOpen] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [chatDrawerOpen, setChatDrawerOpen] = useState(false);
  const [mounted, setMounted] = useState(active);
  const [paused, setPaused] = useState(false);
  const enteredBrowserFullscreenRef = useRef(false);
  const fullscreenDesiredRef = useRef(false);

  const windows = useMemo(() => windowsInUse(layout, pageWindow), [layout, pageWindow]);
  const { state, data } = useMissionControlData(api, { active, visible, paused, windows });
  const hasTerminalBridge = Boolean(
    api.openTerminal &&
      api.writeTerminal &&
      api.resizeTerminal &&
      api.closeTerminal &&
      api.onTerminalEvent,
  );

  useEffect(() => {
    if (active) setMounted(true);
  }, [active]);

  useEffect(() => {
    const timer = setTimeout(() => saveLayout(layout), SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [layout]);

  const exitBrowserFullscreen = useCallback(() => {
    enteredBrowserFullscreenRef.current = false;
    const pending = exitDocumentFullscreen();
    if (pending) {
      void pending.catch(() => {});
    }
  }, []);

  const toggleFullscreen = useCallback(
    (next: boolean) => {
      fullscreenDesiredRef.current = next;
      setFullscreen(next);
      if (next) {
        if (!getFullscreenElement()) {
          const pending = requestDocumentFullscreen();
          if (pending) {
            enteredBrowserFullscreenRef.current = true;
            void pending
              .then(() => {
                if (!fullscreenDesiredRef.current) {
                  exitBrowserFullscreen();
                }
              })
              .catch(() => {
                enteredBrowserFullscreenRef.current = false;
              });
          }
        }
      } else {
        exitBrowserFullscreen();
      }
    },
    [exitBrowserFullscreen],
  );

  useLayoutEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    if (active && fullscreen) {
      root.dataset.missionControlFullscreen = "true";
    } else {
      delete root.dataset.missionControlFullscreen;
    }
    return () => {
      delete root.dataset.missionControlFullscreen;
    };
  }, [active, fullscreen]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onFullscreenChange = () => {
      const fsElement = getFullscreenElement();
      if (!fsElement && enteredBrowserFullscreenRef.current) {
        enteredBrowserFullscreenRef.current = false;
        fullscreenDesiredRef.current = false;
        setFullscreen(false);
      } else if (fsElement && !fullscreenDesiredRef.current) {
        exitBrowserFullscreen();
      }
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    document.addEventListener("webkitfullscreenchange", onFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", onFullscreenChange);
    };
  }, [exitBrowserFullscreen]);

  useEffect(() => {
    if (active || !fullscreen) return;
    fullscreenDesiredRef.current = false;
    setFullscreen(false);
    exitBrowserFullscreen();
  }, [active, fullscreen, exitBrowserFullscreen]);

  useEffect(
    () => () => {
      fullscreenDesiredRef.current = false;
      if (enteredBrowserFullscreenRef.current) {
        exitBrowserFullscreen();
      }
    },
    [exitBrowserFullscreen],
  );

  const openNarrowChat = useCallback(() => {
    setChatDrawerOpen(true);
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      !window.matchMedia("(min-width: 78rem)").matches
    ) {
      setHistoryOpen(false);
    }
  }, []);

  const configure = useCallback(
    (panelId: string) => (patch: PanelConfig) =>
      setLayout((current) => updatePanelConfig(current, panelId, patch)),
    [],
  );

  const renderPanel = (panel: PanelInstance, panelVisible: boolean): ReactNode =>
    renderMissionControlPanel(panel, {
      active,
      visible: panelVisible,
      mounted,
      paused,
      pageWindow,
      state,
      api,
      hasTerminalBridge,
      onConfigChange: configure(panel.id),
      onRunHeartbeat: () => void data.runHeartbeat(),
      factoryItem,
      onOpenFactorySpec,
    });

  const errors = telemetryErrors(state);
  const usageUnavailable = windows.some((window) => state.snapshots[window]?.usageUnavailable);
  const chatSnapshot = chatContext?.state?.snapshot;
  const chatDatabase = chatContext?.project.scope.database ?? null;
  const selectedHistoryId =
    chatContext && (chatContext.workerId ?? (chatSnapshot && conversationId(chatSnapshot.chat)));

  return (
    <main
      className="mission-control-page"
      data-fullscreen={fullscreen ? "true" : "false"}
      aria-label="Mission Control"
    >
      {errors.map((error) => (
        <div key={error} className="mission-control-notice">
          <ErrorNotice message={error} />
        </div>
      ))}

      {usageUnavailable && (
        <div className="mission-control-notice">
          <InlineNotification
            kind="warning"
            title="Could not read usage history."
            lowContrast
            hideCloseButton
          />
        </div>
      )}

      <div className="mission-control-layout">
        {active && chatContext && (
          <ChatHistoryPanel
            collapsible={{ open: historyOpen, onClose: () => setHistoryOpen(false) }}
            chatOpen={active && chatDrawerOpen}
            conversationVisible={active && chatDrawerOpen && !chatContext.navigation.projectPending}
            chats={chatSnapshot?.chats ?? []}
            runs={chatContext.navigationRuns}
            loadedProjects={loadedProjects(chatSnapshot ?? {})}
            customAgents={chatSnapshot?.customAgents ?? []}
            selectedId={selectedHistoryId}
            database={chatDatabase}
            eventsByRun={{
              ...chatContext.transcripts.events,
              ...chatContext.state?.chatEventsByRun,
            }}
            busy={chatContext.busy}
            navigation={chatContext.navigation}
            onOpenProject={chatContext.openProjectFolder}
            onConnectDatabase={chatContext.connectDatabase}
            stayOnPage
            idPrefix="mc-"
            onConversationActivated={openNarrowChat}
            onNewChatStarted={openNarrowChat}
          />
        )}

        {active && chatContext && chatDrawerOpen && (
          <MissionControlChatDrawer
            context={chatContext}
            active={active}
            historyOpen={historyOpen}
            onReopenHistory={() => setHistoryOpen(true)}
            onClose={() => setChatDrawerOpen(false)}
          />
        )}

        <section className="mission-control-chart-panel" aria-label="Mission Control workbench">
          <div className="mission-control-chart-header">
            <div className="mission-control-chart-header-start">
              {chatContext && !historyOpen && !chatDrawerOpen && (
                <AppButton
                  type="button"
                  className="icon-button mission-control-history-reopen"
                  aria-label="Open chat history"
                  title="Open chat history"
                  onClick={() => setHistoryOpen(true)}
                >
                  <Icon name="side-panel--open" />
                </AppButton>
              )}
              <h1 className="mission-control-heading">Mission Control</h1>
            </div>
            <div className="mission-control-controls">
              <Checkbox
                id="mission-control-fullscreen"
                className="mission-control-fullscreen-checkbox"
                labelText="Full screen"
                checked={fullscreen}
                onChange={(_event, { checked }) => toggleFullscreen(checked)}
              />
              <Dropdown
                id="mission-control-window-select"
                className="mission-control-window-dropdown"
                size="sm"
                type="inline"
                titleText="Default time window"
                hideLabel
                label={WINDOW_LABELS[pageWindow]}
                items={[...MISSION_CONTROL_WINDOWS]}
                selectedItem={pageWindow}
                itemToString={(item) => (item ? WINDOW_LABELS[item] : "")}
                onChange={({ selectedItem }) => selectedItem && setPageWindow(selectedItem)}
              />
              <Button
                type="button"
                kind="ghost"
                size="sm"
                renderIcon={paused ? Play : Pause}
                onClick={() => setPaused((prev) => !prev)}
              >
                {paused ? "Resume" : "Pause"}
              </Button>
              <MenuButton
                id="mission-control-add-panel"
                label="Add panel"
                kind="ghost"
                size="sm"
                menuAlignment="bottom-end"
              >
                {renderCarbonMenuItems(
                  addPanelActions(layout, (kind) =>
                    setLayout((current) => addPanel(current, kind)),
                  ),
                )}
              </MenuButton>
              <MenuButton
                id="mission-control-layout-menu"
                label="Layout"
                kind="ghost"
                size="sm"
                menuAlignment="bottom-end"
              >
                {renderGroupedCarbonMenuItems(layoutMenuGroups(setLayout))}
              </MenuButton>
            </div>
          </div>

          <MissionControlWorkbench
            layout={layout}
            onLayoutChange={setLayout}
            renderPanel={renderPanel}
          />
        </section>
      </div>
    </main>
  );
}

/** Layout menu: the presets, and Reset to the default arrangement. */
export function layoutMenuGroups(apply: (next: WorkbenchLayout) => void) {
  return [
    LAYOUT_PRESETS.map((preset: LayoutPreset) => ({
      id: `preset-${preset}`,
      label: `${LAYOUT_PRESET_LABELS[preset]} layout`,
      run: () => apply(presetLayout(preset, legacyTrendsConfig())),
    })),
    [
      {
        id: "reset",
        label: "Reset layout",
        run: () => apply(presetLayout("default")),
      },
    ],
  ];
}

export interface PanelRenderContext {
  active: boolean;
  visible: boolean;
  mounted: boolean;
  paused: boolean;
  pageWindow: MissionControlWindow;
  state: MissionControlDataState;
  api: Parameters<typeof MissionControlPage>[0]["api"];
  hasTerminalBridge: boolean;
  onConfigChange: (patch: PanelConfig) => void;
  onRunHeartbeat: () => void;
  factoryItem?: ReadWorkflowFactoryItem | undefined;
  onOpenFactorySpec?: ((specId: string) => void) | undefined;
}

export function renderMissionControlPanel(
  panel: PanelInstance,
  context: PanelRenderContext,
): ReactNode {
  const { state, pageWindow } = context;
  const window = panel.config?.window ?? pageWindow;
  switch (panel.kind) {
    case "trends":
      return (
        <MissionControlTrendsPanel
          panelId={panel.id}
          snapshot={state.snapshots[window] ?? null}
          loading={state.loading[window] === true}
          config={panel.config}
          window={window}
          onConfigChange={context.onConfigChange}
        />
      );
    case "workflows":
      return (
        <MissionControlWorkflows
          entries={state.workflows}
          loading={state.workflowsLoading}
          error={state.workflowsError}
          factoryItem={context.factoryItem}
          onOpenFactorySpec={context.onOpenFactorySpec}
        />
      );
    case "events":
      return (
        <MissionControlEventStream
          events={state.snapshots[pageWindow]?.events ?? []}
          paused={context.paused}
        />
      );
    case "heartbeat":
      return (
        <MissionControlHeartbeatSidebar
          snapshot={state.heartbeat}
          loading={state.heartbeatLoading}
          triggering={state.heartbeatTriggering}
          error={state.heartbeatError}
          canRun={Boolean(context.api.heartbeat)}
          onRunNow={context.onRunHeartbeat}
        />
      );
    case "terminal":
      return (
        <section className="mission-control-terminal-pane" aria-label="Workspace terminal">
          {context.mounted && context.hasTerminalBridge ? (
            <TerminalPanel
              api={context.api as ApplicationClient}
              target={MISSION_CONTROL_TERMINAL_TARGET}
              label="Code60 workspace"
              visible={context.active && context.visible}
            />
          ) : (
            <div className="mission-control-terminal-placeholder">
              {context.hasTerminalBridge
                ? "Open Mission Control to start a workspace terminal."
                : "Terminal is unavailable in this session."}
            </div>
          )}
        </section>
      );
    case "snapshot-json":
      return (
        <section className="mission-control-monaco-pane" aria-label="Snapshot JSON">
          <div className="mission-control-graph-header">
            <Dropdown
              id={`${panel.id}-window`}
              className="mission-control-window-dropdown"
              size="sm"
              type="inline"
              titleText="Time window"
              hideLabel
              label={WINDOW_LABELS[window]}
              items={[...MISSION_CONTROL_WINDOWS]}
              selectedItem={window}
              itemToString={(item) => (item ? WINDOW_LABELS[item] : "")}
              onChange={({ selectedItem }) =>
                selectedItem && context.onConfigChange({ window: selectedItem })
              }
            />
          </div>
          <MonacoSlot
            active={context.active}
            text={snapshotJson(state.snapshots[window] ?? null)}
            language="json"
            label="Mission Control snapshot JSON"
          />
        </section>
      );
    case "event-log":
      return (
        <section className="mission-control-monaco-pane" aria-label="Event log">
          <MonacoSlot
            active={context.active}
            text={eventLogText(state.snapshots[pageWindow]?.events ?? [])}
            language="plaintext"
            label="Mission Control event log"
            emptyText="No events in this window yet."
            followTail
          />
        </section>
      );
  }
}

function MonacoSlot({
  active,
  text,
  language,
  label,
  emptyText = "Waiting for telemetry…",
  followTail = false,
}: {
  active: boolean;
  text: string;
  language: "json" | "plaintext";
  label: string;
  emptyText?: string;
  followTail?: boolean;
}) {
  const placeholder = (
    <div className="mission-control-empty">{text ? "Loading editor…" : emptyText}</div>
  );
  if (!active || !text) return placeholder;
  return (
    <Suspense fallback={placeholder}>
      <MissionControlMonacoPanel
        text={text}
        language={language}
        ariaLabel={label}
        followTail={followTail}
      />
    </Suspense>
  );
}
