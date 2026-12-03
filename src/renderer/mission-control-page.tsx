import { Pause, Play, RightPanelClose, RightPanelOpen, Settings } from "@carbon/icons-react";
import {
  Button,
  Checkbox,
  Dropdown,
  InlineNotification,
  RadioButton,
  RadioButtonGroup,
} from "@carbon/react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type ApplicationClient,
  type HeartbeatSnapshot,
  MISSION_CONTROL_METRIC_IDS,
  MISSION_CONTROL_SAMPLE_INTERVAL_MS,
  MISSION_CONTROL_WINDOWS,
  type MissionControlMetricId,
  type MissionControlSnapshot,
  type MissionControlWindow,
  type TerminalTarget,
  type WorkflowList,
  type WorkflowRecord,
} from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";
import { ChatHistoryPanel } from "./chat-history-panel.js";
import { conversationId } from "./chats.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { Icon } from "./icons.js";
import {
  CHART_CURVE_STYLES,
  CHART_SMOOTHING_MODES,
  type ChartCurveStyle,
  type ChartDimensions,
  type ChartSmoothingMode,
  computePlotGeometry,
  DEFAULT_CHART_DIMENSIONS,
  formatMetricValue,
  formatTooltipTimestamp,
  nearestBucketIndex,
  seriesColor,
} from "./mission-control-chart.js";
import {
  type MissionControlChatContext,
  MissionControlChatDrawer,
} from "./mission-control-chat-drawer.js";
import { MissionControlEventStream } from "./mission-control-events.js";
import { MissionControlHeartbeatSidebar } from "./mission-control-heartbeat.js";
import { MissionControlWorkflows } from "./mission-control-workflows.js";
import { TerminalPanel } from "./terminal-panel.js";
import { useDocumentVisible } from "./use-document-visible.js";

const MISSION_CONTROL_TERMINAL_TARGET: TerminalTarget = { kind: "relay" };

const WINDOW_LABELS: Record<MissionControlWindow, string> = {
  "30s": "Last 30s",
  "1m": "Last 1m",
  "2m": "Last 2m",
  "5m": "Last 5m",
  "15m": "Last 15m",
  "1h": "Last 1h",
  "24h": "Last 24h",
};

const CURVE_OPTIONS: readonly { value: ChartCurveStyle; label: string }[] = [
  { value: "linear", label: "Straight" },
  { value: "monotone", label: "Monotone curve" },
];

const SMOOTHING_OPTIONS: readonly { value: ChartSmoothingMode; label: string }[] = [
  { value: "none", label: "Off (raw)" },
  { value: "sma", label: "Moving average (3)" },
  { value: "ema", label: "EMA (all metrics)" },
  { value: "ema-noisy", label: "EMA (noisy metrics only)" },
];

const CURVE_STORAGE_KEY = "code60.missionControl.curveStyle";
const SMOOTHING_STORAGE_KEY = "code60.missionControl.smoothingMode";

function readStoredOption<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const stored = globalThis.localStorage?.getItem(key);
    if (stored && (allowed as readonly string[]).includes(stored)) return stored as T;
  } catch {
    // Ignore storage access errors in restricted/SSR contexts.
  }
  return fallback;
}

