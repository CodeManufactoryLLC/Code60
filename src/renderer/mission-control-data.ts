import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  type ApplicationClient,
  type HeartbeatSnapshot,
  MISSION_CONTROL_SAMPLE_INTERVAL_MS,
  type MissionControlSnapshot,
  type MissionControlWindow,
  type WorkflowList,
  type WorkflowRecord,
} from "../bridge/index.js";
import { errorMessage } from "./error-message.js";

/**
 * Live data for every Mission Control panel. One store fetches each time window that open panels
 * need once, so two Trends panels on the same window share requests, and keeps the page's rules:
 * refresh at once when activated, poll only while active, visible and unpaused, never let a stale
 * response overwrite a newer one, and keep the last good workflow list through transient errors.
 */

export type MissionControlDataApi = Pick<ApplicationClient, "missionControlSnapshot"> &
  Partial<Pick<ApplicationClient, "workflow" | "heartbeat" | "onHeartbeatChanged">>;

export interface MissionControlDataState {
  snapshots: Partial<Record<MissionControlWindow, MissionControlSnapshot>>;
  loading: Partial<Record<MissionControlWindow, boolean>>;
  errors: Partial<Record<MissionControlWindow, string>>;
  workflows: WorkflowRecord[];
  workflowsLoading: boolean;
  workflowsError: string;
  heartbeat: HeartbeatSnapshot | null;
  heartbeatLoading: boolean;
  heartbeatTriggering: boolean;
  heartbeatError: string | null;
}

export interface MissionControlDataOptions {
  active: boolean;
  visible: boolean;
  paused: boolean;
  windows: readonly MissionControlWindow[];
}

export interface DataTimers {
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export const WORKFLOW_POLL_MS = 3_000;

const EMPTY_STATE: MissionControlDataState = {
  snapshots: {},
  loading: {},
  errors: {},
  workflows: [],
  workflowsLoading: false,
  workflowsError: "",
  heartbeat: null,
  heartbeatLoading: false,
  heartbeatTriggering: false,
  heartbeatError: null,
};

const realTimers: DataTimers = {
  setInterval: (callback, ms) => globalThis.setInterval(callback, ms),
  clearInterval: (handle) => globalThis.clearInterval(handle as ReturnType<typeof setInterval>),
};

export class MissionControlData {
  private state: MissionControlDataState = EMPTY_STATE;
  private readonly listeners = new Set<() => void>();
  private options: MissionControlDataOptions = {
    active: false,
    visible: true,
    paused: false,
    windows: [],
  };
  private readonly snapshotSeq = new Map<MissionControlWindow, number>();
  private readonly snapshotInFlight = new Set<MissionControlWindow>();
  private snapshotTimer: { handle: unknown; ms: number } | null = null;
  private workflowSeq = 0;
  private workflowInFlight = false;
  private workflowsLoaded = false;
  private workflowTimer: unknown = null;
  private heartbeatGeneration = 0;
  private heartbeatOff: (() => void) | null = null;
  private heartbeatSubscribed = false;

  constructor(
    private readonly api: MissionControlDataApi,
    private readonly timers: DataTimers = realTimers,
  ) {}

