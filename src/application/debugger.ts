import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  DEBUG_LIMITS,
  DEBUG_REPAIRS,
  DEBUG_STATE_FORMAT,
  type DebugAutonomyDomain,
  type DebugCase,
  type DebugPersistedState,
  type DebugRepairAttempt,
  type DebugRequest,
  type DebugSnapshot,
  debugAutonomy,
  debugPersistedStateSchema,
  debugRepairAvailability,
  type HealthCheckId,
  type HealthRunScope,
  type HealthSnapshot,
  type HeartbeatActionId,
  type HeartbeatPolicy,
  type HeartbeatSnapshot,
  withDebugAutonomy,
} from "../bridge/index.js";
import {
  applyDebugObservations,
  closeDebugCase,
  type DebugObservations,
  debugMetrics,
  healthObservations,
  healthRowSignature,
  heartbeatObservations,
  recordDebugRepair,
} from "../core/index.js";
import {
  code60Paths,
  diagnosticMessage,
  fileCode,
  privateDirectory,
  readPrivateJson,
  writePrivateJson,
} from "../platform/index.js";

export interface DebuggerPorts {
  env: Readonly<NodeJS.ProcessEnv>;
  now?: () => Date;
  newId?: () => string;
  /** Runs Health Check probes; passive scopes only, so diagnosis never calls a provider. */
  runHealthCheck(scope: HealthRunScope): Promise<HealthSnapshot>;
  /** Runs a Heartbeat sweep in inspect mode, which reports without fixing. */
  inspectHeartbeat(): Promise<HeartbeatSnapshot>;
  /** Runs the named Heartbeat actions in maintain mode, for a repair. */
  runHeartbeatActions?(actionIds: readonly HeartbeatActionId[]): Promise<HeartbeatSnapshot>;
  /** The live Heartbeat policy, which holds the autonomy switches. */
  heartbeatPolicy?(): HeartbeatPolicy;
  updateHeartbeatPolicy?(policy: HeartbeatPolicy): Promise<HeartbeatSnapshot>;
}

const emptyState = (): DebugPersistedState => ({
  format: DEBUG_STATE_FORMAT,
  revision: 0,
  lastHeartbeatRunId: null,
  cases: [],
});

/**
 * Universal Debugger. Keeps the case list in `$XDG_STATE_HOME/code60/debugger`, folds in what
 * Health Check and Heartbeat report (pushed by the gateway as detectors, or pulled on Diagnose
 * and Check again), and lets a person close a case. A repair runs the one Heartbeat action that
 * owns the fix, then checks the case again; the Debugger never changes anything else itself.
 * Repairs run one at a time, within a per-case budget, and only where autonomy allows.
 */
export class DebuggerService {
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly statePath: string;
  private state: DebugPersistedState = emptyState();
  private diskState: unknown;
  private loading: Promise<void> | undefined;
  private saving: Promise<void> = Promise.resolve();
  private storageWarning: string | null = null;
  private diagnosing: Promise<DebugSnapshot> | null = null;
  private lastDiagnosedAt: string | null = null;
  private stopped = false;
  private repairs: Promise<unknown> = Promise.resolve();
  private readonly repairing = new Set<string>();
  private autonomyKey = "";
  private readonly listeners = new Set<(snapshot: DebugSnapshot) => void>();

  constructor(private readonly ports: DebuggerPorts) {
    this.now = ports.now ?? (() => new Date());
    this.newId = ports.newId ?? randomUUID;
    this.statePath = join(code60Paths(ports.env).debugger, "state.json");
  }

