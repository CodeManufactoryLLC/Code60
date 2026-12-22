import { createHash, randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
<<<<<<< HEAD
import {
  type ChatImage,
  type ChatUndoResult,
  chatFileSchema,
  chatImageSchema,
  chatImagesSchema,
  chatReferenceSchema,
  planSchema,
  withinAttachmentLimit,
} from "../bridge/index.js";
||||||| c06978c2
import { chatFileSchema, chatReferenceSchema, planSchema } from "../bridge/index.js";
=======
import { chatFileSchema, chatReferenceSchema } from "../bridge/index.js";
>>>>>>> 335d3d82f5a94866a53f8a4de366f9a1144a1a18
import { type CoreDeps, TaskLoop, type TaskProposal } from "../core/index.js";
import { containedPath, privateDirectory } from "../platform/index.js";
import { displayedChatText } from "./chat-reference.js";
import { FolderCheckpoints } from "./folder-checkpoints.js";
import { readRelayState, storageCode, writeRelayState } from "./relay-storage.js";

const reference = z.strictObject({
  project: z.string().min(1).max(32_768),
  root: z.string().min(1).max(32_768),
  taskId: z.string().uuid(),
  operationId: z.string().uuid(),
  device: z.string().regex(/^\d+$/),
  inode: z.string().regex(/^\d+$/),
  // Accepted for format-1 journals written before quota accounting moved to recordedBytes.
  bytes: z.number().int().nonnegative().optional(),
  filesystem: z.boolean().optional(),
});
const directTarget = z.strictObject({
  project: z.string().min(1).max(32_768),
  device: z.string().regex(/^\d+$/),
  inode: z.string().regex(/^\d+$/),
  baseline: z.uuid(),
  bytes: z.number().int().nonnegative(),
  rawBytes: z.number().int().nonnegative().max(33_554_432),
  operationOffset: z.number().int().nonnegative(),
});
<<<<<<< HEAD
const checkpoint = z
  .strictObject({
    id: z.string().uuid(),
    runId: z.string().min(1).max(128),
    turn: z.number().int().nonnegative(),
    text: z.string().max(1_000_000),
    references: z.array(chatReferenceSchema).max(8).default([]),
    files: z.array(chatFileSchema).max(8).default([]),
    images: z
      .array(
        z.strictObject({
          name: chatImageSchema.shape.name,
          mimeType: chatImageSchema.shape.mimeType,
          resized: chatImageSchema.shape.resized,
          hash: z.string().regex(/^[a-f0-9]{64}$/),
        }),
      )
      .max(8)
      .optional(),
    before: z.number().int().nonnegative(),
    taskCount: z.number().int().nonnegative(),
    eventRunId: z.string().max(128).optional(),
    eventStart: z.number().int().nonnegative().optional(),
    continuityKey: z.string().max(32_768).optional(),
    title: z.string().max(160).nullable().optional(),
    /** Who set `title`. Absent in checkpoints saved before titles recorded their source. */
    titleSource: z.enum(["person", "agent", "fallback"]).optional(),
    plans: z.array(planSchema).max(100).default([]),
    workers: z
      .array(
        z.strictObject({
          runId: z.string().max(128),
          turn: z.number().int().nonnegative(),
        }),
      )
      .max(1024)
      .default([]),
    phase: z.enum(["active", "undoing", "restored"]),
    operations: z.array(reference).max(4096),
    restores: z.array(reference).max(256),
    sources: z.array(z.string().uuid()).max(4096),
    direct: z.array(directTarget).max(256).default([]),
  })
  .refine(withinAttachmentLimit);
||||||| c06978c2
const checkpoint = z.strictObject({
  id: z.string().uuid(),
  runId: z.string().min(1).max(128),
  turn: z.number().int().nonnegative(),
  text: z.string().max(1_000_000),
  references: z.array(chatReferenceSchema).max(8).default([]),
  files: z.array(chatFileSchema).max(8).default([]),
  before: z.number().int().nonnegative(),
  taskCount: z.number().int().nonnegative(),
  eventRunId: z.string().max(128).optional(),
  eventStart: z.number().int().nonnegative().optional(),
  continuityKey: z.string().max(32_768).optional(),
  title: z.string().max(160).nullable().optional(),
  /** Who set `title`. Absent in checkpoints saved before titles recorded their source. */
  titleSource: z.enum(["person", "agent", "fallback"]).optional(),
  plans: z.array(planSchema).max(100).default([]),
  workers: z
    .array(
      z.strictObject({
        runId: z.string().max(128),
        turn: z.number().int().nonnegative(),
      }),
    )
    .max(1024)
    .default([]),
  phase: z.enum(["active", "undoing", "restored"]),
  operations: z.array(reference).max(4096),
  restores: z.array(reference).max(256),
  sources: z.array(z.string().uuid()).max(4096),
  direct: z.array(directTarget).max(256).default([]),
});
=======
const checkpoint = z.strictObject({
  id: z.string().uuid(),
  runId: z.string().min(1).max(128),
  turn: z.number().int().nonnegative(),
  text: z.string().max(1_000_000),
  references: z.array(chatReferenceSchema).max(8).default([]),
  files: z.array(chatFileSchema).max(8).default([]),
  before: z.number().int().nonnegative(),
  taskCount: z.number().int().nonnegative(),
  eventRunId: z.string().max(128).optional(),
  eventStart: z.number().int().nonnegative().optional(),
  continuityKey: z.string().max(32_768).optional(),
  title: z.string().max(160).nullable().optional(),
  /** Who set `title`. Absent in checkpoints saved before titles recorded their source. */
  titleSource: z.enum(["person", "agent", "fallback"]).optional(),
  /** Plans an earlier Code60 kept here; read past, never restored. */
  plans: z.array(z.unknown()).max(100).default([]),
  workers: z
    .array(
      z.strictObject({
        runId: z.string().max(128),
        turn: z.number().int().nonnegative(),
      }),
    )
    .max(1024)
    .default([]),
  phase: z.enum(["active", "undoing", "restored"]),
  operations: z.array(reference).max(4096),
  restores: z.array(reference).max(256),
  sources: z.array(z.string().uuid()).max(4096),
  direct: z.array(directTarget).max(256).default([]),
});
>>>>>>> 335d3d82f5a94866a53f8a4de366f9a1144a1a18
const schema = z.strictObject({
  format: z.literal([1, 2]),
  latest: checkpoint.nullable(),
  previous: z.array(checkpoint).max(100).default([]),
  rewound: z.boolean().default(false),
  rewindPending: z.boolean().default(false),
  recordedBytes: z.number().int().nonnegative().max(268_435_456).default(0),
  hidden: z.array(z.string().uuid()).max(32_768),
  ranges: z
    .array(
      z.strictObject({
        runId: z.string().max(128),
        from: z.number().int().nonnegative(),
        to: z.number().int().nonnegative(),
        eventRunId: z.string().max(128).optional(),
        eventFrom: z.number().int().nonnegative().optional(),
        eventTo: z.number().int().nonnegative().optional(),
      }),
    )
    .max(4096),
});
type State = z.infer<typeof schema>;
type TaskGit = NonNullable<CoreDeps["git"]["tasks"]>;
type Reference = z.infer<typeof reference>;
export type ChatCheckpoint = z.infer<typeof checkpoint>;
/** Identify attachment-only requests in the Undo confirmation without exposing their contents. */
export function undoDetail(
  request: ChatCheckpoint,
  workers: Iterable<string>,
  replacesDraft: boolean,
  relay = false,
) {
  const label = (
    request.text.trim() ||
    displayedChatText("", request.files, request.references.length, request.images)
  ).slice(0, 240);
  const targets = new Set([
    ...request.operations.map((entry) => entry.project),
    ...request.direct.map((entry) => entry.project),
    ...workers,
  ]);
  const scope = relay ? "this request's changes in:" : "this conversation's changes.";
  return [
    `Rewind to before “${label}” and restore ${scope}`,
    [...targets].join("\n") || "No recorded file changes.",
    ...(request.direct.length
      ? [
          "Direct-folder snapshots also rewind manual edits made in those folders since the checkpoint.",
        ]
      : []),
    ...(replacesDraft
      ? ["Your unsent composer draft will be replaced with the original request."]
      : []),
  ].join("\n");
}

export function undoDraft(restored: ChatCheckpoint, images: ChatImage[]): ChatUndoResult {
  return {
    type: "rewound",
    checkpointId: restored.id,
    text: restored.text,
    ...(restored.references.length ? { references: restored.references } : {}),
    ...(images.length ? { images } : {}),
    ...(restored.files.length ? { files: restored.files } : {}),
  };
}

const covers = containedPath;

/** Private rollback evidence. Opening history never authorizes execution or restoration. */
/** A merge found conflicts and wrote nothing; the proposal lists them. */
export class IntegrationConflict extends Error {
  constructor() {
    super("Worker changes conflict with current files");
    this.name = "IntegrationConflict";
  }
}

export class ChatCheckpoints {
  private state: State = {
    format: 1,
    latest: null,
    previous: [],
    rewound: false,
    rewindPending: false,
    recordedBytes: 0,
    hidden: [],
    ranges: [],
  };
  private persisted: unknown;
  private writes: Promise<unknown> = Promise.resolve();
  /** The state `begin()` replaced, kept in memory so an undelivered request can be withdrawn. */
  private begun: { id: string; before: State; after: State } | undefined;
  private constructor(
    readonly root: string,
    private readonly git: TaskGit | undefined,
    private readonly excludedPaths: string[],
  ) {}
  static async open(
    root: string,
    git?: TaskGit,
    excludedPaths: string[] = [],
  ): Promise<ChatCheckpoints> {
    await privateDirectory(root);
    const store = await ChatCheckpoints.read(root, git, excludedPaths);
    // Remove folder data an earlier interruption left behind. Cleanup never blocks opening.
    await store.serial(() => store.collect(true)).catch(() => {});
    return store;
  }
  /** Read-only consumers must not create missing checkpoint storage. */
  static async read(
    root: string,
    git?: TaskGit,
    excludedPaths: string[] = [],
  ): Promise<ChatCheckpoints> {
    const store = new ChatCheckpoints(root, git, [root, ...excludedPaths]);
    try {
      store.persisted = await readRelayState(join(root, "state.json"), 4_194_304);
      store.state = schema.parse(store.persisted, {
        jitless: true,
      });
    } catch (error) {
      if (storageCode(error) !== "ENOENT") throw error;
    }
    return store;
  }
  get latest(): Readonly<ChatCheckpoint> | null {
    return this.state.latest;
  }
  get undoTarget(): Readonly<ChatCheckpoint> | null {
    return this.latest?.phase === "restored" && !this.state.rewindPending
      ? (this.state.previous.at(-1) ?? null)
      : this.latest;
  }
  get rewound(): boolean {
    return this.state.rewound;
  }
  get revision(): number {
    return this.state.ranges.length;
  }
  get pendingRewind(): boolean {
    return this.state.rewindPending;
  }
  retainWorkers(id: string, runIds: readonly string[]): Promise<void> {
    return this.serial(async () => {
      const current = this.undoTarget;
      if (!current || current.id !== id) throw new Error("The Undo checkpoint changed");
      const workers = new Map(current.workers.map((worker) => [worker.runId, worker]));
      for (const runId of runIds) if (!workers.has(runId)) workers.set(runId, { runId, turn: 0 });
      const next = { ...current, workers: [...workers.values()] };
      await this.save({
        ...this.state,
        ...(this.latest?.id === id
          ? { latest: next }
          : { previous: this.state.previous.map((entry) => (entry.id === id ? next : entry)) }),
      });
    });
  }
  complete(id: string): Promise<void> {
    return this.serial(async () => {
      if (this.latest?.id !== id || this.latest.phase !== "restored")
        throw new Error("The file restore has not finished");
      await this.save({ ...this.state, rewindPending: false });
    });
  }
  excluded(runId: string): readonly { from: number; to: number }[] {
    return this.state.ranges.filter((range) => range.runId === runId);
  }
  visibleEvent(runId: string, revision: number): boolean {
    return !this.state.ranges.some(
      (range) =>
        range.eventRunId === runId &&
        range.eventFrom !== undefined &&
        range.eventTo !== undefined &&
        revision >= range.eventFrom &&
        revision <= range.eventTo,
    );
  }
  continued(): Promise<void> {
    return this.serial(() => this.save({ ...this.state, rewound: false }));
  }
  get hidden(): ReadonlySet<string> {
    return new Set(this.state.hidden);
  }
  requestForSource(id: string): { chatId: string; turn: number } | undefined {
    const request = [this.latest, ...this.state.previous.toReversed()].find((request) =>
      request?.sources.includes(id),
    );
    return request
      ? { chatId: request.eventRunId ?? request.runId, turn: request.turn }
      : undefined;
  }
  visible(runId: string, index: number): boolean {
    return !this.state.ranges.some(
      (range) => range.runId === runId && index >= range.from && index < range.to,
    );
  }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.writes.then(work);
    this.writes = result.catch(() => {});
    return result;
  }
  private async save(next: State): Promise<void> {
    next.format = [next.latest, ...next.previous].some((item) => item?.images?.length) ? 2 : 1;
    schema.parse(next, { jitless: true });
    const path = join(this.root, "state.json");
    await writeRelayState(path, next, this.persisted, 4_194_304);
    this.state = next;
    this.persisted = next;
  }
  async restoreImages(checkpoint: ChatCheckpoint) {
    if (!checkpoint.images?.length) return [];
    const images: ChatImage[] = [];
    for (const { hash, ...image } of checkpoint.images)
      images.push({ ...image, data: await this.folders().readImage(hash) });
    return chatImagesSchema.parse(images);
  }
  begin(
    input: Pick<
      ChatCheckpoint,
      | "runId"
      | "turn"
      | "text"
      | "before"
      | "taskCount"
      | "eventRunId"
      | "eventStart"
      | "continuityKey"
      | "title"
      | "titleSource"
    > &
      Partial<Pick<ChatCheckpoint, "workers" | "references" | "files">> & {
        directProjects?: string[];
        images?: ChatImage[] | undefined;
      },
  ): Promise<string> {
    return this.serial(() =>
      TaskLoop.coordinate(input.directProjects ?? [], async () => {
        if (this.latest?.phase === "undoing" || this.state.rewindPending)
          throw new Error("Finish the interrupted Undo first");
        // A new request ends the previous one's chance to be withdrawn, so checkpoints that
        // earlier begin() calls dropped can no longer come back and their data can go.
        this.begun = undefined;
        await this.collect().catch(() => {});
        const id = randomUUID();
        const { directProjects = [], images = [], ...savedInput } = input;
        const savedImages: NonNullable<ChatCheckpoint["images"]> = [];
        for (const { data, ...image } of images) {
          const hash = await this.folders().saveImage(data, (bytes) => this.reserve(bytes));
          savedImages.push({ ...image, hash });
        }
        const direct: ChatCheckpoint["direct"] = [];
        let recordedBytes = this.state.recordedBytes;
        for (const project of [...new Set(directProjects)].sort((a, b) => a.length - b.length)) {
          if (direct.some((entry) => covers(entry.project, project))) continue;
          const entry = await this.captureDirect(project, direct, 0, recordedBytes);
          direct.push(entry);
          recordedBytes += entry.bytes;
        }
        const before = this.state;
        await this.save({
          ...this.state,
          recordedBytes,
          // Keep the newest 100 earlier checkpoints. Dropped ones keep their folder data until
          // the next collect(), because abandon() may still bring them back.
          previous: (this.latest?.phase === "active"
            ? [...this.state.previous, this.latest]
            : this.state.previous
          ).slice(-100),
          latest: {
            ...savedInput,
            ...(savedImages.length ? { images: savedImages } : {}),
            references: input.references ?? [],
            files: input.files ?? [],
            plans: [],
            workers: input.workers ?? [],
            id,
            phase: "active",
            operations: [],
            restores: [],
            sources: [],
            direct,
          },
        });
        this.begun = { id, before, after: this.state };
        return id;
      }),
    );
  }
  /**
   * Withdraws a checkpoint whose request was never delivered, so a failed send does not leave a
   * phantom request that Undo would later rewind to. It does nothing once anything else was
   * recorded after `begin()`. Captured direct-folder baselines stay counted against the budget.
   */
  abandon(id: string): Promise<void> {
    return this.serial(async () => {
      const begun = this.begun;
      if (!begun || begun.id !== id || this.state !== begun.after) return;
      this.begun = undefined;
      await this.save({ ...begun.before, recordedBytes: this.state.recordedBytes });
      if (begun.after.latest?.images?.length) await this.collect(true).catch(() => {});
    });
  }
  /**
   * Deletes folder baselines no checkpoint references and blobs no remaining baseline lists, then
   * lowers `recordedBytes` by the charge for exactly the deleted files. State changes only after
   * the files are gone, so an interruption over-counts and the next run removes the rest.
   * Callers hold `serial()`. `full` also checks blobs when no baseline was dropped.
   */
  private async collect(full = false): Promise<void> {
    // A stale instance must not delete baselines that a successor's state references.
    let current: unknown;
    try {
      current = await readRelayState(join(this.root, "state.json"), 4_194_304);
    } catch (error) {
      if (storageCode(error) !== "ENOENT") throw error;
    }
    if (!isDeepStrictEqual(current, this.persisted)) return;
    const keep = new Set<string>();
    const images = new Set<string>();
    for (const state of [this.state, ...(this.begun ? [this.begun.before] : [])])
      for (const request of [state.latest, ...state.previous]) {
        for (const entry of request?.direct ?? []) keep.add(entry.baseline);
        for (const image of request?.images ?? []) images.add(image.hash);
      }
    const freed = await this.folders().collect(keep, full || this.state.format === 2, images);
    if (freed > 0)
      await this.save({
        ...this.state,
        recordedBytes: Math.max(0, this.state.recordedBytes - freed),
      });
  }
  private folders(): FolderCheckpoints {
    return new FolderCheckpoints(
      join(this.root, "folders"),
      TaskLoop.folderGit(this.root, this.git?.merge.bind(this.git)),
      this.excludedPaths,
    );
  }
  private async captureDirect(
    project: string,
    targets: ChatCheckpoint["direct"],
    operationOffset: number,
    recordedBytes: number,
  ): Promise<ChatCheckpoint["direct"][number]> {
    if (targets.some((entry) => covers(project, entry.project)))
      throw new Error(
        "Cannot enlarge direct checkpoint coverage after execution. Send a new request first.",
      );
    const identity = await this.pin(project);
    const available = 268_435_456 - recordedBytes - 134_217_728;
    if (available <= 0) throw new Error("Direct checkpoint storage limit reached");
    const saved = await this.folders().capture(
      project,
      available,
      33_554_432 - targets.reduce((sum, entry) => sum + entry.rawBytes, 0),
      (bytes) => this.save({ ...this.state, recordedBytes: this.state.recordedBytes + bytes }),
    );
    if (JSON.stringify(identity) !== JSON.stringify(await this.pin(project)))
      throw new Error("The checkpoint target was replaced");
    return { project, ...identity, ...saved, operationOffset };
  }
  coverDirect(project: string, valid: () => void): Promise<void> {
    return this.serial(() =>
      TaskLoop.coordinate([project], async () => {
        valid();
        const current = this.latest;
        if (current?.phase !== "active") throw new Error("Start a request before direct execution");
        const existing = current.direct.find((entry) => covers(entry.project, project));
        if (existing) {
          await this.validate(existing);
          valid();
          return;
        }
        const entry = await this.captureDirect(
          project,
          current.direct,
          current.operations.length,
          this.state.recordedBytes,
        );
        valid();
        await this.save({
          ...this.state,
          latest: { ...current, direct: [...current.direct, entry] },
        });
      }),
    );
  }
  /** Bind live captures to the latest request at serialized integration time. */
  integrate(
    loop: TaskLoop,
    prepare: (
      availableBytes: number,
      reserve: (bytes: number) => Promise<void>,
    ) => Promise<TaskProposal>,
    valid: () => void,
  ): Promise<void> {
    return this.serial(() =>
      TaskLoop.coordinate([loop.project], async () => {
        valid();
        const current = this.latest;
        if (current?.phase !== "active")
          throw new Error("The request checkpoint is no longer writable");
        const availableBytes = Math.floor(
          (268_435_456 - this.state.recordedBytes - (current.direct.length ? 134_217_728 : 0)) / 2,
        );
        if (availableBytes <= 0) throw new Error("Checkpoint storage reached its 256 MiB limit");
        let reserved = false;
        const reserve = async (bytes: number) => {
          if (
            this.state.recordedBytes + 2 * bytes + (current.direct.length ? 134_217_728 : 0) >
            268_435_456
          )
            throw new Error("Checkpoint storage reached its 256 MiB limit");
          await this.reserve(bytes);
          reserved = true;
        };
        const proposal = await prepare(availableBytes, reserve);
        if (!reserved) await reserve(Buffer.byteLength(JSON.stringify(proposal)) + 1024);
        valid();
        const sourced = {
          ...current,
          sources: this.requestForSource(proposal.revisionId)
            ? current.sources
            : [...current.sources, proposal.revisionId],
        };
        if (!current.sources.includes(proposal.revisionId))
          await this.save({ ...this.state, latest: sourced });
        if (proposal.conflicts.length) throw new IntegrationConflict();
        if (!proposal.changes.length) return;
        const entry = {
          project: loop.project,
          root: loop.root,
          taskId: proposal.taskId,
          operationId: proposal.id,
          ...(await this.pin(loop.project)),
        };
        await this.save({
          ...this.state,
          latest: {
            ...sourced,
            operations: [...current.operations, entry],
          },
        });
        valid();
        await loop.execute(proposal.taskId, proposal.id, "apply", undefined, valid);
        valid();
      }),
    );
  }
  private loop(entry: Reference): TaskLoop {
    return entry.filesystem
      ? this.folders().loop(entry.project, entry.root)
      : new TaskLoop(entry.project, entry.root, this.requireGit());
  }
  private requireGit(): TaskGit {
    if (!this.git) throw new Error("File checkpoint coverage is unavailable");
    return this.git;
  }
  private async reserve(bytes: number): Promise<void> {
    if (bytes < 0 || !Number.isSafeInteger(bytes) || this.state.recordedBytes + bytes > 268_435_456)
      throw new Error("Checkpoint storage reached its 256 MiB limit");
    await this.save({ ...this.state, recordedBytes: this.state.recordedBytes + bytes });
  }
  private async pin(project: string): Promise<{ device: string; inode: string }> {
    const canonical = await realpath(project);
    const info = await stat(canonical, { bigint: true });
    if (canonical !== project || !info.isDirectory())
      throw new Error("The checkpoint target moved");
    return { device: info.dev.toString(), inode: info.ino.toString() };
  }
  private async validate(entry: { project: string; device: string; inode: string }): Promise<void> {
    const current = await this.pin(entry.project);
    if (current.device !== entry.device || current.inode !== entry.inode)
      throw new Error("The checkpoint target was replaced");
  }
  /** The caller first confirms, stops all owned writers and invalidates their authority. */
  restore(id: string, end: number, eventEnd?: number): Promise<ChatCheckpoint> {
    return this.serial(() =>
      TaskLoop.coordinate(
        [
          ...(this.undoTarget?.operations ?? []),
          ...(this.undoTarget?.restores ?? []),
          ...(this.undoTarget?.direct ?? []),
        ].map((entry) => entry.project),
        async () => {
          let current = this.latest;
          if (current?.phase === "restored" && this.state.previous.at(-1)?.id === id) {
            current = this.state.previous.at(-1) ?? null;
            await this.save({
              ...this.state,
              latest: current,
              previous: this.state.previous.slice(0, -1),
            });
          }
          if (!current || current.id !== id)
            throw new Error("This request is no longer the latest");
          if (current.phase === "restored") return current;
          if (!current.restores.length) {
            const groups = new Map<
              string,
              (Pick<TaskProposal, "changes"> & { wholeFolder?: boolean })[]
            >();
            for (const [index, entry] of current.operations.entries()) {
              await this.validate(entry);
              const loop = this.loop(entry);
              const proposal = await loop.proposal(entry.taskId, entry.operationId);
              if (
                ["applying", "undoing", "recovery"].includes(proposal.status) ||
                (await loop.pendingOperation(entry.taskId))
              ) {
                throw new Error("Recover the interrupted file operation in Changes before Undo");
              }
              if (proposal.status !== "applied") continue;
              const translated = new Map<string, TaskProposal["changes"]>();
              for (const change of proposal.changes) {
                const path = resolve(entry.project, change.path);
                const direct = current.direct.find((target) => covers(target.project, path));
                if (direct && index >= direct.operationOffset) continue;
                const project = direct?.project ?? entry.project;
                const changes = translated.get(project) ?? [];
                changes.push({ ...change, path: relative(project, path).split(sep).join("/") });
                translated.set(project, changes);
              }
              for (const [project, changes] of translated) {
                const group = groups.get(project) ?? [];
                group.push({ changes });
                groups.set(project, group);
              }
            }
            let directBytes = 0;
            for (const target of current.direct) {
              await this.validate(target);
              const { changes, rawBytes } = await this.folders().changes(
                target.project,
                target.baseline,
                33_554_432 - directBytes,
              );
              directBytes += rawBytes;
              const group = groups.get(target.project) ?? [];
              group.push({ changes, wholeFolder: true });
              groups.set(target.project, group);
            }
            const restores: Reference[] = [];
            for (const [project, operations] of groups) {
              // Project chat storage is already deep; a full digest pushes inverse journals past
              // bounded storage paths. 64 bits still separate one chat's targets.
              const root = join(
                this.root,
                createHash("sha256").update(project).digest("hex").slice(0, 16),
              );
              const filesystem = current.direct.some((target) => target.project === project);
              const loop = filesystem
                ? this.folders().loop(project, root)
                : new TaskLoop(project, root, this.requireGit());
              const proposal = await loop.prepareRewind(
                id,
                operations,
                268_435_456 - this.state.recordedBytes,
                (bytes) => this.reserve(bytes),
              );
              if (proposal.conflicts.length)
                throw new Error(
                  `Undo blocked by newer edits: ${proposal.conflicts.map((c) => c.path).join(", ")}`,
                );
              if (proposal.changes.length) {
                const entry = {
                  project,
                  root,
                  taskId: id,
                  operationId: proposal.id,
                  ...(await this.pin(project)),
                  ...(filesystem ? { filesystem: true } : {}),
                };
                restores.push(entry);
              }
            }
            current = { ...current, phase: "undoing", restores };
            await this.save({ ...this.state, latest: current });
          }
          // Recovery itself can write files, so preflight the other targets first.
          for (const entry of current.restores) {
            await this.validate(entry);
            const loop = this.loop(entry);
            const proposal = await loop.proposal(entry.taskId, entry.operationId);
            if (
              ["applying", "undoing", "recovery"].includes(proposal.status) ||
              (await loop.pendingOperation(entry.taskId))?.id === entry.operationId
            )
              await loop.verifyRecovery(proposal);
            else if (proposal.status === "prepared") await loop.verifyPrepared(proposal);
          }
          const resumed: typeof current.restores = [];
          let replaced = false;
          for (const entry of current.restores) {
            await this.validate(entry);
            const loop = this.loop(entry);
            let proposal = await loop.proposal(entry.taskId, entry.operationId);
            if (
              ["applying", "undoing", "recovery"].includes(proposal.status) ||
              (await loop.pendingOperation(entry.taskId))?.id === entry.operationId
            ) {
              await loop.execute(entry.taskId, entry.operationId, "recover");
              proposal = await loop.proposal(entry.taskId, entry.operationId);
            }
            if (proposal.status !== "failed") {
              resumed.push(entry);
              continue;
            }
            replaced = true;
            const replacement = await loop.prepareRewind(
              id,
              [
                {
                  changes: proposal.changes.map((change) => ({
                    ...change,
                    before: change.after,
                    after: change.before,
                  })),
                  // Direct-folder targets restore whole files, including permission-only
                  // changes; a three-way merge would drop those.
                  ...(entry.filesystem ? { wholeFolder: true } : {}),
                },
              ],
              268_435_456 - this.state.recordedBytes,
              (bytes) => this.reserve(bytes),
            );
            if (replacement.conflicts.length) throw new Error("Newer edits prevent resuming Undo");
            // The files already match the pre-turn state (for example after a manual checkout),
            // so nothing is left to apply. Applying an empty proposal would fail forever and keep
            // the chat blocked behind "Finish the interrupted Undo first".
            if (!replacement.changes.length) continue;
            resumed.push({
              ...entry,
              operationId: replacement.id,
              bytes: Buffer.byteLength(JSON.stringify(replacement)),
            });
          }
          if (replaced) {
            current = { ...current, restores: resumed };
            await this.save({
              ...this.state,
              latest: current,
            });
          }
          // Check every target before changing any of them. Each execution rechecks under its lock.
          for (const entry of current.restores) {
            const loop = this.loop(entry);
            const proposal = await loop.proposal(entry.taskId, entry.operationId);
            if (proposal.status === "prepared") await loop.verifyPrepared(proposal);
            else if (proposal.status !== "applied" && proposal.status !== "recovery")
              throw new Error("Undo needs recovery before it can continue");
          }
          for (const entry of current.restores) {
            const loop = this.loop(entry);
            let proposal = await loop.proposal(entry.taskId, entry.operationId);
            if (["applying", "recovery"].includes(proposal.status)) {
              await loop.execute(entry.taskId, entry.operationId, "recover");
              proposal = await loop.proposal(entry.taskId, entry.operationId);
            }
            if (proposal.status !== "applied")
              await loop.execute(entry.taskId, entry.operationId, "apply");
          }
          const restored = { ...current, phase: "restored" as const };
          await this.save({
            ...this.state,
            latest: restored,
            rewound: true,
            rewindPending: true,
            hidden: [...new Set([...this.state.hidden, ...current.sources])],
            ranges: [
              ...this.state.ranges,
              {
                runId: current.runId,
                from: current.before,
                to: end,
                ...(current.eventRunId === undefined
                  ? {}
                  : {
                      eventRunId: current.eventRunId,
                      eventFrom: current.eventStart,
                      eventTo: eventEnd,
                    }),
              },
            ],
          });
          return restored;
        },
      ),
    );
  }
}
