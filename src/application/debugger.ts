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
  type IncidentBrief,
  type IncidentEvent,
  type IncidentTool,
  type IncidentToolResult,
  parseDebugState,
  parseIncidentArgs,
  withDebugAutonomy,
} from "../bridge/index.js";
import type { Reachability } from "../core/index.js";
import {
  applyDebugObservations,
  askPerson,
  closeDebugCase,
  type DebugObservations,
  debugMetrics,
  deferPersonRecheck,
  dueLadderSteps,
  type EventsSettled,
  eventObservations,
  formatRelayBrief,
  handToRelay,
  healthObservations,
  healthRowSignature,
  heartbeatObservations,
  incidentBrief,
  type LadderContext,
  nextLadderWake,
  recordDebugRepair,
  recordRelayBrief,
  relayStepReach,
  relayTurnsLeft,
  superviseCases,
} from "../debugger/index.js";
import {
  code60Paths,
  diagnosticMessage,
  fileCode,
  privateDirectory,
  readPrivateJson,
  writePrivateJson,
} from "../platform/index.js";

type DebugRepairId = DebugRepairAttempt["repairId"];
type DebugSubject = DebugCase["subject"];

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
  /**
   * Starts failed work again for a repair that has no Heartbeat action: one scheduled job, or one
   * Factory spec queued again. Resolves with the reason when the owner of the work refused it
   * (nothing changed), and rejects when the work could not be started.
   */
  runDirectRepair?(repairId: DebugRepairId, subject: DebugSubject): Promise<string | undefined>;
  /** The live Heartbeat policy, which holds the autonomy switches. */
  heartbeatPolicy?(): HeartbeatPolicy;
  updateHeartbeatPolicy?(policy: HeartbeatPolicy): Promise<HeartbeatSnapshot>;
  /**
   * Rung 3: the built-in Relay. `brief` posts the brief on `caseIds` to Relay's mailbox
   * (`relay.brief`) and resolves true once it is posted, false when Relay could not take one.
   * The mailbox re-checks the cases with `briefCaseOpen` just before the turn, dropping a stale
   * brief, and counts a delivered one with `briefCounted` (effect `debug.briefCounted`).
   */
  relay?: {
    ready(): boolean;
    /** Whether Relay is connected and only busy, so a brief can wait for its next free turn. */
    busy?(): boolean;
    brief(text: string, caseIds: readonly string[]): Promise<boolean>;
  };
  /**
   * Asks the reporter behind an event origin (the scheduler, the run list, one workflow) what it
   * has now, so a pushed failure can be checked again. Undefined when the origin is unknown.
   */
  readEvents?(
    origin: string,
  ): Promise<{ events: readonly IncidentEvent[]; settled: EventsSettled } | undefined>;
  /**
   * The Factory specs whose owner chain has ended at the person: the waiting question or Needs
   * attention stop passed its Work Owner's step and Relay's (REQ-5.2).
   */
  ownerChainEnded?(): ReadonlySet<string>;
  /** Runs `task` once after `delayMs` and returns a cancel function. Defaults to an unref'd timer. */
  schedule?(task: () => void, delayMs: number): () => void;
}

const defaultSchedule = (task: () => void, delayMs: number) => {
  const timer = setTimeout(task, delayMs);
  timer.unref();
  return () => clearTimeout(timer);
};

const emptyState = (): DebugPersistedState => ({
  format: DEBUG_STATE_FORMAT,
  revision: 0,
  lastHeartbeatRunId: null,
  relayEscalation: false,
  workflowQuestions: true,
  relayBriefs: [],
  cases: [],
});

/**
 * The Supervisor. Keeps the case list in
 * `$XDG_STATE_HOME/code60/debugger`, folds in what Health Check, Heartbeat and the failure
 * sources report, and walks every open case up one ladder: a catalog repair within its budget,
 * then an optional brief to Relay, then one question for a person. A repair runs the one Heartbeat action
 * that owns the fix and checks the case again; the Supervisor changes nothing else itself.
 * Repairs run one at a time, and only where autonomy allows.
 */
