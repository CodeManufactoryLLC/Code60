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
 * many. Only a successful post or the sender's own withdrawal (`drop`) removes one.
 *
 * What is held is written to the file in the background: each change is in memory at once and
 * in the file once the write that follows it has renamed its temporary file into place (one or
 * two rewrites of the file later, a few milliseconds for a small file). From then on it lasts a
 * crash of the process. It lasts a power loss once it has been flushed to the drive: that
 * happens when the next agent turn ends, with that turn's own files, and at a clean quit (#1162).
 */
export class HeldMail {
  private readonly held = new Map<OwnerAddress, HeldPost[]>();
  private writing: Promise<void> = Promise.resolve();
  private loaded = false;
  /** Set once the file was read: until then what it holds is not known. */
  private ready = false;
  /** Withdrawals made before the file was read, applied to what it held too. */
  private readonly earlyDrops: { to: OwnerAddress; match: (post: HeldPost) => boolean }[] = [];
  /** Why the file must not be replaced in this process, once that is so. */
  private keepFile: string | undefined;
  private writeQueued = false;

  constructor(private readonly path: string) {}

  /** Keeps a post for later, after what already waits for the same receiver. */
  hold(to: OwnerAddress, post: HeldPost): void {
    const list = this.held.get(to) ?? [];
    list.push({ ...post });
    this.held.set(to, list);
    this.save();
  }

  /**
   * Whether anything is held for the receiver (with that key prefix, when given). True until the
   * file was read, so a new result waits behind what an earlier process held.
   */
  has(to: OwnerAddress, keyPrefix = ""): boolean {
    if (!this.ready) return true;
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
   * Nothing goes before the file was read, so nothing goes ahead of what it holds.
   */
  flush(to: OwnerAddress, take: (post: HeldPost) => boolean): void {
    if (!this.ready) return;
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

  /**
   * The sender withdrew them: the posts held for the receiver that `match` picks are dropped.
   * Returns how many were dropped from memory.
   */
  drop(to: OwnerAddress, match: (post: HeldPost) => boolean = () => true): number {
    if (!this.ready) this.earlyDrops.push({ to, match });
    const list = this.held.get(to);
    if (!list) return 0;
    const kept = list.filter((post) => !match(post));
    if (kept.length === list.length) return 0;
    if (kept.length) this.held.set(to, kept);
    else this.held.delete(to);
    this.save();
    return list.length - kept.length;
  }

  /**
   * Reads what an earlier process held, ahead of anything held since; saves wait for it, so none
   * replaces the file before it was read. A file that does not parse, or is of a newer format, is
   * moved aside under another name. A file that could not be read, or moved aside, is left as it
   * is: what is held then lasts only this process.
   */
  load(): Promise<void> {
    if (this.loaded) return this.writing;
    this.loaded = true;
    this.writing = this.writing.then(() => this.read());
    return this.writing;
  }

  private async read(): Promise<void> {
    let saved: z.infer<typeof heldSchema>["held"] = [];
    try {
      // A file that is not JSON (or not UTF-8) is bad content; any other failure is reading it.
      const text = await readPrivateJson(this.path, READ_LIMIT).catch((cause: unknown) => {
        if (cause instanceof SyntaxError) return cause;
        if (cause instanceof Error && cause.message === "Invalid private state encoding")
          return new SyntaxError(cause.message);
        throw cause;
      });
      const parsed = text instanceof SyntaxError ? undefined : heldSchema.safeParse(text);
      if (parsed?.success) saved = parsed.data.held;
      else await this.setAside(text instanceof SyntaxError ? text.message : "unknown format");
    } catch (cause) {
      if (fileCode(cause) !== "ENOENT") {
        this.keepFile = `it could not be read (${message(cause)})`;
        warn(
          `Held worker results at ${this.path} could not be read and were left there: ${message(cause)}. Results held from now on last only until Code60 stops.`,
        );
      }
    } finally {
      this.ready = true;
    }
    const later = new Map(this.held);
    this.held.clear();
    for (const { to, ...post } of saved) {
      const list = this.held.get(to) ?? [];
      list.push(post);
      this.held.set(to, list);
    }
    for (const [to, posts] of later) this.held.set(to, [...(this.held.get(to) ?? []), ...posts]);
    for (const { to, match } of this.earlyDrops.splice(0)) this.drop(to, match);
  }

  /** Moves a file that does not parse aside, so the next save does not replace it. */
  private async setAside(why: string): Promise<void> {
    const aside = `${this.path}.unreadable-${randomUUID()}`;
    try {
      await atomicReplace(this.path, aside);
      warn(
        `Held worker results at ${this.path} could not be read (${why}) and were moved to ${aside}`,
      );
    } catch (cause) {
      this.keepFile = "it could not be moved aside";
      warn(
        `Held worker results at ${this.path} could not be read (${why}) and could not be moved aside (${message(cause)}); the file is left as it is, and results held from now on last only until Code60 stops`,
      );
    }
  }

  /** Resolves once every change so far was written; tests wait on it, since writes run behind. */
  saved(): Promise<void> {
    return this.writing;
  }

  private save(): void {
    const path = this.path;
    // The first save reads the file before it replaces it.
    void this.load();
    // One write waiting is enough: it writes what is held when it runs, so a burst of changes
    // costs one rewrite of the file, not one per change.
    if (this.writeQueued) return;
    this.writeQueued = true;
    this.writing = this.writing.then(async () => {
      this.writeQueued = false;
      if (this.keepFile) return;
      const held = [...this.held].flatMap(([to, posts]) => posts.map((post) => ({ to, ...post })));
      const data = `${JSON.stringify({ version: HELD_MAIL_FORMAT, held })}\n`;
      const temporary = join(dirname(path), `${randomUUID()}.tmp`);
      try {
        await privateDirectory(dirname(path));
        // Flushed to the drive when the next agent turn ends, with that turn's own files.
        await writePrivateFile(temporary, data, {
          flag: "wx",
          mode: PRIVATE_FILE_MODE,
          durable: true,
        });
        await atomicReplace(temporary, path);
      } catch (cause) {
        await rm(temporary, { force: true }).catch(() => {});
        warn(`Held worker results could not be saved: ${message(cause)}`);
      }
    });
  }
}

const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const warn = (text: string) => process.emitWarning(text, { code: "CODE60_MAILBOX" });
