import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { type OwnerAddress, ownerAddressSchema } from "../../bridge/index.js";
import {
  atomicReplace,
  fileCode,
  PRIVATE_FILE_MODE,
  privateDirectory,
  readPrivateJson,
  writePrivateFile,
} from "../../platform/index.js";

/** One worker result or stall notice the mailbox refused for now, as it is posted. */
export interface HeldPost {
  route: "worker.updates" | "worker.stall";
  key: string;
  text: string;
}

/** Stamped in `held-mail.json` as `version`; registered as `held-mail` in `contracts/versions.ts`. */
const HELD_MAIL_FORMAT = 1;

const heldSchema = z.object({
  version: z.literal(HELD_MAIL_FORMAT),
  held: z.array(
    z.object({
      to: ownerAddressSchema,
      route: z.enum(["worker.updates", "worker.stall"]),
      key: z.string(),
      text: z.string(),
    }),
  ),
});

/** The file is read whole at start; a mailbox refusing for long can leave a lot in it. */
const READ_LIMIT = 256 * 1_048_576;

/**
 * Worker results and stall notices the mailbox refused for now (not started, off or full), kept
 * per receiver in acceptance order until a post takes them. Nothing is dropped for being old or
 * many, and with a file they last a restart: the mailbox posts them again when it starts. Only
 * the sender's own withdrawal (`drop`) or a successful post removes one.
 */
export class HeldMail {
  private readonly held = new Map<OwnerAddress, HeldPost[]>();
  private writing: Promise<void> = Promise.resolve();
  private loaded = false;
  private writeQueued = false;

  /** Without a file, the held mail lasts only as long as this process. */
  constructor(private readonly path?: string) {}

  /** Keeps a post for later, after what already waits for the same receiver. */
  hold(to: OwnerAddress, post: HeldPost): void {
    const list = this.held.get(to) ?? [];
    list.push({ ...post });
    this.held.set(to, list);
    this.save();
  }

  /** Whether anything is held for the receiver (with that key prefix, when given). */
  has(to: OwnerAddress, keyPrefix = ""): boolean {
    return !!this.held.get(to)?.some((post) => post.key.startsWith(keyPrefix));
  }

  /** What is held for the receiver, oldest first. */
  waiting(to: OwnerAddress): readonly HeldPost[] {
    return this.held.get(to) ?? [];
  }

  /** Every receiver something is held for. */
  receivers(): OwnerAddress[] {
    return [...this.held.keys()];
  }

  /**
   * Hands what is held for the receiver to `take`, oldest first. `take` returns true when the
   * post is done with (posted, or no longer wanted) and false to stop: the rest keeps its order.
   */
  flush(to: OwnerAddress, take: (post: HeldPost) => boolean): void {
    const list = this.held.get(to);
    if (!list?.length) return;
    let taken = 0;
    for (const post of list) {
      if (!take(post)) break;
      taken += 1;
    }
    if (!taken) return;
    // A post taken above may have held something new meanwhile; that stays.
    list.splice(0, taken);
    if (!list.length) this.held.delete(to);
    this.save();
  }

  /** The sender withdrew them: the posts held for the receiver that `match` picks are dropped. */
  drop(to: OwnerAddress, match: (post: HeldPost) => boolean = () => true): void {
    const list = this.held.get(to);
    if (!list) return;
    const kept = list.filter((post) => !match(post));
    if (kept.length === list.length) return;
    if (kept.length) this.held.set(to, kept);
    else this.held.delete(to);
    this.save();
  }

  /**
   * Reads what an earlier process held, ahead of anything held since; saves wait for it, so none
   * replaces the file before it was read. An unreadable file, or one of a newer format, is
   * reported and kept aside under another name.
   */
  load(): Promise<void> {
    if (!this.path || this.loaded) return this.writing;
    this.loaded = true;
    this.writing = this.writing.then(() => this.read());
    return this.writing;
  }

  private async read(): Promise<void> {
    if (!this.path) return;
    let saved: z.infer<typeof heldSchema>["held"] = [];
    try {
      saved = heldSchema.parse(await readPrivateJson(this.path, READ_LIMIT)).held;
    } catch (cause) {
      if (fileCode(cause) !== "ENOENT") {
        const aside = `${this.path}.unreadable-${randomUUID()}`;
        await atomicReplace(this.path, aside).catch(() => {});
        process.emitWarning(
          `Held worker results could not be read and were kept at ${aside}: ${cause instanceof Error ? cause.message : String(cause)}`,
          { code: "CODE60_MAILBOX" },
        );
      }
    }
    if (!saved.length) return;
    const later = new Map(this.held);
    this.held.clear();
    for (const { to, ...post } of saved) {
      const list = this.held.get(to) ?? [];
      list.push(post);
      this.held.set(to, list);
    }
    for (const [to, posts] of later) this.held.set(to, [...(this.held.get(to) ?? []), ...posts]);
  }

  /** Resolves once every change so far is on disk. */
  saved(): Promise<void> {
    return this.writing;
  }

  private save(): void {
    const path = this.path;
    if (!path) return;
    // The first save reads the file before it replaces it.
    void this.load();
    // One write waiting is enough: it writes what is held when it runs, so a burst of changes
    // costs one synced write, not one per change.
    if (this.writeQueued) return;
    this.writeQueued = true;
    this.writing = this.writing.then(async () => {
      this.writeQueued = false;
      const held = [...this.held].flatMap(([to, posts]) => posts.map((post) => ({ to, ...post })));
      const data = `${JSON.stringify({ version: HELD_MAIL_FORMAT, held })}\n`;
      const temporary = join(dirname(path), `${randomUUID()}.tmp`);
      try {
        await privateDirectory(dirname(path));
        await writePrivateFile(temporary, data, { flag: "wx", mode: PRIVATE_FILE_MODE });
        await atomicReplace(temporary, path);
      } catch (cause) {
        await rm(temporary, { force: true }).catch(() => {});
        process.emitWarning(
          `Held worker results could not be saved: ${cause instanceof Error ? cause.message : String(cause)}`,
          { code: "CODE60_MAILBOX" },
        );
      }
    });
  }
}