export class DebuggerService {
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly statePath: string;
  private state: DebugPersistedState = emptyState();
  private diskState: unknown;
  /** Whether the saved state has been read, so the Relay budget it holds is known. */
  private stateRead = false;
  private loading: Promise<void> | undefined;
  private saving: Promise<void> = Promise.resolve();
  private storageWarning: string | null = null;
  private diagnosing: Promise<DebugSnapshot> | null = null;
  private lastDiagnosedAt: string | null = null;
  private stopped = false;
  private repairs: Promise<unknown> = Promise.resolve();
  private readonly repairing = new Set<string>();
  private autonomyKey = "";
  private ladder: Promise<void> = Promise.resolve();
  private cancelWake: (() => void) | undefined;
  /** Whether Relay was ready at the last `relayChanged`, to see it become ready. */
  private lastRelayReady = false;
  private readonly schedule: NonNullable<DebuggerPorts["schedule"]>;
  private readonly listeners = new Set<(snapshot: DebugSnapshot) => void>();

  constructor(private readonly ports: DebuggerPorts) {
    this.now = ports.now ?? (() => new Date());
    this.newId = ports.newId ?? randomUUID;
    this.schedule = ports.schedule ?? defaultSchedule;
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
    await this.climb();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.cancelWake?.();
    this.cancelWake = undefined;
    await this.diagnosing?.catch(() => {});
    await this.ladder;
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
      this.state = parseDebugState(raw);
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
    this.stateRead = true;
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
      relayEscalation: this.state.relayEscalation,
      workflowQuestions: this.state.workflowQuestions,
      relayReady: this.relayReady(),
    });
  }

  private relayReady(): boolean {
    try {
      return this.ports.relay?.ready() === true;
    } catch {
      return false;
    }
  }

  private context(): LadderContext {
    // Read at most once per pass, and only when a spec's case could go to Relay.
    let ended: ReadonlySet<string> | undefined;
    const chainEnded = (): ReadonlySet<string> => {
      try {
        return this.ports.ownerChainEnded?.() ?? new Set();
      } catch {
        return new Set();
      }
    };
    return {
      now: this.now(),
      autonomy: this.autonomy(),
      relayReady: this.relayReady(),
      relayBusy: this.relayBusy(),
      ownerChainEnded: (subject) => {
        if (subject.kind !== "spec" || !subject.id) return false;
        ended ??= chainEnded();
        return ended.has(subject.id);
      },
    };
  }

  /**
   * Whether Relay can take a Factory spec's waiting question or stop as its step of the owner
   * chain (REQ-5.2), from the limits the ladder keeps for that spec's case: see `relayStepReach`.
   * `busy`, so nothing moves, until the saved state is read and once the Supervisor has stopped.
   */
  relayReach(specId: string): Reachability {
    if (!this.stateRead || this.stopped) return "busy";
    const item = this.state.cases.find(
      (entry) =>
        entry.state === "open" && entry.subject.kind === "spec" && entry.subject.id === specId,
    );
    return relayStepReach(item, this.state, this.context());
  }

  /**
   * The Factory specs whose open case is with a person, so an item still at Relay's step of the
   * owner chain can be moved on: Relay asked the person, or one of its limits returned the case.
   */
  specsWithPerson(): string[] {
    return this.state.cases.flatMap((item) =>
      item.state === "open" &&
      item.owner === "person" &&
      item.subject.kind === "spec" &&
      item.subject.id
        ? [item.subject.id]
        : [],
    );
  }

  private relayBusy(): boolean {
    try {
      return this.ports.relay?.busy?.() === true;
    } catch {
      return false;
    }
  }

  /**
   * Call whenever Relay may have changed. When Relay just became ready and a case waits for a
   * brief, run a pass now instead of at the next minute, so the brief gets Relay's first free
   * turn. It still yields to people and workers there (SEC-1.3.9).
   */
  relayChanged(): void {
    const ready = this.relayReady();
    const freed = ready && !this.lastRelayReady;
    this.lastRelayReady = ready;
    if (!freed || this.stopped) return;
    if (
      this.state.cases.some((item) => item.state === "open" && item.next?.action === "brief_relay")
    )
      void this.climb().catch(() => {});
  }

  /** Re-places every case on the ladder and saves when anything moved. */
  private async settle(): Promise<void> {
    const result = superviseCases(this.state, this.context());
    if (!result.changed) return;
    this.state = result.state;
    await this.persist();
    this.emit();
  }

  /**
   * One pass up the ladder: place every case, perform the steps that are due, place again, and
   * set the timer for the next step. Passes are queued, so two never overlap.
   */
  climb(): Promise<void> {
    const pass = this.ladder.then(() => this.runLadder());
    this.ladder = pass.catch(() => {});
    return this.ladder;
  }

  private async runLadder(): Promise<void> {
    if (this.stopped) return;
    await this.load();
    await this.settle();
    for (const step of dueLadderSteps(this.state, this.context(), this.repairing)) {
      if (this.stopped) return;
      if (step.kind === "repair") {
        // Not awaited: a repair can take a while, and its end starts the next pass.
        void this.repair(step.caseId, "automatic").catch(() => {});
      } else if (step.kind === "brief") {
        await this.briefRelay(step.caseIds);
      } else {
        await this.recheckCase(step.caseId).catch(() => {});
        this.state = deferPersonRecheck(this.state, step.caseId, this.now());
        await this.persist();
      }
    }
    await this.settle();
    this.cancelWake?.();
    this.cancelWake = undefined;
    const wake = nextLadderWake(this.state, this.now());
    if (wake && !this.stopped) {
      const delay = Math.max(1_000, wake.getTime() - this.now().getTime());
      this.cancelWake = this.schedule(() => void this.climb(), delay);
    }
  }

  /**
   * The gate on turns a workflow's question starts in Relay or a Custom Assistant: open while
   * workflow questions are enabled and today's budget of system-started turns has one left, the same
   * budget the Supervisor's briefs spend. Closed until the saved state is read.
   */
  systemTurnsOpen(): boolean {
    return (
      this.stateRead &&
      !this.stopped &&
      this.state.workflowQuestions &&
      relayTurnsLeft(this.state, this.now()) > 0
    );
  }

  /** Counts one delivered workflow question's turn against today's budget. */
  async spendSystemTurn(): Promise<void> {
    await this.load();
    this.state = recordRelayBrief(this.state, [], this.now());
    await this.persist();
    this.emit();
  }

  /** Rung 3: one Relay turn for the cases Code60 could not repair. */
  private async briefRelay(caseIds: readonly string[]): Promise<void> {
    const relay = this.ports.relay;
    if (!relay) return;
    const autonomy = this.autonomy();
    const briefs = this.briefable(caseIds).map((item) => incidentBrief(item, autonomy, this.now()));
    if (!briefs.length) return;
    // Counted by the brief's effect once delivered (`briefCounted`); a dropped one is offered
    // again on a later pass.
    await relay
      .brief(
        formatRelayBrief(briefs),
        briefs.map((brief) => brief.id),
      )
      .catch(() => false);
  }

  /** Cases of a brief that are still open and still wait at Relay's brief step. */
  private briefable(caseIds: readonly string[]): DebugCase[] {
    return this.state.cases.filter(
      (item) =>
        item.state === "open" &&
        item.owner === "relay" &&
        item.next?.action === "brief_relay" &&
        caseIds.includes(item.id) &&
        (this.state.relayEscalation || (item.relay?.handedAt && item.relay.briefs === 0)),
    );
  }

  /**
   * Mail contains the full original batch. Drop it if any case is stale or no longer
   * authorized, so a manual handoff cannot release other reports from a waiting batch.
   */
  briefCaseOpen(caseIds: readonly string[]): boolean {
    return !this.stopped && caseIds.length > 0 && this.briefable(caseIds).length === caseIds.length;
  }

  /** The effect `debug.briefCounted`: a brief on these cases reached Relay. */
  async briefCounted(caseIds: readonly string[]): Promise<void> {
    if (this.stopped) return;
    await this.load();
    const counted = this.briefable(caseIds).map((item) => item.id);
    if (!counted.length) return;
    this.state = recordRelayBrief(this.state, counted, this.now());
    await this.persist();
    this.emit();
  }

  /** Detector: the failures one reporter currently has, and the ones it saw end. */
  async observeEvents(
    origin: string,
    events: readonly IncidentEvent[],
    settled: EventsSettled,
  ): Promise<void> {
    if (this.stopped) return;
    await this.apply(eventObservations(origin, events, settled));
    await this.climb();
  }

  /** Relay's tools (rung 3). Every result is a fixed outcome code and redacted briefs. */
  async tool(name: IncidentTool, args: unknown): Promise<IncidentToolResult> {
    await this.load();
    const brief = (id: string): { incident?: IncidentBrief } => {
      const item = this.state.cases.find((entry) => entry.id === id);
      return item ? { incident: incidentBrief(item, this.autonomy(), this.now()) } : {};
    };
    if (name === "code60_incident_list") {
      parseIncidentArgs(name, args);
      const autonomy = this.autonomy();
      return {
        outcome: "ok",
        incidents: this.state.cases
          .filter((item) => item.state === "open")
          .slice(0, 25)
          .map((item) => incidentBrief(item, autonomy, this.now())),
      };
    }
    const request = parseIncidentArgs(name, args);
    const item = this.state.cases.find((entry) => entry.id === request.id);
    if (!item) return { outcome: "not_found" };
    if (name === "code60_incident_get") return { outcome: "ok", ...brief(item.id) };
    if (item.state !== "open") return { outcome: "not_open", ...brief(item.id) };
    if (name === "code60_incident_ask") {
      const { question } = parseIncidentArgs(name, args);
      this.state = askPerson(this.state, item.id, diagnosticMessage(question, 300), this.now());
      await this.persist();
      this.emit();
      await this.climb();
      return { outcome: "asked", ...brief(item.id) };
    }
    if (name === "code60_incident_repair") {
      const ready = debugRepairAvailability(item, this.autonomy(), this.now());
      if (!ready.available || !this.runner(ready.repairId))
        return {
          outcome: "repair_unavailable",
          detail: ready.available ? "Maintenance is unavailable." : ready.reason,
          ...brief(item.id),
        };
      await this.repair(item.id, "relay");
      const tried = this.state.cases.find((entry) => entry.id === item.id);
      const last = tried?.attempts?.[0];
      if (tried?.state === "open" && last?.outcome === "started") {
        await this.climb();
        return { outcome: "retry_started", ...brief(item.id) };
      }
      // The owner of the work refused it: nothing changed, and Relay is told why.
      if (tried?.state === "open" && last?.outcome === "refused") {
        await this.climb();
        return { outcome: "repair_unavailable", detail: last.summary, ...brief(item.id) };
      }
    } else {
      await this.recheckCase(item.id);
    }
    await this.climb();
    const after = this.state.cases.find((entry) => entry.id === item.id);
    return {
      outcome: after && after.state !== "open" ? "resolved" : "still_failing",
      ...brief(item.id),
    };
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
    await this.climb();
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
    void this.climb();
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
        await this.climb();
        return this.snapshot();
      }
      case "escalate": {
        this.state = handToRelay(this.state, request.caseId, this.now());
        await this.persist();
        this.emit();
        await this.climb();
        return this.snapshot();
      }
      case "workflowQuestions":
      case "escalation": {
        this.state = {
          ...this.state,
          revision: this.state.revision + 1,
          [request.action === "escalation" ? "relayEscalation" : "workflowQuestions"]:
            request.enabled,
        };
        await this.persist();
        this.emit();
        await this.climb();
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
    await this.climb();
    return this.snapshot();
  }

  /** What runs a repair: Maintenance for its own actions, the host for work started again. */
  private runner(repairId: DebugRepairId): ((subject: DebugSubject) => Promise<string>) | null {
    const { actionId } = DEBUG_REPAIRS[repairId];
    const heartbeat = this.ports.runHeartbeatActions;
    const direct = this.ports.runDirectRepair;
    if (!actionId)
      return direct
        ? (subject) =>
            direct(repairId, subject).then((refused) =>
              refused ? `skipped:${refused}` : "started",
            )
        : null;
    if (!heartbeat) return null;
    return async () => {
      const snapshot = await heartbeat([actionId]);
      const action = snapshot.lastCompletedRun?.actions.find(
        (entry) => entry.actionId === actionId,
      );
      await this.observeHeartbeat(snapshot);
      return action?.status === "skipped"
        ? `skipped:${action.summary || "Maintenance skipped this repair."}`
        : "ran";
    };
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
    if (this.stopped) return Promise.reject(new Error("Code60 is stopping."));
    const ready = debugRepairAvailability(item, this.autonomy(), this.now());
    if (!ready.available) return Promise.reject(new Error(ready.reason));
    const run = this.runner(ready.repairId);
    if (!run) return Promise.reject(new Error("Could not reach Maintenance. Reload the page."));
    // Work is started again only at Relay's step or by a person, never by the Supervisor itself.
    if (trigger === "automatic" && DEBUG_REPAIRS[ready.repairId].rung === "relay")
      return Promise.reject(new Error("This repair waits for Relay."));
    this.repairing.add(caseId);
    this.emit();
    const attempt = this.repairs.then(() => this.runRepair(caseId, ready.repairId, trigger, run));
    this.repairs = attempt.catch(() => {});
    return attempt.finally(() => {
      this.repairing.delete(caseId);
      this.emit();
      // The attempt moved the case: wait out its backoff, or hand it up a rung.
      if (trigger === "automatic") void this.climb();
    });
  }

  private async runRepair(
    caseId: string,
    repairId: DebugRepairAttempt["repairId"],
    trigger: DebugRepairAttempt["trigger"],
    run: (subject: DebugSubject) => Promise<string>,
  ): Promise<void> {
    const definition = DEBUG_REPAIRS[repairId];
    const startedAt = this.now().toISOString();
    let outcome: DebugRepairAttempt["outcome"];
    let summary: string;
    try {
      const before = this.state.cases.find((entry) => entry.id === caseId);
      const result = await run(before?.subject ?? { kind: "backend" });
      const item = this.state.cases.find((entry) => entry.id === caseId);
      if (item?.state === "open") await this.verify(item);
      const after = this.state.cases.find((entry) => entry.id === caseId);
      if (result.startsWith("skipped:")) {
        outcome = "refused";
        summary = result.slice("skipped:".length);
      } else if (after && after.state !== "open") {
        outcome = "resolved";
        summary = `${definition.label}: the problem cleared.`;
      } else if (result === "started") {
        outcome = "started";
        summary = `${definition.label}: started. The case clears if it succeeds.`;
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

  /**
   * After a repair, re-run the Health Check row a case came from, or ask the reporter of a pushed
   * failure what it has now; Heartbeat cases need neither.
   */
  private async verify(item: DebugCase): Promise<void> {
    const latest = item.symptoms[0];
    if (latest?.source === "event") return this.recheckCase(item.id);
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
        await this.climb();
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

  /** Check again, for a person: re-run the probe, then let the ladder react. */
  private async recheck(caseId: string): Promise<DebugSnapshot> {
    await this.recheckCase(caseId);
    await this.climb();
    return this.snapshot();
  }

  /**
   * Re-runs the probe that reported the case's latest symptom. A failure its reporter pushes
   * (a run, a job, a workflow) is checked by asking that reporter what it has now.
   */
  private async recheckCase(caseId: string): Promise<void> {
    const item = this.state.cases.find((entry) => entry.id === caseId);
    if (!item) throw new Error("Could not find that case. Refresh the Debugger.");
    if (item.state !== "open") return;
    const latest = item.symptoms[0];
    if (latest?.source === "event") {
      const report = await this.ports.readEvents?.(latest.origin);
      if (report) await this.apply(eventObservations(latest.origin, report.events, report.settled));
      return;
    }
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
    await this.climb();
    const focusCaseId = ids.get(signature);
    return focusCaseId ? { ...this.snapshot(), focusCaseId } : this.snapshot();
  }
}