  subscribe(listener: (snapshot: DebugSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snapshot = this.snapshot();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        /* A subscriber error must not affect the debugger. */
      }
    }
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.load();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.diagnosing?.catch(() => {});
    await this.repairs;
    await this.saving;
  }

  private load(): Promise<void> {
    this.loading ??= this.read();
    return this.loading;
  }

  private async read(): Promise<void> {
    try {
      const raw = await readPrivateJson(this.statePath, DEBUG_LIMITS.stateBytes);
      this.state = debugPersistedStateSchema.parse(raw);
      this.diskState = raw;
      this.storageWarning = null;
    } catch (error) {
      this.state = emptyState();
      this.diskState = undefined;
      // A missing file is a first start. Anything else is kept untouched on disk and reported.
      this.storageWarning =
        fileCode(error) === "ENOENT"
          ? null
          : `Debugger cases could not be loaded: ${diagnosticMessage(error, 200)}`;
    }
  }

  private persist(): Promise<void> {
    const write = this.saving.then(() => this.write());
    this.saving = write.catch(() => {});
    return write;
  }

  private async write(): Promise<void> {
    // Never overwrite a file that could not be read.
    if (this.storageWarning && this.diskState === undefined) return;
    try {
      await privateDirectory(code60Paths(this.ports.env).debugger);
      const next = debugPersistedStateSchema.parse(this.state);
      await writePrivateJson(this.statePath, next, this.diskState, DEBUG_LIMITS.stateBytes);
      this.diskState = structuredClone(next);
      this.storageWarning = null;
    } catch (error) {
      this.storageWarning = `Debugger cases could not be saved: ${diagnosticMessage(error, 200)}`;
    }
  }

  snapshot(): DebugSnapshot {
    const open = this.state.cases.filter((item) => item.state === "open");
    const history = this.state.cases.filter((item) => item.state !== "open");
    return structuredClone({
      revision: this.state.revision,
      diagnosing: this.diagnosing !== null,
      lastDiagnosedAt: this.lastDiagnosedAt,
      open,
      history,
      metrics: debugMetrics(this.state.cases, this.now()),
      storageWarning: this.storageWarning,
      autonomy: this.autonomy(),
      repairing: [...this.repairing],
    });
  }

  private autonomy(): Record<DebugAutonomyDomain, boolean> | null {
    const policy = this.ports.heartbeatPolicy?.();
    return policy ? debugAutonomy(policy) : null;
  }

  private async apply(
    observations: DebugObservations,
    personSignature?: string,
  ): Promise<Map<string, string>> {
    await this.load();
    const result = applyDebugObservations(this.state, observations, {
      now: this.now(),
      newId: this.newId,
      ...(personSignature ? { personSignature } : {}),
    });
    if (result.changed) {
      this.state = result.state;
      await this.persist();
      this.emit();
    }
    return result.caseIds;
  }

  /** Detector: a Health Check snapshot changed. */
  async observeHealth(snapshot: HealthSnapshot): Promise<void> {
    if (this.stopped) return;
    await this.apply(healthObservations(snapshot));
    this.repairAutomatically();
  }

  /**
   * Starts one automatic repair for each open Health Check case that has a repair, is allowed
   * one, and has never been tried. A case Code60 already tried waits for a person or for the
   * problem to clear, so a repair that does not help can never loop.
   */
  private repairAutomatically(): void {
    if (this.stopped || !this.ports.runHeartbeatActions) return;
    const autonomy = this.autonomy();
    for (const item of this.state.cases) {
      if (item.state !== "open" || item.attempts?.length || this.repairing.has(item.id)) continue;
      if (item.symptoms[0]?.source !== "health-check") continue;
      if (!debugRepairAvailability(item, autonomy, this.now()).available) continue;
      void this.repair(item.id, "automatic").catch(() => {});
    }
  }

  /** Detector: Heartbeat changed; each completed sweep is read once. */
  async observeHeartbeat(snapshot: HeartbeatSnapshot): Promise<void> {
    if (this.stopped) return;
    await this.load();
    const key = snapshot.policy ? JSON.stringify(debugAutonomy(snapshot.policy)) : "";
    if (key && key !== this.autonomyKey) {
      // A change made on the Heartbeat page moves the same switches the Debugger shows.
      const known = this.autonomyKey !== "";
      this.autonomyKey = key;
      if (known) this.emit();
    }
    const run = snapshot.lastCompletedRun;
    if (!run || run.id === this.state.lastHeartbeatRunId) return;
    this.state = { ...this.state, lastHeartbeatRunId: run.id };
    const before = this.state.revision;
    await this.apply(heartbeatObservations(run));
    // Remember the sweep even when it changed no case, so it is never read twice.
    if (this.state.revision === before) await this.persist();
  }

  async handle(request: DebugRequest): Promise<DebugSnapshot> {
    await this.load();
    switch (request.action) {
      case "snapshot":
        return this.snapshot();
      case "diagnose":
        return this.diagnose();
      case "recheck":
        return this.recheck(request.caseId);
      case "close": {
        this.state = closeDebugCase(this.state, request.caseId, this.now());
        await this.persist();
        this.emit();
        return this.snapshot();
      }
      case "open":
        return this.openFromHealthRow(request.checkId, request.targetId);
      case "repair":
        await this.repair(request.caseId, "person");
        return this.snapshot();
      case "autonomy":
        return this.setAutonomy(request.domain, request.enabled);
    }
  }

  /** One autonomy switch, written to the Heartbeat policy so both pages agree. */
  private async setAutonomy(domain: DebugAutonomyDomain, enabled: boolean): Promise<DebugSnapshot> {
    const policy = this.ports.heartbeatPolicy?.();
    if (!policy || !this.ports.updateHeartbeatPolicy) {
      throw new Error("Could not reach Maintenance. Reload the page.");
    }
    const updated = await this.ports.updateHeartbeatPolicy(
      withDebugAutonomy(policy, domain, enabled),
    );
    this.autonomyKey = JSON.stringify(debugAutonomy(updated.policy));
    this.emit();
    const snapshot = this.snapshot();
    if (enabled) this.repairAutomatically();
    return snapshot;
  }

  /**
   * The repair loop for one case: check it may run, run the Heartbeat action that owns the fix,
   * read what Maintenance reported, check the case again, and record the attempt. Repairs are
   * queued so two never run at once.
   */
  private repair(caseId: string, trigger: DebugRepairAttempt["trigger"]): Promise<void> {
    const item = this.state.cases.find((entry) => entry.id === caseId);
    if (!item) return Promise.reject(new Error("Could not find that case. Refresh the Debugger."));
    if (this.repairing.has(caseId)) return this.repairs.then(() => {});
    const run = this.ports.runHeartbeatActions;
    if (!run) return Promise.reject(new Error("Could not reach Maintenance. Reload the page."));
    const ready = debugRepairAvailability(item, this.autonomy(), this.now());
    if (!ready.available) return Promise.reject(new Error(ready.reason));
    this.repairing.add(caseId);
    this.emit();
    const attempt = this.repairs.then(() => this.runRepair(caseId, ready.repairId, trigger, run));
    this.repairs = attempt.catch(() => {});
    return attempt.finally(() => {
      this.repairing.delete(caseId);
      this.emit();
    });
  }

  private async runRepair(
    caseId: string,
    repairId: DebugRepairAttempt["repairId"],
    trigger: DebugRepairAttempt["trigger"],
    run: NonNullable<DebuggerPorts["runHeartbeatActions"]>,
  ): Promise<void> {
    const definition = DEBUG_REPAIRS[repairId];
    const startedAt = this.now().toISOString();
    let outcome: DebugRepairAttempt["outcome"];
    let summary: string;
    try {
      const heartbeat = await run([definition.actionId]);
      const action = heartbeat.lastCompletedRun?.actions.find(
        (entry) => entry.actionId === definition.actionId,
      );
      await this.observeHeartbeat(heartbeat);
      const item = this.state.cases.find((entry) => entry.id === caseId);
      if (item?.state === "open") await this.verify(item);
      const after = this.state.cases.find((entry) => entry.id === caseId);
      if (action?.status === "skipped") {
        outcome = "refused";
        summary = action.summary || "Maintenance skipped this repair.";
      } else if (after && after.state !== "open") {
        outcome = "resolved";
        summary = `${definition.label}: the problem cleared.`;
      } else {
        outcome = "unresolved";
        summary = `${definition.label}: the problem is still there.`;
      }
    } catch (error) {
      outcome = "failed";
      summary = `${definition.label} failed: ${diagnosticMessage(error, 200)}`;
    }
    this.state = recordDebugRepair(this.state, caseId, {
      repairId,
      trigger,
      startedAt,
      endedAt: this.now().toISOString(),
      outcome,
      summary: summary.slice(0, 300),
    });
    await this.persist();
    this.emit();
  }

  /** After a repair, re-run the Health Check row a case came from; Heartbeat cases need none. */
  private async verify(item: DebugCase): Promise<void> {
    const latest = item.symptoms[0];
    if (latest?.source !== "health-check") return;
    const health = await this.ports.runHealthCheck({
      kind: "check",
      checkId: latest.checkId,
      ...(item.subject.id ? { targetId: item.subject.id } : {}),
    });
    await this.apply(healthObservations(health));
  }

  /** Diagnose everything: every passive Health Check probe, read into cases. */
  private diagnose(): Promise<DebugSnapshot> {
    if (this.diagnosing) return this.diagnosing;
    if (this.stopped) throw new Error("Could not diagnose while Code60 is stopping.");
    const flight = (async () => {
      try {
        const health = await this.ports.runHealthCheck({ kind: "all", includeActive: false });
        await this.apply(healthObservations(health));
        this.lastDiagnosedAt = this.now().toISOString();
      } finally {
        this.diagnosing = null;
        this.emit();
      }
      return this.snapshot();
    })();
    this.diagnosing = flight;
    this.emit();
    return flight;
  }

  /** Check again: re-run the probe that reported the case's latest symptom. */
  private async recheck(caseId: string): Promise<DebugSnapshot> {
    const item = this.state.cases.find((entry) => entry.id === caseId);
    if (!item) throw new Error("Could not find that case. Refresh the Debugger.");
    if (item.state !== "open") return this.snapshot();
    const latest = item.symptoms[0];
    if (latest?.source === "health-check") {
      const health = await this.ports.runHealthCheck({
        kind: "check",
        checkId: latest.checkId,
        ...(item.subject.id ? { targetId: item.subject.id } : {}),
      });
      await this.apply(healthObservations(health));
    } else {
      await this.observeHeartbeat(await this.ports.inspectHeartbeat());
    }
    return this.snapshot();
  }

  /**
   * The Debug action on a Health Check row: re-checks that row and focuses its case. A row that
   * passes has nothing to debug, so no case is opened.
   */
  private async openFromHealthRow(
    checkId: HealthCheckId,
    targetId: string | undefined,
  ): Promise<DebugSnapshot> {
    const health = await this.ports.runHealthCheck({
      kind: "check",
      checkId,
      ...(targetId ? { targetId } : {}),
    });
    const signature = healthRowSignature(checkId, targetId);
    const ids = await this.apply(healthObservations(health), signature);
    const focusCaseId = ids.get(signature);
    return focusCaseId ? { ...this.snapshot(), focusCaseId } : this.snapshot();
  }
}
