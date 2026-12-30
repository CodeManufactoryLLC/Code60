import { z } from "zod";
import {
  AGENT_PLAN_LIMITS,
  actorSchema,
  agentHandleSchema,
  agentMessageSchema,
  agentPlanEntrySchema,
  compactionStatusSchema,
  noticeSeveritySchema,
  ownerAddressSchema,
  runIdSchema,
  runStatusSchema,
  SHOWN_IMAGE_LIMITS,
  SHOWN_IMAGE_TYPES,
  sessionStateSchema,
  stopReasonSchema,
  toolDetailsSchema,
  toolKindSchema,
} from "../contracts/index.js";

const nativeIdentitySchema = z.object({
  createdAt: z.string().regex(/^\d{1,20}$/),
  owner: z.string().regex(/^S-\d+(?:-\d+)+$/),
  job: z
    .string()
    .regex(/^Local\\Code60-[a-f\d-]{36}$/)
    .optional(),
});

// Stored records may contain additional metadata from a newer writer. Validate the known
// fields and discard unknown ones; IPC and configuration objects instead reject extra fields.
export const runRecordSchema = z
  .object({
    id: runIdSchema,
    agent: z.string(),
    status: runStatusSchema,
    firstPrompt: z.string(),
    turns: z.number().int().nonnegative(),
    /** Commit the worktree started from; null for runs directly in a directory. */
    base: z.string().nullable(),
    /** The run's branch; null for runs directly in a directory. */
    branch: z.string().nullable(),
    worktree: z.string().min(1),
    ownerPid: z.number().int().positive(),
    agentPid: z.number().int().positive().optional(),
    ownerIdentity: nativeIdentitySchema.optional(),
    agentIdentity: nativeIdentitySchema.optional(),
    agentCommand: z.array(z.string()).readonly().optional(),
    /** Absent on records written before explicit session recovery was added. */
    acpSessionId: z.string().optional(),
    sessionState: sessionStateSchema.optional(),
    /** The command line reported by ps, used to guard against reused PIDs. */
    agentCommandLine: z.string().optional(),
    startedAt: z.string(),
    endedAt: z.string().optional(),
    lastStopReason: stopReasonSchema.optional(),
    reason: z.string().optional(),
    discardedAt: z.string().optional(),
    /**
     * Permission asks that were waiting for a person when the record was written. An ask cannot
     * outlive its agent process, so after a crash this is audit only, never resumed.
     */
    pendingPermissions: z
      .array(
        z.object({
          id: z.string(),
          toolCallId: z.string(),
          title: z.string(),
          kind: toolKindSchema,
          askedAt: z.string(),
        }),
      )
      .optional(),
    /** Milliseconds this run's turns were running, excluding waits for a person and pauses. */
    activeMs: z.number().int().nonnegative().optional(),
    /** Automatic continue prompts sent after turns that stopped at a limit. Absent means none. */
    autoContinues: z.number().int().nonnegative().optional(),
    /** A pause was requested and has not completed yet: the run is pausing. */
    pausing: z.enum(["turnEnd", "now"]).optional(),
    /** Set while the run is `paused`. */
    pause: z
      .object({
        at: z.string(),
        /** The last turn was cancelled or lost, so its work may be incomplete. */
        turnCutShort: z.boolean(),
        /** Private snapshot of the worktree taken at the pause; absent when none could be taken. */
        baseline: z.string().optional(),
      })
      .optional(),
    /** Set for workers owned by the application-level Relay rather than a project chat. */
    owner: z.literal("relay").optional(),
    /** Randomly generated origami handle for subagents/workers; absent for campaigns and legacy runs. */
    handle: agentHandleSchema.optional(),
    /**
     * The address of the conversation that dispatched this worker, fixed at dispatch (REQ-1.4).
     * Absent on older records and on runs no conversation dispatched.
     */
    ownerAddress: ownerAddressSchema.optional(),
    /**
     * Who wrote the first prompt when it was not the person: the orchestrating agent that
     * dispatched this worker, and whose authority it acted under. Absent on older records.
     */
    firstPromptSender: z
      .strictObject({ from: actorSchema, onBehalfOf: actorSchema.optional() })
      .optional(),
    /** Format 2: the run this child run belongs to, such as an earlier version's workflow. */
    parent: runIdSchema.optional(),
    /** Format 2: what a child run does for its parent, such as `worker` or `verifier`. */
    role: z.string().min(1).max(64).optional(),
    /** Format 2: the child runs of a parent run, oldest first. */
    children: z.array(runIdSchema).optional(),
    /**
     * Format 2: the fields of the layer that owns a parent run (plan, guidance, questions and
     * retry counts of a workflow). Stored here and never interpreted by the kernel.
     */
    workflow: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(
    (record) => (record.base === null) === (record.branch === null),
    "Inconsistent worktree metadata",
  );

const runEventBodySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("sessionState"), state: sessionStateSchema }),
  z.object({
    type: z.literal("status"),
    status: runStatusSchema,
    reason: z.string().optional(),
    turn: z.number().int().positive().optional(),
    completedAt: z.string().optional(),
  }),
  z.object({
    type: z.literal("prompt"),
    turn: z.number().int().positive(),
    text: z.string(),
    /** Absent for prompts the user wrote; "automatic" for prompts Code60 generated itself. */
    origin: z.literal("automatic").optional(),
    /**
     * What was sent for this turn: sender, receiver, the parts the delivered text was built from
     * and the hash its exact text is stored under. Absent on prompts recorded before envelopes,
     * and on a prompt whose text could not be stored. Older readers ignore it.
     */
    message: agentMessageSchema.optional().catch(undefined),
  }),
  z.object({ type: z.literal("message"), text: z.string() }),
  z.object({ type: z.literal("thought"), text: z.string() }),
  z.object({
    type: z.literal("toolCall"),
    ...toolDetailsSchema.shape,
    toolCallId: z.string(),
    title: z.string(),
    kind: toolKindSchema,
    status: z.string(),
    mcp: z
      .object({
        server: z
          .string()
          .regex(/^[a-zA-Z0-9_.-]{1,128}$/)
          .optional(),
      })
      .optional(),
  }),
  /**
   * One tool call a Code Mode script made, written when it starts and again when it ends. The
   * server and tool are the ones Code60 called, not what a provider reported. It never holds
   * arguments or results.
   */
  z.object({
    type: z.literal("scriptCall"),
    /** One run of one script; with `index` it names the call across its two events. */
    script: z.string().min(1).max(64),
    index: z.number().int().nonnegative(),
    /** The `code60_execute` call that ran the script. Absent when the run could not tell. */
    toolCallId: z.string().optional(),
    server: z.string().min(1).max(256),
    tool: z.string().min(1).max(256),
    status: z.enum(["in_progress", "ok", "error", "cancelled"]),
    durationMs: z.number().nonnegative().optional(),
  }),
  z.object({
    type: z.literal("permission"),
    toolCallId: z.string(),
    title: z.string(),
    kind: toolKindSchema,
    decision: z.enum(["allowed", "denied"]),
    by: z.enum(["policy", "user"]),
    /**
     * "session" when a session rule allowed the request (by "policy") or the person made one (by
     * "user"). Absent otherwise; older readers ignore it.
     */
    rule: z.literal("session").optional(),
    /** Absent on events written before permission options were recorded. */
    options: z
      .array(z.object({ optionId: z.string(), name: z.string(), kind: z.string() }))
      .optional(),
  }),
  z.object({
    type: z.literal("stderr"),
    text: z.string(),
    /**
     * Whether the output came with a failure ("error") or a run that did not fail
     * ("diagnostic"). Absent on events written before the level was recorded.
     */
    level: z.enum(["error", "diagnostic"]).optional(),
  }),
  /** An ACP session notice from the agent: untrusted plain text, never part of its reply. */
  z.object({
    type: z.literal("notice"),
    severity: noticeSeveritySchema,
    title: z.string(),
    description: z.string().optional(),
  }),
  /**
   * The state of one ACP context compaction, written again whenever it changes; the latest event
   * for a `compactionId` is current. The summary and error are untrusted agent text.
   */
  z.object({
    type: z.literal("compaction"),
    compactionId: z.string(),
    status: compactionStatusSchema,
    summary: z.string().optional(),
    error: z.string().optional(),
  }),
  /**
   * The agent's whole plan, replacing the one before; the newest is current and an empty list
   * clears it. Entry text is untrusted agent text; `omitted` counts entries past the cap.
   */
  z.object({
    type: z.literal("plan"),
    entries: z.array(agentPlanEntrySchema).max(AGENT_PLAN_LIMITS.entries),
    omitted: z.number().int().positive().optional(),
  }),
  /**
   * An image the agent showed in its turn: an ACP image block (`agent`) or a file it named with
   * code60_show_image (`tool`). Only the SHA-256 of the private copy is recorded, never the bytes;
   * the caption is untrusted agent text, shown only as text.
   */
  z.object({
    type: z.literal("image"),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    mimeType: z.enum(SHOWN_IMAGE_TYPES),
    bytes: z.number().int().positive().max(SHOWN_IMAGE_LIMITS.storedBytes),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    source: z.enum(["agent", "tool"]),
    caption: z
      .string()
      .max(SHOWN_IMAGE_LIMITS.caption * 2)
      .optional(),
    /** Set when Code60 downscaled the image to fit the display limits. */
    resized: z.literal(true).optional(),
  }),
  z.object({
    type: z.literal("note"),
    text: z.string(),
    detail: z.string().optional(),
    /** `handoff`: a provider handoff; `workflow`: a workflow of an earlier version. */
    kind: z.enum(["handoff", "workflow"]).optional(),
    /** Set on a note the person must read where it happened, such as a message not sent. */
    tone: z.enum(["warning", "error"]).optional(),
    /** For a `workflow` note: the Workflow or draft the tool acted on. */
    workflowId: z.uuid().optional(),
    draftId: z.uuid().optional(),
  }),
  /**
   * A Code60 tool the run's agent called through the gateway, as Code60 itself saw it: the
   * agent's own report of the call is a `toolCall` event. The input is named by digest and size
   * only, because a call's input may hold a Code Mode script, which is never saved.
   */
  z.object({
    type: z.literal("code60Tool"),
    name: z.string().max(128),
    input: z.object({
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      chars: z.number().int().nonnegative(),
    }),
    outcome: z.enum(["ok", "error"]),
    durationMs: z.number().int().nonnegative(),
    /** The refusal or failure the agent was given, shortened. */
    error: z.string().max(500).optional(),
  }),
  z.object({
    type: z.literal("turnEnd"),
    turn: z.number().int().positive(),
    stopReason: stopReasonSchema,
    /** Actual prompt completion, before persistence/cleanup; absent in legacy records. */
    completedAt: z.string().optional(),
    /** `limited`: the turn stopped at an output token or turn request limit. Absent in legacy records. */
    outcome: z
      .enum(["finished", "cancelled", "timed_out", "failed", "interrupted", "limited"])
      .optional(),
  }),
  /** Format 2: one step of the layer that owns a parent run, such as an earlier version's workflow. */
  z.object({
    type: z.literal("workflow"),
    kind: z.string().min(1).max(64),
    detail: z.record(z.string(), z.unknown()),
  }),
  /** A raw ACP session update; `payload` is its JSON text, clipped when `truncated`. */
  z.object({
    type: z.literal("acp"),
    update: z.string(),
    payload: z.string(),
    size: z.number().int().nonnegative(),
    truncated: z.literal(true).optional(),
  }),
]);
/** Event types this version understands. Readers skip other types written by newer versions. */
export const RUN_EVENT_TYPES: ReadonlySet<string> = new Set(
  runEventBodySchema.options.map((option) => option.shape.type.value),
);
export const runEventSchema = z.intersection(
  z.object({
    runId: runIdSchema,
    at: z.string(),
    /** Per-run sequence number, stamped when the run emits the event; absent on older events. */
    seq: z.number().int().positive().optional(),
  }),
  runEventBodySchema,
);

export type RunStatus = z.infer<typeof runStatusSchema>;
export type RunRecord = z.infer<typeof runRecordSchema>;
export type RunEventBody = z.infer<typeof runEventBodySchema>;
export type RunEvent = z.infer<typeof runEventSchema>;
