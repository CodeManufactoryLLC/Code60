import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  type AgentSession,
  type AgentSpec,
  AgentStartError,
  type Agents,
  type PermissionRequest,
  type StopReason,
} from "../agents/index.js";
import {
  renderGlobalRules,
  renderResumeNotice,
  renderWorkflowTurn,
  WORKFLOW_VERDICT_REPAIR,
  type WorkflowEvent,
  type WorkflowSnapshot,
} from "../contracts/index.js";
import type { Git } from "../git/index.js";
import { PRIVATE_DIRECTORY_MODE, PRIVATE_FILE_MODE } from "../platform/index.js";
import {
  ActiveClock,
  type ActiveDeadline,
  activeDeadline,
  bindBaseline,
  type Clock,
  checkoutLocks,
  closeSession,
  createEventStream,
  createPermissionGate,
  createWorktree,
  type EventStream,
  onSessionClose,
  openSession,
  type PauseAt,
  type PermissionGate,
  pausedAfterRestart,
  prepareWorkspace,
  promptTurn,
  reopenSession,
  suspendSession,
  systemClock,
} from "./kernel/index.js";
import type { RunEventBody } from "./record-schemas.js";
import { createRecordStore, privateRecordFs, type RecordStore } from "./records.js";
import type { SessionResourceFactory } from "./session-resources.js";
import type { RunEvent, RunRecord, RunStatus } from "./types.js";
import {
  type LegacyWorkflow,
  legacyWorkflowDatabase,
  readLegacyWorkflows,
  retireLegacyWorkflowDatabase,
} from "./workflow-import.js";
import {
  resolveWorkflowRepository,
  snapshotWorkflowTree,
  workflowChangedFiles,
  writeWorkflowPatch,
} from "./workflow-repository.js";

z.config({ jitless: true });

export class WorkflowProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowProviderError";
  }
}

const text = z.string().trim().min(1).max(65_536);
const providerSchema = z.string().trim().min(1).max(128);
const taskSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  instructions: text,
  verify: text,
  checks: z.array(text).max(30).optional(),
});
const planSchema = z.strictObject({
  repository: text,
  provider: providerSchema,
  tasks: z.array(taskSchema).min(1).max(100),
  confirmed: z.literal(true),
  idempotencyKey: z.string().min(1).max(256),
  repairs: z.number().int().min(0).max(30).default(2),
  retries: z.number().int().min(0).max(30).default(2),
  autoApprove: z.boolean().default(true),
  /** Minutes one worker or verifier turn may run; 0 means no limit. */
  turnTimeoutMinutes: z.number().int().min(0).max(1_440).default(0),
  /** Minutes of active running time for the whole workflow; 0 means no limit. */
  workflowTimeoutMinutes: z.number().int().min(0).max(10_080).default(0),
  /**
   * Where the agents work (K7): `direct` in the repository itself, or `worktree` in a worktree
   * the engine creates for this workflow. Workflows saved before this choice existed are direct.
   */
  workspace: z.enum(["direct", "worktree"]).default("direct"),
});
type WorkflowEnginePlan = z.output<typeof planSchema>;
export type WorkflowEnginePlanInput = z.input<typeof planSchema>;

const checkEvidenceSchema = z.object({
  command: text,
  passed: z.boolean(),
  evidence: text,
});
const workerReplySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("result"), summary: text }),
  z.object({ kind: z.literal("question"), question: text }),
]);
const verifierReplySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("verdict"),
    decision: z.enum(["accept", "reject"]),
    reason: text,
    checks: z.array(checkEvidenceSchema).optional(),
  }),
  z.object({ kind: z.literal("question"), question: text }),
]);

type Status = WorkflowSnapshot["status"];
type TaskState = WorkflowSnapshot["tasks"][number]["state"];
type Accepted = WorkflowSnapshot["accepted"][number];
type Question = NonNullable<WorkflowSnapshot["decision"]>;
type Role = "worker" | "verifier";

/** What a resumed agent is told about the pause; rendered once a session is open again. */
interface ResumeFacts {
  pausedAt: string;
  turnCutShort: boolean;
  changed?: string[];
  changedCount?: number;
}

/**
 * The workflow fields of a parent run record (KB-ARCH-013 section 2.3). The kernel stores them
 * and never reads them. Sessions, time and the pause live in the record's own fields.
 */
const storedSchema = z.object({
  plan: planSchema,
  initialPlan: planSchema.optional(),
  planRevision: z.number().int().optional(),
  baseline: z.string(),
  index: z.number().int().min(0),
  status: z.enum([
    "running",
    "needs_input",
    "pausing",
    "paused",
    "completed",
    "failed",
    "cancelled",
  ]),
  phase: z.enum(["worker", "verifier"]),
  accepted: z.array(z.unknown()),
  generation: z.number().int().min(0),
  repairsUsed: z.number().int().min(0),
  worker: z.string().optional(),
  verifier: z.string().optional(),
  childRuns: z
    .object({ worker: z.string().optional(), verifier: z.string().optional() })
    .optional(),
  candidate: z.object({ summary: z.string(), revision: z.string() }).optional(),
  feedback: z.string(),
  messages: z.array(z.string()),
  question: z
    .object({
      id: z.string(),
      text: z.string(),
      options: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
    })
    .optional(),
  questionKind: z.enum(["scope", "permission"]).optional(),
  guidance: z.array(z.string()),
  formatErrors: z.number().int().min(0),
  lastAnswer: z.object({ id: z.string(), answer: z.string() }).optional(),
  failure: z.string().optional(),
  attempts: z.array(z.string()),
  pauseAt: z.enum(["turnEnd", "now"]).optional(),
  resumed: z
    .object({
      pausedAt: z.string(),
      turnCutShort: z.boolean(),
      changed: z.array(z.string()).optional(),
      changedCount: z.number().int().optional(),
    })
    .optional(),
  /** Sequence number of the workflow's last event when the record was written. */
  cursor: z.number().int().min(0).default(0),
});

interface StoredRun {
  id: string;
  plan: WorkflowEnginePlan;
  initialPlan?: WorkflowEnginePlan;
  planRevision?: number;
  baseline: string;
  index: number;
  status: Status;
  phase: Role;
  accepted: Accepted[];
  generation: number;
  repairsUsed: number;
  /** ACP session IDs of the current worker and verifier. */
  worker?: string;
  verifier?: string;
  /** Child run records of the current worker and verifier. */
  childRuns?: { worker?: string; verifier?: string };
  candidate?: { summary: string; revision: string };
  feedback: string;
  messages: string[];
  question?: Question;
  questionKind?: "scope" | "permission";
  guidance: string[];
  formatErrors: number;
  lastAnswer?: { id: string; answer: string };
  failure?: string;
  attempts: string[];
  /** A pause was requested and has not completed. */
  pauseAt?: PauseAt;
  resumed?: ResumeFacts;
  cursor: number;
  // The fields below are saved as the run record's own fields.
  /** The directory the agents work in: the repository, or this workflow's worktree. */
  checkout: string;
  base?: string;
  branch?: string;
  startedAt: string;
  endedAt?: string;
  turns: number;
  children: string[];
  pause?: NonNullable<RunRecord["pause"]>;
  /** Milliseconds spent running, excluding pauses and waits for operator input. */
  activeMs?: number;
}

interface ActiveTurn {
  controller: AbortController;
  deadline: ActiveDeadline | undefined;
}

export interface WorkflowEngineOptions {
  /** Milliseconds per configured minute; tests shorten it. */
  minuteMs?: number;
  /** The user's saved global rules, sent at the start of each worker and verifier turn. */
  globalRules?: () => string;
  clock?: Clock;
  /** The run-record store; defaults to private files under `<stateDir>/runs`. */
  store?: RecordStore;
  /** Needed only by workflows that choose the `worktree` workspace. */
  git?: Pick<Git, "resolveCommit" | "addWorktree">;
  /** Requests allowed without asking even when the plan does not auto-approve. */
  allowPermission?: (request: PermissionRequest) => boolean;
  /** Receives problems that must not go unnoticed, such as a failed import or save. */
  warn?: (message: string) => void;
}