function writeStoredOption(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // Ignore storage access errors in restricted/SSR contexts.
  }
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
}) {
  const visible = useDocumentVisible();
  const [windowRange, setWindowRange] = useState<MissionControlWindow>("15m");
  const [curveStyle, setCurveStyle] = useState<ChartCurveStyle>(() =>
    readStoredOption(CURVE_STORAGE_KEY, CHART_CURVE_STYLES, "linear"),
  );
  const [smoothingMode, setSmoothingMode] = useState<ChartSmoothingMode>(() =>
    readStoredOption(SMOOTHING_STORAGE_KEY, CHART_SMOOTHING_MODES, "none"),
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [metricsOpen, setMetricsOpen] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [chatDrawerOpen, setChatDrawerOpen] = useState(false);
  const [terminalMounted, setTerminalMounted] = useState(active);
  const [paused, setPaused] = useState(false);
  const [visibleMetrics, setVisibleMetrics] = useState<Set<MissionControlMetricId>>(
    () => new Set(MISSION_CONTROL_METRIC_IDS),
  );
  const [snapshot, setSnapshot] = useState<MissionControlSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [workflows, setWorkflows] = useState<WorkflowRecord[]>([]);
  const [workflowsLoading, setWorkflowsLoading] = useState(false);
  const [workflowsError, setWorkflowsError] = useState("");
  const [heartbeatSnapshot, setHeartbeatSnapshot] = useState<HeartbeatSnapshot | null>(null);
  const [heartbeatLoading, setHeartbeatLoading] = useState(false);
  const [heartbeatTriggering, setHeartbeatTriggering] = useState(false);
  const [heartbeatError, setHeartbeatError] = useState<string | null>(null);
  const [inspectedIndex, setInspectedIndex] = useState<number | null>(null);
  const [dimensions, setDimensions] = useState<ChartDimensions>(DEFAULT_CHART_DIMENSIONS);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const settingsRef = useRef<HTMLDivElement | null>(null);
  const settingsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const enteredBrowserFullscreenRef = useRef(false);
  const fullscreenDesiredRef = useRef(false);
  const requestSeq = useRef(0);
  const inFlight = useRef(false);
  const workflowRequestSeq = useRef(0);
  const workflowInFlight = useRef(false);
  const workflowsLoadedRef = useRef(false);
  const heartbeatGenerationRef = useRef(0);

  const hasCustomMetrics = visibleMetrics.size !== MISSION_CONTROL_METRIC_IDS.length;
  const hasCustomSettings = curveStyle !== "linear" || smoothingMode !== "none" || hasCustomMetrics;
  const hasTerminalBridge = Boolean(
    api.openTerminal &&
      api.writeTerminal &&
      api.resizeTerminal &&
      api.closeTerminal &&
      api.onTerminalEvent,
  );

  useEffect(() => {
    if (active) setTerminalMounted(true);
  }, [active]);

  const updateCurveStyle = useCallback((next: ChartCurveStyle) => {
    setCurveStyle(next);
    writeStoredOption(CURVE_STORAGE_KEY, next);
  }, []);

  const updateSmoothingMode = useCallback((next: ChartSmoothingMode) => {
    setSmoothingMode(next);
    writeStoredOption(SMOOTHING_STORAGE_KEY, next);
  }, []);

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

  useEffect(() => {
    if (!settingsOpen) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (settingsRef.current && !settingsRef.current.contains(event.target as Node)) {
        setSettingsOpen(false);
      }
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setSettingsOpen(false);
        settingsTriggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [settingsOpen]);

  const loadSnapshot = useCallback(
    async (targetWindow: MissionControlWindow, allowOverlap = false) => {
      if (!api.missionControlSnapshot) {
        setError("Mission Control telemetry is unavailable in this backend.");
        return;
      }
      if (!allowOverlap && inFlight.current) return;
      const seq = ++requestSeq.current;
      inFlight.current = true;
      setLoading(true);
      try {
        const next = await api.missionControlSnapshot({ window: targetWindow });
        if (seq !== requestSeq.current) return;
        setSnapshot(next);
        setError(null);
      } catch (cause) {
        if (seq !== requestSeq.current) return;
        setError(errorMessage(cause, "Could not load Mission Control telemetry."));
      } finally {
        if (seq === requestSeq.current) {
          inFlight.current = false;
          setLoading(false);
        }
      }
    },
    [api],
  );

  const loadWorkflows = useCallback(
    async (allowOverlap = false) => {
      if (!api.workflow) return;
      if (!allowOverlap && workflowInFlight.current) return;
      const seq = ++workflowRequestSeq.current;
      workflowInFlight.current = true;
      if (!workflowsLoadedRef.current) setWorkflowsLoading(true);
      try {
        const listing = (await api.workflow({ action: "list" })) as WorkflowList;
        if (seq !== workflowRequestSeq.current) return;
        workflowsLoadedRef.current = true;
        setWorkflowsError("");
        setWorkflows(listing.entries ?? []);
      } catch {
        // Keep the last verified workflow list on transient refresh errors; say so only when
        // there is no list to keep.
        if (seq === workflowRequestSeq.current && !workflowsLoadedRef.current)
          setWorkflowsError("Could not load workflows.");
      } finally {
        if (seq === workflowRequestSeq.current) {
          workflowInFlight.current = false;
          setWorkflowsLoading(false);
        }
      }
    },
    [api],
  );

  // Immediate refresh whenever the page becomes active or the selected time window changes.
  useEffect(() => {
    if (!active) return;
    setInspectedIndex(null);
    void loadSnapshot(windowRange, true);
  }, [active, windowRange, loadSnapshot]);

  // Immediate and periodic workflow refresh while active, visible, and unpaused.
  useEffect(() => {
    if (!active || !api.workflow) return;
    void loadWorkflows(true);
  }, [active, api.workflow, loadWorkflows]);

  useEffect(() => {
    if (!active || !visible || paused || !api.workflow) return;
    const timer = setInterval(() => {
      void loadWorkflows(false);
    }, 3_000);
    return () => {
      clearInterval(timer);
    };
  }, [active, visible, paused, api.workflow, loadWorkflows]);

  // Load Heartbeat snapshot and subscribe to live updates while Mission Control is active.
  useEffect(() => {
    if (!active || !visible || !api.heartbeat) return;
    const owner = ++heartbeatGenerationRef.current;
    setHeartbeatLoading(true);
    void api
      .heartbeat({ action: "snapshot" })
      .then((next) => {
        if (owner !== heartbeatGenerationRef.current) return;
        setHeartbeatSnapshot(next);
        setHeartbeatError(null);
      })
      .catch((cause) => {
        if (owner !== heartbeatGenerationRef.current) return;
        setHeartbeatError(errorMessage(cause, "Could not load Heartbeat."));
      })
      .finally(() => {
        if (owner === heartbeatGenerationRef.current) setHeartbeatLoading(false);
      });
    const off = api.onHeartbeatChanged?.((next) => {
      if (owner !== heartbeatGenerationRef.current) return;
      setHeartbeatSnapshot(next);
      setHeartbeatLoading(false);
      setHeartbeatError(null);
    });
    return () => {
      heartbeatGenerationRef.current++;
      off?.();
    };
  }, [active, visible, api]);

  const triggerManualHeartbeat = useCallback(async () => {
    if (!api.heartbeat || heartbeatTriggering) return;
    const owner = heartbeatGenerationRef.current;
    setHeartbeatTriggering(true);
    setHeartbeatError(null);
    try {
      const next = await api.heartbeat({ action: "run", mode: "maintain" });
      if (owner !== heartbeatGenerationRef.current) return;
      setHeartbeatSnapshot(next);
    } catch (cause) {
      if (owner !== heartbeatGenerationRef.current) return;
      setHeartbeatError(errorMessage(cause, "Heartbeat run failed."));
    } finally {
      if (owner === heartbeatGenerationRef.current) setHeartbeatTriggering(false);
    }
  }, [api, heartbeatTriggering]);

  // Periodic live refresh while active, visible, and unpaused.
  useEffect(() => {
    if (!active || !visible || paused || !api.missionControlSnapshot) return;
    const intervalMs = Math.max(
      MISSION_CONTROL_SAMPLE_INTERVAL_MS,
      Math.min(5_000, snapshot?.bucketMs ?? 5_000),
    );
    const timer = setInterval(() => {
      void loadSnapshot(windowRange, false);
    }, intervalMs);
    return () => {
      clearInterval(timer);
    };
  }, [active, visible, paused, api, windowRange, snapshot?.bucketMs, loadSnapshot]);

  // Measure chart stage responsively without distorting SVG text labels.
  useEffect(() => {
    const element = stageRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const rect = element.getBoundingClientRect();
      const nextWidth = Math.max(200, Math.round(rect.width - 8));
      const nextHeight = Math.max(160, Math.round(rect.height - 8));
      setDimensions((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight },
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const geometry = useMemo(() => {
    if (!snapshot) return null;
    return computePlotGeometry(snapshot, visibleMetrics, dimensions, {
      curve: curveStyle,
      smoothing: smoothingMode,
    });
  }, [snapshot, visibleMetrics, dimensions, curveStyle, smoothingMode]);

  const allSeries = snapshot?.series ?? [];
  const soloId = visibleMetrics.size === 1 ? [...visibleMetrics][0] : null;

  const setMetricVisible = (id: MissionControlMetricId, checked: boolean) => {
    setVisibleMetrics((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const toggleSoloMetric = (id: MissionControlMetricId) => {
    setVisibleMetrics((prev) => {
      if (prev.size === 1 && prev.has(id)) {
        return new Set(allSeries.map((entry) => entry.id));
      }
      return new Set([id]);
    });
  };

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    if (!geometry) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const localX = ((event.clientX - rect.left) / rect.width) * dimensions.width;
    const idx = nearestBucketIndex(localX, geometry);
    setInspectedIndex(idx);
  };

  const handleStageKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!snapshot || snapshot.timestamps.length === 0) return;
    const lastIndex = snapshot.timestamps.length - 1;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setInspectedIndex((prev) => (prev === null ? lastIndex : Math.max(0, prev - 1)));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setInspectedIndex((prev) => (prev === null ? 0 : Math.min(lastIndex, prev + 1)));
    } else if (event.key === "Home") {
      event.preventDefault();
      setInspectedIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setInspectedIndex(lastIndex);
    } else if (event.key === "Escape") {
      setInspectedIndex(null);
    }
  };

  const clampedInspectedIndex =
    snapshot && inspectedIndex !== null && inspectedIndex < snapshot.timestamps.length
      ? inspectedIndex
      : null;

  const inspectedTimestamp =
    snapshot && clampedInspectedIndex !== null
      ? (snapshot.timestamps[clampedInspectedIndex] ?? null)
      : null;

  const inspectedX =
    geometry && clampedInspectedIndex !== null
      ? (geometry.xPositions[clampedInspectedIndex] ?? null)
      : null;

  const tooltipAlignRight =
    geometry !== null &&
    inspectedX !== null &&
    inspectedX > geometry.plotLeft + geometry.plotWidth * 0.62;

  const startedAtMs = snapshot ? Date.parse(snapshot.startedAt) : Number.NaN;
  const hasPreStartupSpan =
    snapshot !== null && Number.isFinite(startedAtMs) && startedAtMs > snapshot.windowStartMs;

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
      {error && (
        <div className="mission-control-notice">
          <ErrorNotice title="Telemetry error" message={error} />
        </div>
      )}

      {snapshot?.usageUnavailable && (
        <div className="mission-control-notice">
          <InlineNotification
            kind="warning"
            title="Usage store unavailable"
            subtitle="Historical token estimates could not be read. Live CPU and running-agent sampling continues."
            lowContrast
            hideCloseButton
          />
        </div>
      )}

      <div className="mission-control-layout">
        {active && chatContext && (
          <ChatHistoryPanel
            open={historyOpen}
            onOpenChange={setHistoryOpen}
            chatOpen={active && chatDrawerOpen}
            conversationVisible={active && chatDrawerOpen && !chatContext.navigation.projectPending}
            chats={chatSnapshot?.chats ?? []}
            runs={chatContext.navigationRuns}
            openProjects={chatSnapshot?.openProjects}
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

        <section
          className="mission-control-chart-panel"
          aria-label="Mission Control telemetry graph"
        >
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
              <h1 className="mission-control-heading">MISSION CONTROL</h1>
              {geometry?.yAxisTitle && (
                <span className="mission-control-chart-scale">{geometry.yAxisTitle}</span>
              )}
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
                titleText="Time window"
                hideLabel
                label={WINDOW_LABELS[windowRange]}
                items={[...MISSION_CONTROL_WINDOWS]}
                selectedItem={windowRange}
                itemToString={(item) => (item ? WINDOW_LABELS[item] : "")}
                onChange={({ selectedItem }) => {
                  if (selectedItem) setWindowRange(selectedItem);
                }}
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

              <div className="mission-control-settings-anchor" ref={settingsRef}>
                <Button
                  ref={settingsTriggerRef}
                  id="mission-control-settings-trigger"
                  type="button"
                  kind="ghost"
                  size="sm"
                  className="mission-control-settings-trigger"
                  data-customized={hasCustomSettings ? "true" : "false"}
                  renderIcon={Settings}
                  aria-haspopup="dialog"
                  aria-expanded={settingsOpen}
                  aria-controls="mission-control-settings-popover"
                  onClick={() => setSettingsOpen((prev) => !prev)}
                >
                  Settings
                </Button>

                {settingsOpen && (
                  <div
                    id="mission-control-settings-popover"
                    className="mission-control-settings-popover"
                    role="dialog"
                    aria-label="Mission Control chart settings"
                  >
                    <div className="mission-control-settings-header">
                      <span className="mission-control-settings-title">Chart settings</span>
                      {hasCustomSettings && (
                        <button
                          type="button"
                          className="mission-control-sidebar-reset"
                          onClick={() => {
                            updateCurveStyle("linear");
                            updateSmoothingMode("none");
                            setVisibleMetrics(new Set(MISSION_CONTROL_METRIC_IDS));
                          }}
                        >
                          Reset
                        </button>
                      )}
                    </div>

                    <div className="mission-control-settings-body">
                      <div className="mission-control-settings-options">
                        <RadioButtonGroup
                          name="mission-control-curve-style"
                          legendText="Line style"
                          orientation="vertical"
                          valueSelected={curveStyle}
                          onChange={(selection) => {
                            if (selection === "linear" || selection === "monotone") {
                              updateCurveStyle(selection);
                            }
                          }}
                        >
                          {CURVE_OPTIONS.map((option) => (
                            <RadioButton
                              key={option.value}
                              id={`mc-curve-${option.value}`}
                              value={option.value}
                              labelText={option.label}
                            />
                          ))}
                        </RadioButtonGroup>

                        <RadioButtonGroup
                          name="mission-control-smoothing-mode"
                          legendText="Data smoothing"
                          orientation="vertical"
                          valueSelected={smoothingMode}
                          onChange={(selection) => {
                            if (
                              selection === "none" ||
                              selection === "sma" ||
                              selection === "ema" ||
                              selection === "ema-noisy"
                            ) {
                              updateSmoothingMode(selection);
                            }
                          }}
                        >
                          {SMOOTHING_OPTIONS.map((option) => (
                            <RadioButton
                              key={option.value}
                              id={`mc-smoothing-${option.value}`}
                              value={option.value}
                              labelText={option.label}
                            />
                          ))}
                        </RadioButtonGroup>
                      </div>

                      {allSeries.length > 0 && (
                        <section
                          className="mission-control-settings-series"
                          aria-label="Tracked metrics"
                        >
                          {(
                            [
                              { group: "overview", heading: "Metrics" },
                              { group: "events", heading: "Events" },
                            ] as const
                          ).map(({ group, heading }) => {
                            const entries = allSeries
                              .map((entry, index) => ({ entry, index }))
                              .filter(({ entry }) => entry.group === group);
                            if (entries.length === 0) return null;
                            return (
                              <div key={group} className="mission-control-metric-section">
                                <div className="mission-control-sidebar-section-header">
                                  <span>{heading}</span>
                                  {group === "overview" && soloId && (
                                    <button
                                      type="button"
                                      className="mission-control-sidebar-reset"
                                      onClick={() =>
                                        setVisibleMetrics(
                                          new Set(allSeries.map((entry) => entry.id)),
                                        )
                                      }
                                    >
                                      Show all
                                    </button>
                                  )}
                                </div>
                                <ul className="mission-control-metric-list">
                                  {entries.map(({ entry, index }) => {
                                    const isVisible = visibleMetrics.has(entry.id);
                                    const isSolo = soloId === entry.id;
                                    const color = seriesColor(entry.id, index);
                                    const rowStyle = {
                                      "--mc-swatch-color": color,
                                    } as CSSProperties;
                                    const peakText = formatMetricValue(
                                      entry.peak,
                                      entry.unit,
                                      "compact",
                                    );
                                    const primaryValue =
                                      entry.group === "events"
                                        ? (entry.total ?? entry.latest)
                                        : entry.latest;
                                    const subLabel =
                                      entry.group === "events"
                                        ? `Peak ${peakText}/bucket`
                                        : `Peak ${peakText}`;

                                    return (
                                      <li
                                        key={entry.id}
                                        className="mission-control-metric-row"
                                        data-metric={entry.id}
                                        data-hidden={isVisible ? "false" : "true"}
                                        style={rowStyle}
                                      >
                                        <Checkbox
                                          id={`mc-metric-${entry.id}`}
                                          className="mission-control-metric-checkbox"
                                          labelText={`Toggle ${entry.label}`}
                                          hideLabel
                                          checked={isVisible}
                                          onChange={(_event, { checked }) =>
                                            setMetricVisible(entry.id, checked)
                                          }
                                        />
                                        <span
                                          className="mission-control-swatch"
                                          aria-hidden="true"
                                        />
                                        <button
                                          type="button"
                                          className="mission-control-metric-label-button"
                                          title={`${entry.label} — ${subLabel}. Click to ${isSolo ? "show all metrics" : "isolate on native axis"}.`}
                                          onClick={() => toggleSoloMetric(entry.id)}
                                        >
                                          <span className="mission-control-metric-name">
                                            {entry.label}
                                          </span>
                                          <span className="mission-control-metric-peak">
                                            {subLabel}
                                          </span>
                                        </button>
                                        <span className="mission-control-metric-value">
                                          {formatMetricValue(primaryValue, entry.unit, "compact")}
                                        </span>
                                      </li>
                                    );
                                  })}
                                </ul>
                              </div>
                            );
                          })}
                        </section>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <Button
                id="mission-control-metrics-toggle"
                type="button"
                kind="ghost"
                size="sm"
                hasIconOnly
                iconDescription={metricsOpen ? "Hide heartbeat sidebar" : "Show heartbeat sidebar"}
                tooltipPosition="bottom"
                tooltipAlignment="end"
                aria-expanded={metricsOpen}
                aria-controls="mission-control-metrics-sidebar"
                renderIcon={metricsOpen ? RightPanelClose : RightPanelOpen}
                onClick={() => setMetricsOpen((prev) => !prev)}
              />
            </div>
          </div>

          <div className="mission-control-body">
            <div className="mission-control-split">
              <div className="mission-control-top-row">
                <div className="mission-control-graph-pane">
                  <div className="mission-control-graph-header">
                    <h2 className="mission-control-graph-title">TRENDS</h2>
                  </div>
                  <div
                    ref={stageRef}
                    className="mission-control-chart-stage"
                    role="slider"
                    aria-label="Inspect Mission Control telemetry timeline"
                    aria-valuemin={0}
                    aria-valuemax={Math.max(0, (snapshot?.timestamps.length ?? 1) - 1)}
                    aria-valuenow={
                      clampedInspectedIndex ?? Math.max(0, (snapshot?.timestamps.length ?? 1) - 1)
                    }
                    aria-valuetext={
                      inspectedTimestamp !== null && snapshot
                        ? formatTooltipTimestamp(inspectedTimestamp, snapshot.window)
                        : "Latest sample"
                    }
                    tabIndex={0}
                    onKeyDown={handleStageKeyDown}
                    onBlur={() => setInspectedIndex(null)}
                  >
                    {!snapshot || !geometry ? (
                      <div className="mission-control-empty">
                        {loading ? "Loading live telemetry…" : "Waiting for telemetry samples…"}
                      </div>
                    ) : geometry.series.length === 0 ? (
                      <div className="mission-control-empty">
                        Enable at least one metric in the sidebar to display its trend line.
                      </div>
                    ) : (
                      <>
                        <svg
                          className="mission-control-svg"
                          viewBox={`0 0 ${dimensions.width} ${dimensions.height}`}
                          preserveAspectRatio="none"
                          role="img"
                          aria-label={`Line chart showing ${geometry.series
                            .map(
                              (item) =>
                                `${item.series.label} (${formatMetricValue(
                                  item.series.group === "events"
                                    ? (item.series.total ?? item.series.latest)
                                    : item.series.latest,
                                  item.series.unit,
                                  "exact",
                                  item.series.id,
                                )})`,
                            )
                            .join(", ")} over ${WINDOW_LABELS[windowRange]}`}
                          onPointerMove={handlePointerMove}
                          onPointerLeave={() => setInspectedIndex(null)}
                        >
                          {/* Horizontal gridlines */}
                          {geometry.yGridlines.map((position) => (
                            <line
                              key={`y-${position}`}
                              x1={geometry.plotLeft}
                              y1={position}
                              x2={geometry.plotRight}
                              y2={position}
                              className="mission-control-gridline"
                            />
                          ))}

                          {/* Base axis */}
                          <line
                            x1={geometry.plotLeft}
                            y1={geometry.plotBottom}
                            x2={geometry.plotRight}
                            y2={geometry.plotBottom}
                            className="mission-control-axis-line"
                          />

                          {/* X-axis timestamp ticks */}
                          {geometry.xTicks.map((tick, idx) => (
                            <g key={`x-${tick.position}`}>
                              <line
                                x1={tick.position}
                                y1={geometry.plotBottom}
                                x2={tick.position}
                                y2={geometry.plotBottom + 5}
                                className="mission-control-axis-line"
                              />
                              <text
                                x={tick.position}
                                y={geometry.plotBottom + 20}
                                textAnchor={
                                  idx === 0
                                    ? "start"
                                    : idx === geometry.xTicks.length - 1
                                      ? "end"
                                      : "middle"
                                }
                                className="mission-control-axis-label"
                              >
                                {tick.label}
                              </text>
                            </g>
                          ))}

                          {/* Subtle area fill when a single metric is isolated */}
                          {geometry.mode === "native" &&
                            geometry.series.map((item) =>
                              item.areaSegments.map((segment) => (
                                <path
                                  key={`area-${item.series.id}-${segment.startIndex}`}
                                  d={segment.path}
                                  fill={item.color}
                                  className="mission-control-area"
                                />
                              )),
                            )}

                          {/* Plotted metric lines and isolated single-sample points */}
                          {geometry.series.map((item) => (
                            <g key={`series-${item.series.id}`} data-series={item.series.id}>
                              {item.segments.map((segment) => (
                                <path
                                  key={`line-${item.series.id}-${segment.startIndex}`}
                                  d={segment.path}
                                  stroke={item.color}
                                  strokeDasharray={item.dashArray}
                                  className="mission-control-line"
                                />
                              ))}
                              {item.isolatedPoints.map((pt) => (
                                <circle
                                  key={`dot-${item.series.id}-${pt.index}`}
                                  cx={pt.x}
                                  cy={pt.y}
                                  r={3.5}
                                  fill={item.color}
                                  className="mission-control-point-dot"
                                />
                              ))}
                            </g>
                          ))}

                          {/* Hover / keyboard inspection crosshair and highlighted sample dots */}
                          {clampedInspectedIndex !== null && inspectedX !== null && (
                            <g className="mission-control-inspection">
                              <line
                                x1={inspectedX}
                                y1={geometry.plotTop}
                                x2={inspectedX}
                                y2={geometry.plotBottom}
                                className="mission-control-crosshair"
                              />
                              {geometry.series.map((item) => {
                                const pt = item.pointsByIndex[clampedInspectedIndex];
                                if (!pt) return null;
                                return (
                                  <circle
                                    key={`active-${item.series.id}`}
                                    cx={pt.x}
                                    cy={pt.y}
                                    r={4.5}
                                    fill={item.color}
                                    className="mission-control-point-dot"
                                  />
                                );
                              })}
                            </g>
                          )}
                        </svg>

                        {clampedInspectedIndex !== null && inspectedTimestamp !== null && (
                          <div
                            className="mission-control-tooltip"
                            role="status"
                            style={
                              tooltipAlignRight
                                ? {
                                    right: `${Math.max(16, dimensions.width - (inspectedX ?? 0) + 16)}px`,
                                  }
                                : { left: `${Math.max(16, (inspectedX ?? 0) + 16)}px` }
                            }
                          >
                            <div className="mission-control-tooltip-time">
                              {formatTooltipTimestamp(inspectedTimestamp, snapshot.window)}
                            </div>
                            <div className="mission-control-tooltip-rows">
                              {geometry.series.map((item) => {
                                const raw = item.series.values[clampedInspectedIndex] ?? null;
                                const pt = item.pointsByIndex[clampedInspectedIndex] ?? null;
                                const showSmoothed =
                                  smoothingMode !== "none" &&
                                  raw !== null &&
                                  pt !== null &&
                                  Math.abs(pt.value - raw) > 0.05;
                                const smoothedLabel =
                                  pt === null
                                    ? null
                                    : item.series.unit === "count"
                                      ? pt.value.toFixed(1)
                                      : formatMetricValue(
                                          pt.value,
                                          item.series.unit,
                                          "compact",
                                          item.series.id,
                                        );
                                return (
                                  <div key={item.series.id} className="mission-control-tooltip-row">
                                    <span className="mission-control-tooltip-label">
                                      <span
                                        className="mission-control-swatch"
                                        style={{ "--mc-swatch-color": item.color } as CSSProperties}
                                        aria-hidden="true"
                                      />
                                      <span>{item.series.shortLabel}</span>
                                    </span>
                                    <span className="mission-control-tooltip-value">
                                      {raw === null
                                        ? "Not sampled"
                                        : formatMetricValue(
                                            raw,
                                            item.series.unit,
                                            "exact",
                                            item.series.id,
                                          )}
                                      {showSmoothed && smoothedLabel !== null && (
                                        <span className="mission-control-tooltip-smoothed">
                                          {" "}
                                          ({smoothingMode === "sma" ? "avg" : "EMA"} {smoothedLabel}
                                          )
                                        </span>
                                      )}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  {hasPreStartupSpan && (
                    <div className="mission-control-chart-footer">
                      Live host and agent sampling began at{" "}
                      {formatTooltipTimestamp(startedAtMs, snapshot.window)}. Earlier intervals
                      display historical token spend only.
                    </div>
                  )}
                </div>

                <MissionControlWorkflows
                  entries={workflows}
                  loading={workflowsLoading}
                  error={workflowsError}
                />
              </div>

              <div className="mission-control-bottom-row">
                <MissionControlEventStream events={snapshot?.events ?? []} paused={paused} />

                <section className="mission-control-terminal-pane" aria-label="Workspace terminal">
                  {terminalMounted && hasTerminalBridge ? (
                    <TerminalPanel
                      api={api as ApplicationClient}
                      target={MISSION_CONTROL_TERMINAL_TARGET}
                      label="Code60 workspace"
                      visible={active}
                    />
                  ) : (
                    <div className="mission-control-terminal-placeholder">
                      <div className="mission-control-terminal-placeholder-header">Terminal</div>
                      <div className="mission-control-terminal-placeholder-body">
                        {hasTerminalBridge
                          ? "Open Mission Control to start a workspace terminal."
                          : "Terminal is unavailable in this session."}
                      </div>
                    </div>
                  )}
                </section>
              </div>
            </div>

            {metricsOpen && (
              <MissionControlHeartbeatSidebar
                snapshot={heartbeatSnapshot}
                loading={heartbeatLoading}
                triggering={heartbeatTriggering}
                error={heartbeatError}
                canRun={Boolean(api.heartbeat)}
                onRunNow={() => void triggerManualHeartbeat()}
              />
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
