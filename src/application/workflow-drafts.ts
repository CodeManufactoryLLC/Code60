import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  branchNameSchema,
  type WorkflowActor,
  type WorkflowDraftDefinition,
  type WorkflowDraftHistoryEntry,
  type WorkflowDraftRecord,
  workflowActorSchema,
  workflowDraftDefinitionSchema,
} from "../bridge/index.js";
import { fileCode, readPrivateJson, writePrivateJson } from "../platform/index.js";

/** Drafts kept at most, across every project. */
const WORKFLOW_DRAFT_LIMIT = 100;
/** Changes kept with one draft. */
const HISTORY_LIMIT = 50;
const maximum = 16 * 1024 * 1024;

const draftSchema = z.strictObject({
  id: z.uuid(),
  repository: z.string().max(32_768),
  repositoryIdentity: z.string().max(40_000),
  definition: workflowDraftDefinitionSchema,
  baseBranch: branchNameSchema.optional(),
  revision: z.number().int().min(1),
  createdAt: z.string().max(100),
  updatedAt: z.string().max(100),
  createdBy: workflowActorSchema,
  history: z
    .array(
      z.strictObject({
        at: z.string().max(100),
        action: z.enum(["create", "save", "start", "delete"]),
        chatId: workflowActorSchema.shape.chatId.optional(),
      }),
    )
    .max(HISTORY_LIMIT),
});
const fileSchema = z.strictObject({
  format: z.literal(1),
  drafts: z.array(draftSchema).max(WORKFLOW_DRAFT_LIMIT),
});

/** A draft was replaced since the caller read it; nothing was written. */
export class WorkflowDraftRevisionError extends Error {
  constructor(readonly current: number) {
    super(`Draft changed; current revision is ${current}.`);
    this.name = "WorkflowDraftRevisionError";
  }
}

const entry = (
  action: WorkflowDraftHistoryEntry["action"],
  actor: WorkflowActor | undefined,
): WorkflowDraftHistoryEntry => ({
  at: new Date().toISOString(),
  action,
  ...(actor ? { chatId: actor.chatId } : {}),
});

/**
 * Unstarted Workflow definitions a chat saved in a project (`workflows/drafts.json`). The caller
 * holds the Workflows state lock and serializes every call through its action queue; each change
 * is written atomically before it is returned.
 */
export class WorkflowDraftStore {
  private drafts: WorkflowDraftRecord[] = [];
  private previous: unknown;
  private loaded = false;

  constructor(private readonly path: string) {}

  async load(): Promise<void> {
    if (this.loaded) return;
    const raw = await readPrivateJson(this.path, maximum).catch((error: unknown) => {
      if (fileCode(error) === "ENOENT") return undefined;
      throw error;
    });
    if (raw !== undefined) {
      this.drafts = structuredClone(fileSchema.parse(raw).drafts) as WorkflowDraftRecord[];
      this.previous = raw;
    }
    this.loaded = true;
  }

  /** Every draft, newest change first. */
  list(): WorkflowDraftRecord[] {
    return structuredClone(this.drafts).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  get(id: string): WorkflowDraftRecord | undefined {
    const draft = this.drafts.find((candidate) => candidate.id === id);
    return draft && structuredClone(draft);
  }

  async create(
    input: {
      repository: string;
      repositoryIdentity: string;
      definition: WorkflowDraftDefinition;
      baseBranch?: string;
    },
    actor: WorkflowActor,
  ): Promise<WorkflowDraftRecord> {
    if (this.drafts.length >= WORKFLOW_DRAFT_LIMIT)
      throw new Error(
        `Code60 keeps at most ${WORKFLOW_DRAFT_LIMIT} Workflow drafts. Start or delete one first.`,
      );
    const now = new Date().toISOString();
    const draft: WorkflowDraftRecord = {
      id: randomUUID(),
      repository: input.repository,
      repositoryIdentity: input.repositoryIdentity,
      definition: structuredClone(input.definition),
      ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
      revision: 1,
      createdAt: now,
      updatedAt: now,
      createdBy: structuredClone(actor),
      history: [entry("create", actor)],
    };
    await this.write([...this.drafts, draft]);
    return structuredClone(draft);
  }

  /** Replaces a draft's definition when `revision` is its current one, and raises the revision. */
  async replace(
    id: string,
    revision: number,
    change: { definition: WorkflowDraftDefinition; baseBranch?: string },
    actor: WorkflowActor,
  ): Promise<WorkflowDraftRecord> {
    const current = this.current(id, revision);
    const { baseBranch: _old, ...rest } = current;
    const next: WorkflowDraftRecord = {
      ...rest,
      definition: structuredClone(change.definition),
      ...((change.baseBranch ?? current.baseBranch)
        ? { baseBranch: change.baseBranch ?? current.baseBranch }
        : {}),
      revision: current.revision + 1,
      updatedAt: new Date().toISOString(),
      history: [...current.history, entry("save", actor)].slice(-HISTORY_LIMIT),
    };
    await this.write(this.drafts.map((draft) => (draft.id === id ? next : draft)));
    return structuredClone(next);
  }

  /** Removes a draft when `revision` is its current one; started drafts leave the same way. */
  async remove(id: string, revision: number): Promise<WorkflowDraftRecord> {
    const current = this.current(id, revision);
    await this.write(this.drafts.filter((draft) => draft.id !== id));
    return structuredClone(current);
  }

  private current(id: string, revision: number): WorkflowDraftRecord {
    const current = this.drafts.find((draft) => draft.id === id);
    if (!current) throw new Error("Unknown Workflow draft");
    if (current.revision !== revision) throw new WorkflowDraftRevisionError(current.revision);
    return current;
  }

  private async write(drafts: WorkflowDraftRecord[]): Promise<void> {
    const parsed = fileSchema.parse({ format: 1 as const, drafts });
    const normalized = JSON.parse(JSON.stringify(parsed)) as unknown;
    await writePrivateJson(this.path, normalized, this.previous, maximum);
    this.previous = normalized;
    this.drafts = structuredClone(parsed.drafts) as WorkflowDraftRecord[];
  }
}
