import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { readdir, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { z } from "zod";
import { TaskLoop, type TaskProposal } from "../core/index.js";
import { containedPath, privateDirectory, SHARED_FILE_MODE } from "../platform/index.js";
import { readRelayState, storageCode, writeRelayState } from "./relay-storage.js";

function canonicalizePath(path: string): string {
  const resolved = resolve(path);
  const tail: string[] = [];
  let current = resolved;
  for (;;) {
    try {
      const canonical = realpathSync(current);
      return tail.length ? join(canonical, ...tail.reverse()) : canonical;
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolved;
      tail.push(basename(current));
      current = parent;
    }
  }
}

function expandedPaths(paths: readonly string[]): string[] {
  const expanded = new Set<string>();
  for (const path of paths) {
    expanded.add(resolve(path));
    expanded.add(canonicalizePath(path));
  }
  return [...expanded];
}

const digest = (data: string) =>
  createHash("sha256").update(Buffer.from(data, "base64")).digest("hex");
const file = z.strictObject({
  path: z.string().min(1).max(32_768),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  mode: z.enum(["100644", "100755"]),
  permissions: z.number().int().min(0).max(511),
});
const manifest = z.array(file).max(10_000);
const blob = z.strictObject({ data: z.string().max(44_739_244) });
const blobLimit = 44_739_344;
const baselineName = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/;
const blobName = /^([a-f0-9]{64})\.json$/;
type FolderGit = ReturnType<typeof TaskLoop.folderGit>;

/** Content-addressed private preimages shared across direct checkpoints, never repository copies. */
export class FolderCheckpoints {
  constructor(
    readonly root: string,
    private git: FolderGit,
    private exclude: string[],
  ) {}
  loop(project: string, root = this.root): TaskLoop {
    const excluded = expandedPaths(this.exclude);
    const targets = expandedPaths([project]);
    if (
      excluded.some((entry) =>
        targets.some((target) => containedPath(entry.toLowerCase(), target.toLowerCase())),
      )
    )
      throw new Error("Direct snapshots cannot target Code60's private state");
    return new TaskLoop(project, root, this.git, undefined, excluded);
  }
  async capture(
    project: string,
    availableBytes: number,
    availableRawBytes: number,
    reserve: (bytes: number) => Promise<void>,
  ) {
    const files = await this.loop(project).snapshotFolder(availableRawBytes);
    const records: z.infer<typeof file>[] = [];
    const missing = new Map<string, { data: string }>();
    let rawBytes = 0;
    for (const [path, value] of files) {
      const hash = digest(value.data);
      rawBytes += Buffer.byteLength(value.data, "base64");
      records.push({
        path,
        hash,
        mode: value.mode,
        permissions: value.permissions ?? SHARED_FILE_MODE,
      });
      try {
        const saved = blob.parse(await readRelayState(join(this.root, `${hash}.json`), blobLimit));
        if (digest(saved.data) !== hash) throw new Error("Direct checkpoint content changed");
      } catch (cause) {
        if (storageCode(cause) !== "ENOENT") throw cause;
        missing.set(hash, { data: value.data });
      }
    }
    const manifestBytes = Buffer.byteLength(JSON.stringify(records));
    if (manifestBytes > 4_194_304) throw new Error("Direct snapshot file listing is too large");
    const bytes =
      manifestBytes +
      [...missing.values()].reduce(
        (sum, value) => sum + Buffer.byteLength(JSON.stringify(value)),
        0,
      );
    if (bytes > availableBytes) throw new Error("Direct checkpoint storage limit reached");
    // Charge durable quota before writing anything, including failed/interrupted captures.
    await reserve(bytes);
    await privateDirectory(this.root);
    for (const [hash, value] of missing)
      await writeRelayState(join(this.root, `${hash}.json`), value, undefined, blobLimit);
    const id = randomUUID();
    await writeRelayState(join(this.root, `${id}.json`), records, undefined, 4_194_304);
    return { baseline: id, bytes, rawBytes };
  }
  /**
   * Deletes baseline manifests not in `keep` and blobs that no kept manifest lists, touching only
   * uuid and sha256-hex file names. Returns the bytes `capture` charged for exactly the files
   * deleted. Unreadable files are left alone and not counted; if any kept manifest cannot be read,
   * no blob is deleted, because its references are unknown. Blobs are only checked when `full` is
   * set or a baseline was deleted, since that means reading every kept manifest.
   */
  async collect(
    keep: ReadonlySet<string>,
    full = false,
    images: ReadonlySet<string> = new Set(),
  ): Promise<number> {
    let names: string[];
    try {
      names = await readdir(this.root);
    } catch (cause) {
      if (storageCode(cause) === "ENOENT") return 0;
      throw cause;
    }
    const charged = async (name: string, schema: z.ZodType, limit: number) => {
      try {
        const value = await readRelayState(join(this.root, name), limit);
        schema.parse(value);
        return { value, bytes: Buffer.byteLength(JSON.stringify(value)) };
      } catch {
        return undefined;
      }
    };
    const remove = async (name: string, bytes: number) => {
      try {
        await unlink(join(this.root, name));
        return bytes;
      } catch (cause) {
        if (storageCode(cause) === "ENOENT") return 0;
        throw cause;
      }
    };
    let freed = 0;
    let dropped = full;
    const baselines = names.flatMap((name) => baselineName.exec(name)?.[1] ?? []);
    for (const id of baselines) {
      if (keep.has(id)) continue;
      const saved = await charged(`${id}.json`, manifest, 4_194_304);
      if (saved) freed += await remove(`${id}.json`, saved.bytes);
      dropped = true;
    }
    if (!dropped) return freed;
    const kept = new Set(images);
    for (const id of baselines) {
      if (!keep.has(id)) continue;
      const saved = await charged(`${id}.json`, manifest, 4_194_304);
      if (!saved) return freed;
      for (const record of saved.value as z.infer<typeof manifest>) kept.add(record.hash);
    }
    for (const name of names) {
      const hash = blobName.exec(name)?.[1];
      if (!hash || kept.has(hash)) continue;
      const saved = await charged(name, blob, blobLimit);
      if (saved) freed += await remove(name, saved.bytes);
    }
    return freed;
  }
  /** Image Undo uses the same private, quota-accounted blobs as direct file preimages. */
  async saveImage(data: string, reserve: (bytes: number) => Promise<void>) {
    const hash = digest(data);
    try {
      await this.readImage(hash);
    } catch (cause) {
      if (storageCode(cause) !== "ENOENT") throw cause;
      await reserve(Buffer.byteLength(JSON.stringify({ data })));
      await privateDirectory(this.root);
      await writeRelayState(join(this.root, `${hash}.json`), { data }, undefined, blobLimit);
    }
    return hash;
  }
  async readImage(hash: string) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Invalid checkpoint image");
    const saved = blob.parse(await readRelayState(join(this.root, `${hash}.json`), 1_048_576));
    if (digest(saved.data) !== hash)
      throw new Error("Could not restore image. The saved copy has changed.");
    return saved.data;
  }
  async changes(
    project: string,
    baseline: string,
    availableRawBytes = 33_554_432,
  ): Promise<{ changes: TaskProposal["changes"]; rawBytes: number }> {
    z.uuid().parse(baseline);
    const records = manifest.parse(
      await readRelayState(join(this.root, `${baseline}.json`), 4_194_304),
    );
    const before = new Map<string, NonNullable<TaskProposal["changes"][number]["before"]>>();
    let rawBytes = 0;
    for (const record of records) {
      const value = blob.parse(
        await readRelayState(join(this.root, `${record.hash}.json`), blobLimit),
      );
      if (digest(value.data) !== record.hash) throw new Error("Direct checkpoint content changed");
      rawBytes += Buffer.byteLength(value.data, "base64");
      if (rawBytes > 33_554_432) throw new Error("Direct checkpoint preimage exceeds 32 MiB");
      if (before.has(record.path)) throw new Error("Duplicate direct checkpoint file");
      before.set(record.path, {
        data: value.data,
        mode: record.mode,
        permissions: record.permissions,
      });
    }
    const after = await this.loop(project).snapshotFolder(availableRawBytes);
    const changes: TaskProposal["changes"] = [];
    for (const path of new Set([...before.keys(), ...after.keys()])) {
      const original = before.get(path) ?? null;
      const current = after.get(path) ?? null;
      if (
        original?.data === current?.data &&
        original?.mode === current?.mode &&
        original?.permissions === current?.permissions
      )
        continue;
      changes.push({ id: randomUUID(), path, before: original, after: current });
    }
    return {
      changes,
      rawBytes: [...after.values()].reduce(
        (sum, value) => sum + Buffer.byteLength(value.data, "base64"),
        0,
      ),
    };
  }
}