interface ManagedSession {
  session: AgentSession;
  child: ChildRun;
  gate: PermissionGate;
  output: string;
  messageId: string | null | undefined;
  sawToolCall: boolean;
  /** A turn is running in this session. */
  busy: boolean;
}

interface RunSessions {
  worker?: ManagedSession;
  verifier?: ManagedSession;
}

/** The permission ask a workflow is showing as its decision. */
interface PendingAsk {
  id: string;
  gate: PermissionGate;
  /** The answer that allows. */
  allow: string;
}

interface Ledger {
  stream: EventStream<RunEvent>;
  /** The workflow's events, kept while it is not over so polling does not re-read the file. */
  events?: WorkflowEvent[];
  loading?: Promise<WorkflowEvent[]>;
  buffer: WorkflowEvent[];
}

/** How a session's child run ends when its session is closed. */
type ChildEnd = "finished" | "failed" | "cancelled" | "paused" | "interrupted";

export type WorkflowProviderResolver = (providerId: string, cwd: string) => AgentSpec;

const RUN_STATUS: Record<Status, RunStatus> = {
  running: "running",
  needs_input: "waiting",
  pausing: "running",
  paused: "paused",
  completed: "finished",
  failed: "failed",
  cancelled: "cancelled",
};
const CHILD_OVER: ReadonlySet<RunStatus> = new Set([
  "finished",
  "failed",
  "cancelled",
  "timed_out",
  "interrupted",
]);
/** Wall-time limit for an agent to start when the plan sets no turn limit. */
const SESSION_START_MS = 10 * 60_000;
const RESUME_FILES_LIMIT = 50;
const INSPECT_FIRST =
  "Inspect existing work and the outcome of consequential actions before repeating them. Ask if their outcome cannot be determined.";

const minutes = (count: number) => `${count} minute${count === 1 ? "" : "s"}`;

const isTerminal = (status: Status): boolean =>
  status === "completed" || status === "failed" || status === "cancelled";

const diagnostic = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const jsonCopy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function extractTrailingJsonObject(raw: string): string | undefined {
  if (!raw.endsWith("}")) return undefined;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;
  let lastStart = -1;
  let lastEnd = -1;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start !== -1) {
          lastStart = start;
          lastEnd = i;
          start = -1;
        }
      }
    }
  }
  if (lastStart !== -1 && lastEnd === raw.length - 1) {
    return raw.slice(lastStart, lastEnd + 1);
  }
  return undefined;
}

export function parseWorkflowAgentJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    /* fall through */
  }
  const stripped = trimmed.replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
  if (stripped !== trimmed) {
    try {
      return JSON.parse(stripped);
    } catch {
      /* fall through */
    }
  }
  const lines = stripped
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const last = lines.at(-1);
  if (last) {
    try {
      return JSON.parse(last);
    } catch {
      /* fall through */
    }
  }
  const fences = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/g)];
  for (let i = fences.length - 1; i >= 0; i--) {
    const block = fences[i]?.[1]?.trim();
    if (!block) continue;
    try {
      return JSON.parse(block);
    } catch {
      /* fall through */
    }
  }
  const trailing = extractTrailingJsonObject(trimmed);
  if (trailing) {
    try {
      return JSON.parse(trailing);
    } catch {
      /* fall through */
    }
  }
  return undefined;
}

const gitUnavailableMessage = "Worktree workflows need Git, which this engine was not given.";
const gitUnavailable = async (): Promise<never> => {
  throw new Error(gitUnavailableMessage);
};

function taskState(run: StoredRun, status: Status, index: number): TaskState {
  if (index < run.index) return "accepted";
  if (index > run.index) return "pending";
  switch (status) {
    case "running":
      if (run.phase === "verifier") return "verifying";
      return run.repairsUsed > 0 ? "repairing" : "implementing";
    case "completed":
      return "accepted";
    default:
      return status;
  }
}

interface ChildPorts {
  store: RecordStore;
  clock: Clock;
  /** Registers a write so `close` can wait for it. */
  pending<T>(work: Promise<T>): Promise<T>;
  warn(message: string): void;
}

/** One worker or verifier session of a workflow, as a child run record with its own ledger. */
class ChildRun {
  private readonly stream: EventStream<RunEvent>;

  constructor(
    readonly record: RunRecord,
    private readonly ports: ChildPorts,
    lastSeq = 0,
  ) {
    this.stream = createEventStream<RunEvent>({
      clock: ports.clock,
      lastSeq,
      append: (event) => ports.pending(ports.store.appendEvent(event)),
      deliver: () => {},
      appendFailed: (error) =>
        ports.warn(`could not write events for run ${record.id}: ${diagnostic(error)}`),
    });
  }

  get over(): boolean {
    return CHILD_OVER.has(this.record.status);
  }

  emit(body: RunEventBody): void {
    this.stream.emit(
      (seq) =>
        ({
          runId: this.record.id,
          at: this.ports.clock.now().toISOString(),
          seq,
          ...body,
        }) as RunEvent,
    );
  }

  set(status: RunStatus, reason?: string): void {
    const { record } = this;
    if (record.status === status || this.over) return;
    record.status = status;
    if (reason !== undefined) record.reason = reason;
    if (CHILD_OVER.has(status)) record.endedAt = this.ports.clock.now().toISOString();
    this.emit({ type: "status", status, ...(reason === undefined ? {} : { reason }) });
    this.save();
  }

  save(): void {
    const { ports, record } = this;
    void ports
      .pending(ports.store.save(structuredClone(record)))
      .catch((error) => ports.warn(`could not save run ${record.id}: ${diagnostic(error)}`));
  }
}

/**
 * The deterministic workflow layer on the execution kernel (KB-ARCH-013 section 2.3). A workflow
 * is a parent run record; each worker and verifier session is a child run linked to it. Sessions,
 * turns, permission asks, active time, the workspace, pause and resume, and the ledger are the
 * kernel's. Plans, verification, retries and repair are decided here.
 */
export class WorkflowEngine {
  /** Resolves once saved workflows are loaded; rejects when the store could not be read. */
  readonly ready: Promise<void>;
  /** Set when workflows saved by an earlier version could not all be imported. */
  importFailure: string | undefined;
  private readonly store: RecordStore;
  private readonly clockPort: Clock;
  private readonly runs = new Map<string, StoredRun>();
  private readonly keys = new Map<string, string>();
  private readonly starting = new Map<string, Promise<WorkflowSnapshot>>();
  /** Repositories a direct workflow is being started in. */
  private readonly claims = new Set<string>();
  private readonly pumps = new Map<string, Promise<void>>();
  private readonly driving = new Set<string>();
  private readonly sessions = new Map<string, RunSessions>();
  private readonly children = new Map<string, ChildRun>();
  private readonly asks = new Map<string, PendingAsk>();
  private readonly disposals = new Map<string, Promise<void>>();
  private readonly pauses = new Map<string, Promise<WorkflowSnapshot>>();
  private readonly settling = new Set<string>();
  private readonly listeners = new Set<(snapshot: WorkflowSnapshot) => void>();
  private readonly shutdown = new AbortController();
  private readonly clocks = new Map<string, ActiveClock>();
  private readonly budgets = new Map<string, ActiveDeadline>();
  private readonly turns = new Map<string, ActiveTurn>();
  private readonly ledgers = new Map<string, Ledger>();
  private readonly notifying = new Set<RunEvent>();
  private readonly writes = new Set<Promise<unknown>>();
  private readonly minuteMs: number;
  private readonly globalRules: (() => string) | undefined;
  private readonly git: WorkflowEngineOptions["git"];
  private readonly allowPermission: (request: PermissionRequest) => boolean;
  private readonly warn: (message: string) => void;
  private readonly childPorts: ChildPorts;
  private closing = false;