  getState = (): MissionControlDataState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private update(patch: Partial<MissionControlDataState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  configure(next: MissionControlDataOptions): void {
    const previous = this.options;
    this.options = { ...next, windows: [...next.windows] };
    if (next.active) {
      for (const window of next.windows) {
        if (!previous.active || !previous.windows.includes(window))
          void this.loadSnapshot(window, true);
      }
      if (!previous.active) void this.loadWorkflows(true);
    }
    this.syncSnapshotTimer();
    this.syncWorkflowTimer();
    this.syncHeartbeat();
  }

  dispose(): void {
    this.configure({ active: false, visible: false, paused: true, windows: [] });
  }

  private polling(): boolean {
    return this.options.active && this.options.visible && !this.options.paused;
  }

  private snapshotIntervalMs(): number {
    const buckets = this.options.windows.map(
      (window) => this.state.snapshots[window]?.bucketMs ?? 5_000,
    );
    return Math.max(MISSION_CONTROL_SAMPLE_INTERVAL_MS, Math.min(5_000, ...buckets));
  }

  private syncSnapshotTimer(): void {
    const wanted =
      this.polling() && this.options.windows.length > 0 && Boolean(this.api.missionControlSnapshot);
    const ms = wanted ? this.snapshotIntervalMs() : 0;
    if (this.snapshotTimer && (!wanted || this.snapshotTimer.ms !== ms)) {
      this.timers.clearInterval(this.snapshotTimer.handle);
      this.snapshotTimer = null;
    }
    if (wanted && !this.snapshotTimer) {
      const handle = this.timers.setInterval(() => {
        for (const window of this.options.windows) void this.loadSnapshot(window, false);
      }, ms);
      this.snapshotTimer = { handle, ms };
    }
  }

  private syncWorkflowTimer(): void {
    const wanted = this.polling() && Boolean(this.api.workflow);
    if (!wanted && this.workflowTimer !== null) {
      this.timers.clearInterval(this.workflowTimer);
      this.workflowTimer = null;
    } else if (wanted && this.workflowTimer === null) {
      this.workflowTimer = this.timers.setInterval(
        () => void this.loadWorkflows(false),
        WORKFLOW_POLL_MS,
      );
    }
  }

  /** Load one window's snapshot. Overlapping loads are allowed only for user-driven refreshes. */
  async loadSnapshot(window: MissionControlWindow, allowOverlap: boolean): Promise<void> {
    if (!this.api.missionControlSnapshot) {
      this.update({
        errors: {
          ...this.state.errors,
          [window]: "Mission Control telemetry is unavailable in this backend.",
        },
      });
      return;
    }
    if (!allowOverlap && this.snapshotInFlight.has(window)) return;
    const seq = (this.snapshotSeq.get(window) ?? 0) + 1;
    this.snapshotSeq.set(window, seq);
    this.snapshotInFlight.add(window);
    this.update({ loading: { ...this.state.loading, [window]: true } });
    const current = () => this.snapshotSeq.get(window) === seq;
    try {
      const snapshot = await this.api.missionControlSnapshot({ window });
      if (!current()) return;
      const { [window]: _cleared, ...errors } = this.state.errors;
      this.update({ snapshots: { ...this.state.snapshots, [window]: snapshot }, errors });
      this.syncSnapshotTimer();
    } catch (cause) {
      if (!current()) return;
      this.update({
        errors: {
          ...this.state.errors,
          [window]: errorMessage(cause, "Could not load Mission Control telemetry."),
        },
      });
    } finally {
      if (current()) {
        this.snapshotInFlight.delete(window);
        this.update({ loading: { ...this.state.loading, [window]: false } });
      }
    }
  }

  async loadWorkflows(allowOverlap: boolean): Promise<void> {
    if (!this.api.workflow) return;
    if (!allowOverlap && this.workflowInFlight) return;
    const seq = ++this.workflowSeq;
    this.workflowInFlight = true;
    if (!this.workflowsLoaded) this.update({ workflowsLoading: true });
    try {
      const listing = (await this.api.workflow({ action: "list" })) as WorkflowList;
      if (seq !== this.workflowSeq) return;
      this.workflowsLoaded = true;
      this.update({ workflows: listing.entries ?? [], workflowsError: "" });
    } catch {
      // Keep the last verified list on transient refresh errors; say so only when there is none.
      if (seq === this.workflowSeq && !this.workflowsLoaded) {
        this.update({ workflowsError: "Could not load workflows." });
      }
    } finally {
      if (seq === this.workflowSeq) {
        this.workflowInFlight = false;
        this.update({ workflowsLoading: false });
      }
    }
  }

  private syncHeartbeat(): void {
    const wanted = this.options.active && this.options.visible && Boolean(this.api.heartbeat);
    if (wanted === this.heartbeatSubscribed) return;
    this.heartbeatSubscribed = wanted;
    const owner = ++this.heartbeatGeneration;
    if (!wanted) {
      this.heartbeatOff?.();
      this.heartbeatOff = null;
      return;
    }
    this.update({ heartbeatLoading: true });
    void this.api
      .heartbeat?.({ action: "snapshot" })
      .then((heartbeat) => {
        if (owner === this.heartbeatGeneration) this.update({ heartbeat, heartbeatError: null });
      })
      .catch((cause: unknown) => {
        if (owner === this.heartbeatGeneration) {
          this.update({ heartbeatError: errorMessage(cause, "Could not load Heartbeat.") });
        }
      })
      .finally(() => {
        if (owner === this.heartbeatGeneration) this.update({ heartbeatLoading: false });
      });
    this.heartbeatOff =
      this.api.onHeartbeatChanged?.((heartbeat) => {
        if (owner !== this.heartbeatGeneration) return;
        this.update({ heartbeat, heartbeatLoading: false, heartbeatError: null });
      }) ?? null;
  }

  async runHeartbeat(): Promise<void> {
    if (!this.api.heartbeat || this.state.heartbeatTriggering) return;
    const owner = this.heartbeatGeneration;
    this.update({ heartbeatTriggering: true, heartbeatError: null });
    try {
      const heartbeat = await this.api.heartbeat({ action: "run", mode: "maintain" });
      if (owner === this.heartbeatGeneration) this.update({ heartbeat });
    } catch (cause) {
      if (owner === this.heartbeatGeneration) {
        this.update({ heartbeatError: errorMessage(cause, "Could not run Heartbeat.") });
      }
    } finally {
      if (owner === this.heartbeatGeneration) this.update({ heartbeatTriggering: false });
    }
  }
}

export function useMissionControlData(
  api: MissionControlDataApi,
  options: MissionControlDataOptions,
): { state: MissionControlDataState; data: MissionControlData } {
  const data = useMemo(() => new MissionControlData(api), [api]);
  const { active, visible, paused } = options;
  const windowsKey = options.windows.join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: windowsKey stands in for the windows array.
  useEffect(() => {
    data.configure({ active, visible, paused, windows: options.windows });
  }, [data, active, visible, paused, windowsKey]);
  useEffect(() => () => data.dispose(), [data]);
  const state = useSyncExternalStore(data.subscribe, data.getState, data.getState);
  return { state, data };
}