  constructor(
    readonly stateDir: string,
    private readonly agents: Agents,
    private readonly resolveProvider: WorkflowProviderResolver,
    private readonly sessionResources?: (
      repository: string,
      role: Role,
    ) => SessionResourceFactory | undefined,
    options: WorkflowEngineOptions = {},
  ) {
    this.minuteMs = options.minuteMs ?? 60_000;
    this.globalRules = options.globalRules;
    this.clockPort = options.clock ?? systemClock;
    this.git = options.git;
    this.allowPermission = options.allowPermission ?? (() => false);
    const warn = options.warn;
    this.warn = (message) => {
      try {
        warn?.(message);
      } catch {
        /* Reporting must never disrupt workflow execution. */
      }
    };
    mkdirSync(stateDir, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
    this.store = options.store ?? createRecordStore(privateRecordFs(), join(stateDir, "runs"));
    this.childPorts = {
      store: this.store,
      clock: this.clockPort,
      pending: (work) => this.pending(work),
      warn: this.warn,
    };
    this.ready = this.load();
    this.ready.catch(() => {});
  }

  private now(): string {
    return this.clockPort.now().toISOString();
  }

  private runDir(r: StoredRun): string {
    return join(this.stateDir, r.id);
  }

  // ----- Loading and the one-time import -----

  private async load(): Promise<void> {
    await this.importLegacy();
    const records = await this.store.list();
    for (const record of records) {
      if (record.parent !== undefined || record.workflow === undefined) continue;
      const r = this.fromRecord(record);
      if (!r) {
        this.warn(`workflow ${record.id} could not be read and was left as it is`);
        continue;
      }
      this.runs.set(r.id, r);
      this.keys.set((r.initialPlan ?? r.plan).idempotencyKey, r.id);
    }
    for (const r of this.runs.values()) {
      if (this.closing) return;
      if (isTerminal(r.status)) continue;
      // The ledger, not the record, says how far the events of an unfinished workflow go.
      const page = await this.store
        .eventsAfter(r.id, Number.MAX_SAFE_INTEGER)
        .catch(() => undefined);
      r.cursor = Math.max(r.cursor, page?.cursor ?? 0);
      if (this.closing) return;
      this.reconcile(r);
    }
    // A child left open by a process that is gone was interrupted; nothing else is known.
    for (const record of records) {
      if (record.parent === undefined || CHILD_OVER.has(record.status)) continue;
      const parent = this.runs.get(record.parent);
      const kept =
        record.status === "paused" &&
        parent?.status === "paused" &&
        Object.values(parent.childRuns ?? {}).includes(record.id);
      if (!kept)
        await this.endChild(
          record.id,
          "interrupted",
          "Code60 stopped while this session was open.",
        );
    }
  }

  /** Brings a workflow loaded after a restart back to a state that can continue. */
  private reconcile(r: StoredRun): void {
    if (r.status === "pausing" || r.pauseAt !== undefined) {
      // The owner died mid-pause: the workflow ends up paused, never interrupted.
      this.withdrawPermission(r);
      this.retireSessions(r);
      r.pause = { at: this.now(), ...pausedAfterRestart("running") };
      delete r.pauseAt;
      r.status = "paused";
      void this.save(r, "paused", { turnCutShort: true });
      return;
    }
    if (r.status === "paused") {
      this.withdrawPermission(r);
      return;
    }
    if (
      r.status === "needs_input" &&
      (r.questionKind === "permission" || Boolean(r.question?.options))
    ) {
      this.withdrawPermission(r);
      this.retireSessions(r);
      r.status = "running";
      r.feedback += `\nCode60 restarted while awaiting a session permission decision. ${INSPECT_FIRST}`;
      void this.save(r, "task_resumed", { task: r.plan.tasks[r.index]?.name ?? "" });
      this.wake(r);
      return;
    }
    if (r.worker || r.verifier) {
      this.retireSessions(r);
      r.feedback += `\nCode60 restarted. ${INSPECT_FIRST}`;
      void this.save(r, "task_resumed", { task: r.plan.tasks[r.index]?.name ?? "" });
    }
    this.wake(r);
  }

  /**
   * Imports `workflows.sqlite` once. Workflows already on run records are skipped, so a retry
   * after a failure is safe. On any failure the file is kept where it is and the failure is
   * reported; it is set aside only after every workflow in it was imported.
   */
  private async importLegacy(): Promise<void> {
    const path = legacyWorkflowDatabase(this.stateDir);
    if (path === undefined) return;
    try {
      const failed: string[] = [];
      for (const legacy of readLegacyWorkflows(path)) {
        const present = await this.store.read(legacy.id).then(
          () => true,
          () => false,
        );
        if (present) continue;
        try {
          await this.importOne(legacy);
        } catch (error) {
          failed.push(`${legacy.id}: ${diagnostic(error)}`);
        }
      }
      if (failed.length > 0)
        throw new Error(`${failed.length} could not be imported (${failed.join("; ")})`);
      retireLegacyWorkflowDatabase(this.stateDir);
    } catch (error) {
      this.importFailure = `Workflows saved by an earlier version of Code60 could not all be imported. The file ${path} was kept. ${diagnostic(error)}`;
      this.warn(this.importFailure);
    }
  }

  private async importOne(legacy: LegacyWorkflow): Promise<void> {
    const parsed = storedSchema.safeParse(legacy.body, { jitless: true });
    if (!parsed.success) throw new Error("its saved state is not readable");
    const body = legacy.body as { activeMs?: unknown };
    const first = legacy.events[0];
    const last = legacy.events.at(-1);
    const stored = parsed.data as unknown as StoredRun;
    const r: StoredRun = {
      ...stored,
      id: legacy.id,
      cursor: last?.sequence ?? 0,
      checkout: stored.plan.repository,
      startedAt: first?.time ?? this.now(),
      turns: legacy.events.filter((event) => event.kind === "turn_started").length,
      children: [],
      ...(isTerminal(stored.status) ? { endedAt: last?.time ?? this.now() } : {}),
      ...(typeof body.activeMs === "number" && body.activeMs > 0
        ? { activeMs: body.activeMs }
        : {}),
    };
    // Events of an import that was cut short are written again from the start.
    rmSync(join(this.store.dir, legacy.id, "events.jsonl"), { force: true });
    // The old sequence numbers are kept, so cursors saved by callers stay valid.
    await Promise.all(
      legacy.events.map((event) =>
        this.store.appendEvent({
          runId: legacy.id,
          at: event.time,
          seq: event.sequence,
          type: "workflow",
          kind: event.kind.slice(0, 64) || "event",
          detail: event.detail,
        }),
      ),
    );
    // The record is written last: a workflow with a record has all of its events.
    await this.store.save(this.toRecord(r));
  }

  private fromRecord(record: RunRecord): StoredRun | undefined {
    const parsed = storedSchema.safeParse(record.workflow, { jitless: true });
    if (!parsed.success) return undefined;
    return {
      ...(parsed.data as unknown as StoredRun),
      id: record.id,
      checkout: record.worktree,
      startedAt: record.startedAt,
      turns: record.turns,
      children: [...(record.children ?? [])],
      ...(record.base !== null && record.branch !== null
        ? { base: record.base, branch: record.branch }
        : {}),
      ...(record.endedAt === undefined ? {} : { endedAt: record.endedAt }),
      ...(record.pause === undefined ? {} : { pause: record.pause }),
      ...(record.activeMs === undefined ? {} : { activeMs: record.activeMs }),
    };
  }

  private toRecord(r: StoredRun): RunRecord {
    const {
      id,
      checkout,
      base,
      branch,
      startedAt,
      endedAt,
      turns,
      children,
      pause,
      activeMs,
      ...workflow
    } = r;
    const active = Math.round(activeMs ?? 0);
    const pausing = r.status === "pausing" ? "now" : r.pauseAt;
    return {
      id,
      agent: r.plan.provider,
      status: RUN_STATUS[r.status],
      firstPrompt: r.plan.tasks[0]?.name ?? "",
      turns,
      base: base !== undefined && branch !== undefined ? base : null,
      branch: base !== undefined && branch !== undefined ? branch : null,
      worktree: checkout,
      ownerPid: process.pid,
      startedAt,
      ...(endedAt === undefined ? {} : { endedAt }),
      ...(r.failure === undefined ? {} : { reason: r.failure }),
      ...(active > 0 ? { activeMs: active } : {}),
      ...(pausing === undefined || isTerminal(r.status) ? {} : { pausing }),
      ...(pause === undefined ? {} : { pause }),
      children: [...children],
      workflow: jsonCopy(workflow) as Record<string, unknown>,
    };
  }

  // ----- Ledger: records, events and subscribers -----

  /** Tracks a write until it settles, so `close` can wait for it. */
  private pending<T>(work: Promise<T>): Promise<T> {
    const shadow: Promise<unknown> = work
      .then(
        () => {},
        () => {},
      )
      .finally(() => this.writes.delete(shadow));
    this.writes.add(shadow);
    return work;
  }

  private async settled(): Promise<void> {
    while (this.writes.size > 0) await Promise.all([...this.writes]);
    await Promise.all([...this.ledgers.values()].map((ledger) => ledger.stream.drained()));
  }

  private ledger(r: StoredRun): Ledger {
    let ledger = this.ledgers.get(r.id);
    if (!ledger) {
      ledger = {
        buffer: [],
        stream: createEventStream<RunEvent>({
          clock: this.clockPort,
          lastSeq: r.cursor,
          append: (event) => this.pending(this.store.appendEvent(event)),
          // Subscribers hear of a step once it is in the ledger (section 2.6).
          deliver: (event) => {
            if (this.notifying.delete(event)) this.notifyListeners(r.id);
          },
          appendFailed: (error) =>
            this.warn(`could not write events for workflow ${r.id}: ${diagnostic(error)}`),
        }),
      };
      this.ledgers.set(r.id, ledger);
    }
    return ledger;
  }

  private event(r: StoredRun, kind: string, detail: object, notify = false): void {
    const ledger = this.ledger(r);
    const body = jsonCopy({ ...detail, planRevision: r.planRevision ?? 0 }) as Record<
      string,
      unknown
    >;
    const event = ledger.stream.emit((seq) => ({
      runId: r.id,
      at: this.now(),
      seq,
      type: "workflow",
      kind,
      detail: body,
    }));
    r.cursor = event.seq ?? r.cursor + 1;
    if (notify) this.notifying.add(event);
    const view: WorkflowEvent = { sequence: r.cursor, time: event.at, kind, detail: body };
    if (ledger.events) ledger.events.push(view);
    else if (ledger.loading) ledger.buffer.push(view);
  }

  /** Records one workflow step: the event, then the parent record. Resolves false if unsaved. */
  private save(r: StoredRun, kind: string, detail: object = {}): Promise<boolean> {
    const over = isTerminal(r.status);
    if (over) {
      r.endedAt ??= this.now();
      delete r.pauseAt;
    }
    this.track(r);
    this.event(r, kind, detail, true);
    if (over) {
      delete this.ledger(r).events;
      for (const id of Object.values(r.childRuns ?? {}))
        void this.endChild(id, "cancelled", "The workflow ended.");
    }
    return this.persist(r);
  }

  private persist(r: StoredRun): Promise<boolean> {
    return this.pending(this.store.save(this.toRecord(r))).then(
      () => true,
      (error) => {
        this.warn(`could not save workflow ${r.id}: ${diagnostic(error)}`);
        return false;
      },
    );
  }

  private async readEvents(id: string): Promise<WorkflowEvent[]> {
    const page = await this.store.eventsAfter(id, 0);
    return page.events.flatMap((event) =>
      event.type === "workflow" && event.seq !== undefined
        ? [{ sequence: event.seq, time: event.at, kind: event.kind, detail: event.detail }]
        : [],
    );
  }

  private liveEvents(r: StoredRun): Promise<WorkflowEvent[]> {
    const ledger = this.ledger(r);
    if (ledger.events) return Promise.resolve(ledger.events);
    ledger.loading ??= this.readEvents(r.id).then(
      (loaded) => {
        const last = loaded.at(-1)?.sequence ?? 0;
        const events = [...loaded, ...ledger.buffer.filter((event) => event.sequence > last)];
        ledger.buffer = [];
        delete ledger.loading;
        if (!isTerminal(r.status)) ledger.events = events;
        return events;
      },
      (error) => {
        ledger.buffer = [];
        delete ledger.loading;
        throw error;
      },
    );
    return ledger.loading;
  }

  onRunChange(listener: (snapshot: WorkflowSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyListeners(id: string): void {
    if (this.listeners.size === 0 || this.closing) return;
    let snapshot: WorkflowSnapshot;
    try {
      snapshot = this.status(id);
    } catch {
      return;
    }
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        /* Observer errors must never disrupt workflow execution. */
      }
    }
  }

  // ----- Active time and limits -----

  private clock(r: StoredRun): ActiveClock {
    let clock = this.clocks.get(r.id);
    if (!clock) {
      clock = new ActiveClock(this.clockPort, r.activeMs ?? 0);
      this.clocks.set(r.id, clock);
    }
    return clock;
  }

  /** Start or stop the run's clock to match its state, then re-arm its time limits. */
  private track(r: StoredRun): void {
    const clock = this.clock(r);
    clock.set(!this.closing && r.status === "running" && this.driving.has(r.id));
    r.activeMs = clock.elapsed;
    let budget = this.budgets.get(r.id);
    if (this.closing || isTerminal(r.status)) {
      budget?.clear();
      this.budgets.delete(r.id);
    } else {
      // The whole-workflow budget is this layer's own, measured on the kernel's active clock.
      const limit = r.plan.workflowTimeoutMinutes * this.minuteMs;
      if (!budget && limit > 0) {
        budget = activeDeadline(this.clockPort, clock, Math.max(0, limit - clock.elapsed), () =>
          this.budgetSpent(r),
        );
        this.budgets.set(r.id, budget);
      }
      budget?.sync();
    }
    this.turns.get(r.id)?.deadline?.sync();
  }

  private budgetSpent(r: StoredRun): void {
    this.budgets.delete(r.id);
    if (this.closing || r.status !== "running") return;
    this.failFatal(r, `Workflow time limit of ${minutes(r.plan.workflowTimeoutMinutes)} reached.`);
    void this.dispose(r, "failed").catch(() => {});
  }

  private getRun(id: string): StoredRun {
    const r = this.runs.get(id);
    if (!r) throw new Error("Unknown workflow.");
    return r;
  }

  // ----- Public operations -----

  async start(input: WorkflowEnginePlanInput): Promise<WorkflowSnapshot> {
    if (this.closing) throw new Error("Workflow engine is stopping.");
    const plan = planSchema.parse(input, { jitless: true });
    await this.ready;
    if (this.closing) throw new Error("Workflow engine is stopping.");
    const root = resolveWorkflowRepository(plan.repository);
    const normalizedPlan: WorkflowEnginePlan = { ...plan, repository: root };

    const prior = this.keys.get(plan.idempotencyKey);
    if (prior !== undefined) {
      const r = this.getRun(prior);
      const original = r.initialPlan ?? r.plan;
      if (!isDeepStrictEqual(jsonCopy(original), jsonCopy(normalizedPlan))) {
        throw new Error("This key belongs to a different workflow.");
      }
      return this.status(r.id);
    }
    const inFlight = this.starting.get(plan.idempotencyKey);
    if (inFlight) return inFlight;
    const work = this.begin(normalizedPlan).finally(() => {
      this.starting.delete(plan.idempotencyKey);
    });
    this.starting.set(plan.idempotencyKey, work);
    return work;
  }

  private async begin(plan: WorkflowEnginePlan): Promise<WorkflowSnapshot> {
    const root = plan.repository;
    const canonicalState = realpathSync(this.stateDir);
    if (canonicalState === root || canonicalState.startsWith(root + sep)) {
      throw new Error("Keep workflow state outside the target repository.");
    }
    if (
      plan.workspace === "direct" &&
      (this.claims.has(root) ||
        [...this.runs.values()].some(
          (r) => (!isTerminal(r.status) || this.settling.has(r.id)) && r.checkout === root,
        ))
    ) {
      throw new Error("A workflow is already active in this project.");
    }
    if (plan.workspace === "direct") this.claims.add(root);
    try {
      return await this.create(plan);
    } finally {
      this.claims.delete(root);
    }
  }

  private async create(plan: WorkflowEnginePlan): Promise<WorkflowSnapshot> {
    const root = plan.repository;

    // Validate provider availability before creating run state.
    this.resolveProvider(plan.provider, root);

    const id = randomUUID();
    const dir = join(this.stateDir, id);
    // K7 decides where the agents work; a worktree is created only when the plan chose one.
    const git = this.git;
    if (plan.workspace === "worktree" && !git) throw new Error(gitUnavailableMessage);
    const workspace = await prepareWorkspace(git ?? { resolveCommit: gitUnavailable }, {
      dir: root,
      repo: { topLevel: root },
      mode: plan.workspace,
    });
    let checkout = root;
    let isolated: { base: string; branch: string } | undefined;
    if (workspace.kind === "worktree") {
      if (!git) throw new Error(gitUnavailableMessage);
      mkdirSync(dir, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
      const path = join(dir, "worktree");
      isolated = { base: workspace.base, branch: `code60/workflow-${id.slice(0, 8)}` };
      await createWorktree(git, { repoDir: root, path, ...isolated }, this.shutdown.signal);
      checkout = realpathSync(path);
    }
    if (this.closing) throw new Error("Workflow engine is stopping.");
    const { baseline } = await bindBaseline({
      capture: async () => snapshotWorkflowTree(checkout, dir),
    });
    const r: StoredRun = {
      id,
      plan,
      planRevision: 0,
      baseline,
      index: 0,
      status: "running",
      phase: "worker",
      generation: 0,
      repairsUsed: 0,
      feedback: "",
      messages: [],
      guidance: [],
      formatErrors: 0,
      accepted: [],
      attempts: [],
      cursor: 0,
      checkout,
      ...(isolated ?? {}),
      startedAt: this.now(),
      turns: 0,
      children: [],
    };
    this.runs.set(id, r);
    this.keys.set(plan.idempotencyKey, id);
    const saved = await this.save(r, "started", {
      provider: plan.provider,
      workspace: plan.workspace,
    });
    if (!saved) {
      // Nothing durable exists, so the same key may start it again.
      this.runs.delete(id);
      this.keys.delete(plan.idempotencyKey);
      this.forget(id);
      throw new Error("The workflow could not be saved, so it was not started.");
    }
    this.wake(r);
    return this.status(id);
  }

  private forget(id: string): void {
    this.budgets.get(id)?.clear();
    this.budgets.delete(id);
    this.clocks.delete(id);
    this.ledgers.delete(id);
  }

  status(id: string): WorkflowSnapshot {
    const r = this.getRun(id);
    const over = isTerminal(r.status);
    const status: Status = r.pauseAt !== undefined && !over ? "pausing" : r.status;
    const lastAccepted = r.accepted.at(-1);
    return jsonCopy({
      runId: id,
      provider: r.plan.provider,
      planRevision: r.planRevision ?? 0,
      status,
      tasks: r.plan.tasks.map(({ name }, index) => ({
        index,
        name,
        state: taskState(r, status, index),
      })),
      activeTaskIndex: over ? null : r.index,
      eventCursor: r.cursor,
      ...(r.plan.tasks[r.index] ? { task: r.plan.tasks[r.index]?.name } : {}),
      ...(over ? {} : { phase: r.phase }),
      accepted: r.accepted,
      ...(r.question ? { decision: r.question } : {}),
      ...(r.failure ? { reason: r.failure } : {}),
      attempts: r.attempts,
      ...(r.status === "completed" && lastAccepted
        ? { result: lastAccepted.result, verdict: lastAccepted.verdict }
        : {}),
    });
  }

  /** Cursor read of the workflow's steps: up to 100 events after sequence number `after`. */
  async events(id: string, after: number): Promise<WorkflowEvent[]> {
    await this.ready;
    const r = this.getRun(id);
    const all = isTerminal(r.status) ? await this.readEvents(id) : await this.liveEvents(r);
    return jsonCopy(all.filter((event) => event.sequence > after).slice(0, 100));
  }

  diff(
    id: string,
    offset: number,
  ): { content: string; nextOffset: number | null; revision?: string } {
    const r = this.getRun(id);
    const rev = r.accepted.at(-1)?.revision;
    if (!rev) return { content: "", nextOffset: null };
    const patchPath = join(this.runDir(r), `${rev}.patch`);
    const fd = openSync(patchPath, "r");
    try {
      const size = fstatSync(fd).size;
      const buf = Buffer.alloc(Math.max(0, Math.min(size - offset, 65_536)));
      const n = readSync(fd, buf, 0, buf.length, offset);
      return {
        content: buf.subarray(0, n).toString("base64"),
        nextOffset: offset + n < size ? offset + n : null,
        revision: rev,
      };
    } finally {
      closeSync(fd);
    }
  }

  answer(id: string, questionId: string, answer: string): WorkflowSnapshot {
    const r = this.getRun(id);
    if (r.lastAnswer?.id === questionId && r.lastAnswer.answer === answer) {
      return this.status(id);
    }
    if (!["needs_input", "pausing", "paused"].includes(r.status) || r.question?.id !== questionId) {
      throw new Error("This decision is no longer pending.");
    }
    if (r.question.options && !r.question.options.some((opt) => opt.id === answer)) {
      throw new Error("Select one of the offered option IDs.");
    }
    const q = r.question;
    const ask = this.asks.get(id);
    const held = ask?.id === q.id ? ask : undefined;
    delete r.question;
    delete r.questionKind;
    r.lastAnswer = { id: questionId, answer };
    if (r.status === "needs_input") r.status = "running";
    if (!held) {
      r.guidance.push(`Decision: ${q.text}\nUser answer: ${answer}`);
    }
    void this.save(r, "answered", { question: q, answer });
    if (held) {
      this.asks.delete(id);
      // K3 answers the agent; the answer can only ever be allow or deny (SEC-2.2.1).
      held.gate.answer(held.id, answer === held.allow ? "allow" : "deny");
    }
    this.wake(r);
    return this.status(id);
  }

  message(id: string, message: string): WorkflowSnapshot {
    const r = this.getRun(id);
    if (isTerminal(r.status)) throw new Error("Workflow has ended.");
    r.messages.push(message);
    r.guidance.push(message);
    void this.save(r, "message", { message });
    return this.status(id);
  }

  /**
   * Pauses the workflow (section 2.8): `now` cancels the running turn, `turnEnd` lets it finish
   * first. Either way pending asks are withdrawn, the agents' process groups are stopped, the
   * session IDs are kept and the checkout writer lock is released.
   */
  pause(id: string, options: { at?: PauseAt } = {}): Promise<WorkflowSnapshot> {
    const at = options.at ?? "now";
    const r = this.getRun(id);
    if (this.closing) throw new Error("Workflow engine is stopping.");
    if (isTerminal(r.status)) throw new Error("Workflow has ended.");
    const prior = this.pauses.get(id);
    // `now` overrides an earlier `turnEnd`, never the other way round.
    if (prior && (at === "turnEnd" || r.status === "pausing")) return prior;
    if (r.status === "paused") return Promise.resolve(this.status(id));
    const turnCutShort = at === "now" && this.turns.has(id);
    if (at === "now" && r.status !== "pausing") {
      r.status = "pausing";
      r.pauseAt = "now";
      this.withdrawPermission(r);
      void this.save(r, "pause_requested", { at });
    } else if (at === "turnEnd" && r.pauseAt === undefined) {
      r.pauseAt = "turnEnd";
      void this.save(r, "pause_requested", { at });
    }
    const work: Promise<WorkflowSnapshot> = Promise.resolve()
      .then(async () => {
        if (at === "now") await this.dispose(r, "paused");
        await this.pumps.get(id);
        await this.enterPaused(r, turnCutShort);
        return this.status(id);
      })
      .finally(() => {
        if (this.pauses.get(id) === work) this.pauses.delete(id);
      });
    this.pauses.set(id, work);
    return work;
  }

  private async enterPaused(r: StoredRun, turnCutShort: boolean): Promise<void> {
    if (isTerminal(r.status) || r.status === "paused" || this.closing) return;
    if (r.status !== "pausing" && r.pauseAt === undefined) return;
    await this.dispose(r, "paused");
    const status = r.status as Status;
    if (isTerminal(status) || status === "paused") return;
    this.withdrawPermission(r);
    // A private snapshot of the workspace, so resume can say what changed meanwhile.
    let baseline: string | undefined;
    try {
      baseline = snapshotWorkflowTree(r.checkout, this.runDir(r));
    } catch {
      baseline = undefined;
    }
    r.pause = {
      at: this.now(),
      turnCutShort,
      ...(baseline === undefined ? {} : { baseline }),
    };
    delete r.pauseAt;
    r.status = "paused";
    await this.save(r, "paused", { turnCutShort });
  }

  /**
   * Resumes a paused workflow. No prompt is replayed: the next turn is a new one, and it tells
   * the agent that the run was paused, whether its last turn was cut short, and which files
   * changed meanwhile. The saved ACP session is restored when the provider supports it.
   */
  resume(id: string): WorkflowSnapshot {
    const r = this.getRun(id);
    if (this.closing) throw new Error("Workflow engine is stopping.");
    if (isTerminal(r.status)) throw new Error("Workflow has ended.");
    if (r.status === "pausing" || r.pauseAt !== undefined)
      throw new Error("Workflow is still pausing.");
    if (r.status !== "paused") return this.status(id);
    const pause = r.pause;
    let changed: string[] | undefined;
    if (pause?.baseline !== undefined) {
      try {
        const current = snapshotWorkflowTree(r.checkout, this.runDir(r));
        changed = workflowChangedFiles(r.checkout, this.runDir(r), pause.baseline, current);
      } catch {
        changed = undefined;
      }
    }
    r.resumed = {
      pausedAt: pause?.at ?? "an unknown time",
      turnCutShort: pause?.turnCutShort === true,
      ...(changed === undefined
        ? {}
        : { changed: changed.slice(0, RESUME_FILES_LIMIT), changedCount: changed.length }),
    };
    delete r.pause;
    r.status = r.question ? "needs_input" : "running";
    void this.save(r, "resumed");
    this.wake(r);
    return this.status(id);
  }

  async cancel(id: string): Promise<WorkflowSnapshot> {
    const r = this.getRun(id);
    if (!isTerminal(r.status)) {
      r.status = "cancelled";
      delete r.question;
      delete r.questionKind;
      void this.save(r, "cancelled");
    }
    if (r.status === "cancelled") {
      this.settling.add(id);
      try {
        await this.dispose(r, "cancelled");
        await this.pumps.get(id);
      } finally {
        this.settling.delete(id);
      }
    }
    return this.status(id);
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    this.listeners.clear();
    this.shutdown.abort();
    await this.ready.catch(() => {});
    for (const turn of this.turns.values()) turn.deadline?.clear();
    for (const r of this.runs.values()) this.track(r);
    await Promise.all(
      [...this.runs.values()].map((r) =>
        this.dispose(r, "cancelled", "Code60 stopped.").catch(() => {}),
      ),
    );
    await Promise.all([...this.starting.values()].map((p) => p.catch(() => {})));
    await Promise.all([...this.pumps.values()].map((p) => p.catch(() => {})));
    await Promise.all([...this.pauses.values()].map((p) => p.catch(() => {})));
    // Save the active time of unfinished workflows; their state is otherwise already saved.
    await Promise.all(
      [...this.runs.values()].filter((r) => !isTerminal(r.status)).map((r) => this.persist(r)),
    );
    await this.settled();
  }

  // ----- Sessions (K1), permission asks (K3) and child runs -----

  private withdrawPermission(r: StoredRun): void {
    if (r.questionKind === "permission" || r.question?.options) {
      delete r.question;
      delete r.questionKind;
    }
  }

  private retireSessions(r: StoredRun): void {
    delete r.worker;
    delete r.verifier;
    delete r.childRuns;
    delete r.resumed;
    delete r.candidate;
    r.phase = "worker";
    r.formatErrors = 0;
  }

  /** The child run with this ID: the live one, or the saved one read back from the ledger. */
  private async child(id: string): Promise<ChildRun | undefined> {
    const live = this.children.get(id);
    if (live) return live;
    try {
      const record = await this.store.read(id);
      const page = await this.store.eventsAfter(id, Number.MAX_SAFE_INTEGER).catch(() => undefined);
      return new ChildRun(record, this.childPorts, page?.cursor ?? 0);
    } catch {
      return undefined;
    }
  }

  private async endChild(id: string, end: ChildEnd, reason: string): Promise<void> {
    const child = await this.child(id);
    child?.set(end, reason);
    this.children.delete(id);
  }

  private async stopManaged(
    r: StoredRun,
    managed: ManagedSession | undefined,
    end: ChildEnd,
    reason?: string,
  ): Promise<void> {
    if (!managed) return;
    managed.gate.withdrawAll();
    await managed.session.cancel().catch(() => {});
    if (end === "paused") {
      await suspendSession({
        gate: managed.gate,
        active: this.clock(r),
        session: managed.session,
        graceMs: 1_500,
      });
    } else await closeSession(managed.session, 1_500);
    managed.child.set(end, reason);
    if (end !== "paused") this.children.delete(managed.child.record.id);
  }

  private dispose(r: StoredRun, end: ChildEnd = "finished", reason?: string): Promise<void> {
    const prior = this.disposals.get(r.id);
    if (prior) return prior;
    this.asks.delete(r.id);
    const active = this.sessions.get(r.id);
    this.sessions.delete(r.id);
    active?.worker?.gate.withdrawAll();
    active?.verifier?.gate.withdrawAll();
    const work = Promise.resolve()
      .then(async () => {
        if (!active) return;
        await Promise.all([
          this.stopManaged(r, active.worker, end, reason),
          this.stopManaged(r, active.verifier, end, reason),
        ]);
      })
      .catch((error) => {
        if (active) this.sessions.set(r.id, active);
        throw error;
      })
      .finally(() => {
        this.disposals.delete(r.id);
      });
    this.disposals.set(r.id, work);
    return work;
  }

  /** Runs the workflow while it holds its checkout's writer lock (K6). */
  private wake(r: StoredRun): void {
    if (this.closing || r.status !== "running" || this.pumps.has(r.id)) return;
    // A workflow that is pausing at the end of its turn starts nothing new.
    if (r.pauseAt !== undefined) return;
    const work = Promise.resolve()
      .then(async () => {
        const release = await checkoutLocks.acquire([r.checkout]);
        this.driving.add(r.id);
        try {
          this.track(r);
          await this.drive(r);
        } finally {
          this.driving.delete(r.id);
          release();
        }
      })
      .catch((error) => this.warn(`workflow ${r.id} stopped unexpectedly: ${diagnostic(error)}`))
      .finally(() => {
        this.pumps.delete(r.id);
        this.track(r);
        this.wake(r);
      });
    this.pumps.set(r.id, work);
    this.track(r);
  }

  private failFatal(r: StoredRun, reason: string): void {
    r.attempts.push(reason);
    this.retireSessions(r);
    delete r.question;
    delete r.questionKind;
    r.failure = reason;
    r.status = "failed";
    void this.save(r, "attempt_ended", {
      reason,
      next: r.status,
      retriesUsed: r.generation,
    });
  }

  private restart(r: StoredRun, reason: string): void {
    r.attempts.push(reason);
    this.retireSessions(r);
    r.repairsUsed = 0;
    delete r.question;
    delete r.questionKind;
    if (r.generation >= r.plan.retries) {
      r.failure = `${reason} Fresh-session retry limit reached.`;
      r.status = "failed";
    } else {
      r.generation++;
      r.feedback = `${reason} Inspect existing work before continuing.`;
      r.status = "running";
    }
    void this.save(r, "attempt_ended", {
      reason,
      next: r.status,
      retriesUsed: r.generation,
    });
  }

  private ask(r: StoredRun, question: Question, kind: "scope" | "permission" = "scope"): void {
    r.question = question;
    r.questionKind = kind;
    r.status = "needs_input";
    void this.save(r, "needs_input", question);
  }

  private async ensureSession(r: StoredRun, role: Role): Promise<ManagedSession> {
    let bucket = this.sessions.get(r.id);
    if (!bucket) {
      bucket = {};
      this.sessions.set(r.id, bucket);
    }
    const existing = bucket[role];
    if (existing && r[role] === existing.session.sessionId) return existing;
    if (existing) {
      delete bucket[role];
      await this.stopManaged(r, existing, "finished").catch(() => {});
    }

    const spec: AgentSpec = {
      ...this.resolveProvider(r.plan.provider, r.checkout),
      cwd: r.checkout,
      mcpServers: [],
      usage: {
        surface: "workflow",
        workflowId: r.id,
        projectId: createHash("sha256").update(r.plan.repository).digest("hex").slice(0, 16),
      },
    };
    const factory = this.sessionResources?.(r.checkout, role);
    const turnLimit = r.plan.turnTimeoutMinutes * this.minuteMs;
    const open = {
      clock: this.clockPort,
      startTimeoutMs: turnLimit > 0 ? turnLimit : SESSION_START_MS,
      signal: this.shutdown.signal,
      ...(factory
        ? {
            resources: {
              factory,
              runId: `${r.id}-${role}`,
              turnTimeoutMs: 30 * 60_000,
              controls: { idle: () => false, canRestore: () => false, reconnect: async () => {} },
            },
          }
        : {}),
    };
    // A session ID saved without a live session belongs to a paused workflow: restore it when
    // the provider can, so the agent keeps its context; otherwise a fresh session takes over.
    const savedSession = r[role];
    const savedChild = savedSession === undefined ? undefined : r.childRuns?.[role];
    let session: AgentSession;
    let restored = false;
    if (savedSession === undefined) session = await openSession(this.agents, spec, open);
    else
      ({ session, restored } = await reopenSession(this.agents, spec, {
        ...open,
        sessionId: savedSession,
      }));

    let child = restored && savedChild !== undefined ? await this.child(savedChild) : undefined;
    if (child?.over) child = undefined;
    if (!child) {
      if (savedChild !== undefined)
        await this.endChild(savedChild, "cancelled", "Its session could not be restored.");
      const task = r.plan.tasks[r.index];
      child = new ChildRun(
        {
          id: randomUUID(),
          agent: r.plan.provider,
          status: "idle",
          firstPrompt: task?.name ?? "",
          turns: 0,
          base: null,
          branch: null,
          worktree: r.checkout,
          ownerPid: process.pid,
          startedAt: this.now(),
          parent: r.id,
          role,
        },
        this.childPorts,
      );
      r.children.push(child.record.id);
    }
    const run = child;
    run.record.ownerPid = process.pid;
    run.record.agentPid = session.pid;
    run.record.acpSessionId = session.sessionId;
    this.children.set(run.record.id, run);

    const isOwned = () => this.sessions.get(r.id)?.[role] === managed;
    const mayDecide = () => r.status === "running" && !this.closing && isOwned();
    // K3 decides, holds and withdraws asks; the workflow only presents and records them.
    const gate = createPermissionGate({
      clock: this.clockPort,
      policies: [
        (request) => {
          if (!mayDecide()) return "deny";
          return r.plan.autoApprove || this.allowPermission(request) ? "allow" : "ask";
        },
      ],
      headless: false,
      newId: () => randomUUID(),
      accepting: mayDecide,
      notify: (pending) => {
        const options = pending.request.options ?? [];
        // Only once-only options are ever offered (SEC-2.2.1).
        const allowOnce = options.find((o) => o.kind === "allow_once");
        const rejectOnce = options.find((o) => o.kind === "reject_once");
        this.asks.set(r.id, {
          id: pending.id,
          gate,
          allow: allowOnce?.optionId ?? "allow",
        });
        run.set("waiting");
        this.ask(
          r,
          {
            id: pending.id,
            text: pending.request.title || "Choose an agent permission.",
            ...(allowOnce
              ? {
                  options: [
                    { id: allowOnce.optionId, name: allowOnce.name },
                    rejectOnce
                      ? { id: rejectOnce.optionId, name: rejectOnce.name }
                      : { id: "deny", name: "Deny" },
                  ],
                }
              : {}),
          },
          "permission",
        );
      },
      decided: (request, answer, by) => {
        if (!isOwned()) return;
        const options = request.options ?? [];
        const allowOnce = options.find((o) => o.kind === "allow_once");
        const rejectOnce = options.find((o) => o.kind === "reject_once");
        // Without an allow_once option the ACP client answers cancelled (SEC-2.2.2).
        const selected =
          answer === "allow"
            ? (allowOnce?.optionId ?? (options.length > 0 ? "cancelled" : "allow"))
            : (rejectOnce?.optionId ?? (options.length > 0 ? "cancelled" : "deny"));
        this.event(r, "permission", { session: session.sessionId, selected, by });
        run.emit({
          type: "permission",
          toolCallId: request.toolCallId,
          title: request.title,
          kind: request.kind,
          decision: answer === "allow" ? "allowed" : "denied",
          by,
          ...(request.options ? { options: [...request.options] } : {}),
        });
      },
      changed: () => {
        const ask = this.asks.get(r.id);
        // The agent withdrew the ask the workflow is showing: nothing is left to decide.
        if (ask && ask.gate === gate && !gate.pending().some((p) => p.id === ask.id)) {
          this.asks.delete(r.id);
          if (!this.closing && r.status === "needs_input" && r.question?.id === ask.id) {
            this.withdrawPermission(r);
            r.status = "running";
            void this.save(r, "permission_aborted", { questionId: ask.id });
          }
        }
        if (managed.busy && isOwned()) run.set("running");
      },
    });
    const managed: ManagedSession = {
      session,
      child: run,
      gate,
      output: "",
      messageId: undefined,
      sawToolCall: false,
      busy: false,
    };

    onSessionClose(
      session,
      session.onUpdate((update) => {
        if (!isOwned()) return;
        if (update.type === "message") {
          if (update.messageId && managed.messageId !== update.messageId) {
            managed.output = "";
            managed.sawToolCall = false;
          } else if (managed.sawToolCall && managed.output && !managed.output.endsWith("\n")) {
            managed.output += "\n";
          }
          managed.sawToolCall = false;
          managed.messageId = update.messageId;
          managed.output = (managed.output + update.text).slice(-256 * 1024);
          run.emit({ type: "message", text: update.text });
        } else if (update.type === "toolCall") {
          managed.sawToolCall = true;
          run.emit({
            type: "toolCall",
            toolCallId: update.toolCallId,
            title: update.title,
            kind: update.kind,
            status: update.status,
          });
          this.event(r, "tool", {
            session: session.sessionId,
            detail: [update.toolCallId, update.kind, update.title, update.status]
              .filter(Boolean)
              .join(" ")
              .slice(0, 1600),
          });
        }
      }),
    );
    gate.bind(session);

    // If paused/cancelled/closed while starting the session, clean up immediately.
    if (this.closing || r.status !== "running") {
      await closeSession(session, 1_500).catch(() => {});
      run.set("cancelled", "The workflow stopped while this session was starting.");
      this.children.delete(run.record.id);
      throw new Error("Workflow interrupted during session startup.");
    }

    bucket[role] = managed;
    r[role] = session.sessionId;
    r.childRuns = { ...r.childRuns, [role]: run.record.id };
    if (savedSession !== undefined && !restored)
      r.feedback += `\nThe earlier ${role} session could not be restored, so this is a new session. ${INSPECT_FIRST}`;
    // Only a session that existed before the pause is told about it; a session that starts a
    // step afresh has nothing to compare with.
    if (r.resumed && savedSession !== undefined) {
      r.feedback += `\n${renderResumeNotice({ ...r.resumed, restored })}`;
      delete r.resumed;
    }
    if (restored) run.set("idle");
    else run.save();
    const task = r.plan.tasks[r.index];
    void this.save(r, "session_started", {
      role,
      session: session.sessionId,
      run: run.record.id,
      restored,
      task: task?.name ?? "",
      generation: r.generation,
    });
    return managed;
  }

  /** One turn (K2), under the per-turn deadline on active time (section 2.5). */
  private async runTurn(
    r: StoredRun,
    managed: ManagedSession,
    promptText: string,
  ): Promise<string> {
    const rules = this.globalRules?.() ?? "";
    if (rules.trim() !== "") promptText = `${renderGlobalRules(rules)}\n\n${promptText}`;
    managed.output = "";
    managed.messageId = undefined;
    managed.sawToolCall = false;
    const { child, session } = managed;
    const active = this.clock(r);
    const controller = new AbortController();
    const turnMinutes = r.plan.turnTimeoutMinutes;
    let timedOut = false;
    const turn: ActiveTurn = {
      controller,
      deadline:
        turnMinutes > 0
          ? activeDeadline(this.clockPort, active, turnMinutes * this.minuteMs, () => {
              timedOut = true;
              controller.abort(
                new Error(`Agent turn exceeded its time limit of ${minutes(turnMinutes)}.`),
              );
            })
          : undefined,
    };
    const onAbort = () => void session.cancel().catch(() => {});
    controller.signal.addEventListener("abort", onAbort, { once: true });
    this.turns.set(r.id, turn);
    r.turns++;
    const number = ++child.record.turns;
    const startedAt = active.elapsed;
    managed.busy = true;
    child.emit({ type: "prompt", turn: number, text: promptText, origin: "automatic" });
    child.set("running");
    this.track(r);
    let stopReason: StopReason | undefined;
    try {
      stopReason = await promptTurn(session, promptText, controller.signal, {
        exitError: () => new Error("Agent process exited unexpectedly."),
      });
      if (stopReason !== "end_turn") {
        throw new Error(`Agent stopped: ${stopReason}`);
      }
      return managed.output;
    } finally {
      turn.deadline?.clear();
      controller.signal.removeEventListener("abort", onAbort);
      if (this.turns.get(r.id) === turn) this.turns.delete(r.id);
      managed.busy = false;
      const spent = Math.round(active.elapsed - startedAt);
      if (spent > 0) child.record.activeMs = (child.record.activeMs ?? 0) + spent;
      child.emit({
        type: "turnEnd",
        turn: number,
        stopReason: stopReason ?? "cancelled",
        completedAt: this.now(),
        outcome: timedOut
          ? "timed_out"
          : stopReason === "end_turn"
            ? "finished"
            : stopReason === undefined && !controller.signal.aborted
              ? "failed"
              : "cancelled",
      });
      if (!child.over && child.record.status !== "paused") child.set("idle");
      else child.save();
      this.track(r);
    }
  }

  private async drive(r: StoredRun): Promise<void> {
    try {
      while (!this.closing && r.status === "running" && r.pauseAt === undefined) {
        const role = r.phase;
        const task = r.plan.tasks[r.index];
        if (!task) break;

        const managed = await this.ensureSession(r, role);
        if (this.closing || r.status !== "running") return;

        const sessionId = managed.session.sessionId;
        const messages = [...r.messages];
        const data = {
          task:
            role === "verifier"
              ? task
              : {
                  name: task.name,
                  instructions: task.instructions,
                  checks: task.checks,
                },
          incoming: messages,
          priorTasks: r.accepted.slice(-8).map((a) => ({
            name: a.name,
            result: a.result.slice(0, 4096),
          })),
          feedback: r.feedback,
          operatorGuidance: r.guidance.join("\n").slice(-65_536),
          ...(role === "verifier" ? { candidate: r.candidate } : {}),
        };
        void this.save(r, "turn_started", { role, session: sessionId, task: task.name });
        const raw = await this.runTurn(
          r,
          managed,
          renderWorkflowTurn(role === "worker" ? "worker" : "verifier", JSON.stringify(data)),
        );
        if (this.closing || r.status !== "running") return;

        // Retain messages until a turn consumes them successfully.
        r.messages.splice(0, messages.length);

        const value = parseWorkflowAgentJson(raw);
        const reply =
          role === "worker"
            ? workerReplySchema.safeParse(value, { jitless: true })
            : verifierReplySchema.safeParse(value, { jitless: true });

        if (!reply.success && role === "verifier" && r.formatErrors < r.plan.repairs) {
          r.formatErrors++;
          r.feedback = WORKFLOW_VERDICT_REPAIR;
          void this.save(r, "invalid_verdict", { session: sessionId });
          continue;
        }
        if (!reply.success && role === "verifier") {
          this.restart(r, "The verifier did not return a valid verdict.");
          await this.dispose(r, "failed");
          return;
        }
        if (!reply.success) {
          await this.repair(r, `Invalid ${role} response. Return the requested final JSON object.`);
          continue;
        }

        r.formatErrors = 0;
        const v = reply.data;
        if (v.kind === "question") {
          this.ask(r, { id: randomUUID(), text: v.question });
          return;
        }

        const revision = snapshotWorkflowTree(r.checkout, this.runDir(r));
        if (v.kind === "result") {
          r.candidate = { summary: v.summary, revision };
          delete r.verifier;
          delete r.childRuns?.verifier;
          const bucket = this.sessions.get(r.id);
          if (bucket?.verifier) {
            const oldVerifier = bucket.verifier;
            delete bucket.verifier;
            await this.stopManaged(r, oldVerifier, "finished").catch(() => {});
          }
          r.phase = "verifier";
          r.feedback = "";
          void this.save(r, "submitted", { session: sessionId, revision, summary: v.summary });
          continue;
        }

        const candidate = r.candidate;
        if (!candidate) {
          this.restart(r, "Missing candidate summary during verification.");
          await this.dispose(r, "failed");
          return;
        }
        const missing = task.checks?.filter(
          (command) => !v.checks?.some((c) => c.command === command && c.passed),
        );
        let decision = v.decision;
        let reason = v.reason;
        if (decision === "accept" && missing?.length) {
          decision = "reject";
          reason = `Missing passing verifier evidence for ${missing.join(", ")}. ${reason}`;
        }
        void this.save(r, "verdict", {
          worker: r.worker,
          verifier: sessionId,
          revision: candidate.revision,
          kind: "verdict",
          decision,
          reason,
          ...(v.checks ? { checks: v.checks } : {}),
        });
        if (
          decision === "reject" ||
          candidate.revision !== revision ||
          r.messages.length ||
          messages.length
        ) {
          await this.repair(
            r,
            decision === "reject"
              ? reason
              : candidate.revision !== revision
                ? "Source changed during verification. Submit the current candidate."
                : `Address user guidance before resubmitting: ${[...messages, ...r.messages].join("\n")}`,
          );
          continue;
        }

        const accepted: Accepted = {
          name: task.name,
          result: candidate.summary,
          revision,
          worker: r.worker ?? "",
          verifier: sessionId,
          verdict: {
            decision,
            reason,
            ...(v.checks ? { checks: v.checks } : {}),
          },
        };
        const patchPath = join(this.runDir(r), `${revision}.patch`);
        const tmpPath = `${patchPath}.tmp`;
        const fd = openSync(tmpPath, "w", PRIVATE_FILE_MODE);
        try {
          try {
            writeWorkflowPatch(r.checkout, this.runDir(r), r.baseline, revision, fd);
          } finally {
            closeSync(fd);
          }
          renameSync(tmpPath, patchPath);
        } finally {
          rmSync(tmpPath, { force: true });
        }

        r.accepted.push(accepted);
        r.guidance = [];
        r.index++;
        r.phase = "worker";
        r.feedback = "";
        r.repairsUsed = 0;
        r.generation = 0;
        delete r.worker;
        delete r.verifier;
        delete r.childRuns;
        delete r.resumed;
        delete r.candidate;
        if (r.index === r.plan.tasks.length) {
          r.status = "completed";
        }
        void this.save(r, "task_accepted", accepted);
        await this.dispose(r, "finished");
      }
    } catch (error) {
      if (this.closing || isTerminal(r.status) || r.status === "pausing" || r.status === "paused") {
        return;
      }
      if (
        error instanceof WorkflowProviderError ||
        (error instanceof AgentStartError && error.authRequired)
      ) {
        this.failFatal(r, diagnostic(error));
        await this.dispose(r, "failed");
        return;
      }
      this.restart(r, diagnostic(error));
      await this.dispose(r, "failed");
    }
  }

  private async repair(r: StoredRun, reason: string): Promise<void> {
    if (r.repairsUsed >= r.plan.repairs) {
      this.restart(r, reason);
      await this.dispose(r, "failed");
      return;
    }
    r.repairsUsed++;
    r.attempts.push(reason);
    r.feedback = reason;
    r.phase = "worker";
    delete r.verifier;
    delete r.childRuns?.verifier;
    const bucket = this.sessions.get(r.id);
    if (bucket?.verifier) {
      const oldVerifier = bucket.verifier;
      delete bucket.verifier;
      await this.stopManaged(r, oldVerifier, "finished").catch(() => {});
    }
    void this.save(r, "repair_requested", { worker: r.worker, reason });
  }
}
