import { randomBytes } from "node:crypto";
import { lstat, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it, onTestFinished } from "vitest";
import { SHOWN_IMAGE_LIMITS } from "../contracts/index.js";
import { flushPrivateWrites, hostPlatform } from "../platform/index.js";
import { prepareShownImage, ShownImageError, shownImageStore } from "./run-images.js";

const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: "teal" } })
    .png()
    .toBuffer();

/** A noisy image that does not compress, so it is large on disk. */
const noisy = (width: number, height: number) => {
  const pixels = randomBytes(width * height * 3);
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
};

async function folder() {
  const dir = await mkdtemp(join(tmpdir(), "code60-shown-images-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

describe("prepareShownImage", () => {
  it("keeps an image that already fits, as it is", async () => {
    const data = await png(40, 20);
    const image = await prepareShownImage(data);
    expect(image).toMatchObject({ mimeType: "image/png", width: 40, height: 20 });
    expect(image.resized).toBeUndefined();
    expect(image.data.equals(data)).toBe(true);
  });

  it("accepts GIF and WebP by signature", async () => {
    const base = sharp({ create: { width: 8, height: 6, channels: 3, background: "red" } });
    expect((await prepareShownImage(await base.clone().gif().toBuffer())).mimeType).toBe(
      "image/gif",
    );
    expect((await prepareShownImage(await base.clone().webp().toBuffer())).mimeType).toBe(
      "image/webp",
    );
  });

  it("downscales an image larger than the display limits", async () => {
    const image = await prepareShownImage(await png(4000, 1000));
    expect(image.resized).toBe(true);
    expect(Math.max(image.width, image.height)).toBeLessThanOrEqual(SHOWN_IMAGE_LIMITS.side);
    expect(image.width / image.height).toBeCloseTo(4, 1);
    expect(image.data.length).toBeLessThanOrEqual(SHOWN_IMAGE_LIMITS.storedBytes);
    expect((await sharp(image.data).metadata()).width).toBe(image.width);
  });

  it("re-encodes an image too large on disk until it fits", async () => {
    const data = await noisy(1200, 900);
    expect(data.length).toBeGreaterThan(SHOWN_IMAGE_LIMITS.storedBytes);
    const image = await prepareShownImage(data);
    expect(image.resized).toBe(true);
    expect(image.data.length).toBeLessThanOrEqual(SHOWN_IMAGE_LIMITS.storedBytes);
  });

  it("refuses a wrong signature, a damaged image and an oversized one", async () => {
    await expect(prepareShownImage(new TextEncoder().encode("not an image"))).rejects.toThrow(
      new ShownImageError("Could not show the image. Use a PNG, JPEG, GIF or WebP file."),
    );
    const damaged = Buffer.from(await png(40, 20)).subarray(0, 40);
    await expect(prepareShownImage(damaged)).rejects.toThrow(/damaged/);
    const oversized = Buffer.concat([
      await png(4, 4),
      Buffer.alloc(SHOWN_IMAGE_LIMITS.sourceBytes),
    ]);
    await expect(prepareShownImage(oversized)).rejects.toThrow(/larger than 5 MiB/);
  });
});

describe("shownImageStore", () => {
  it("keeps each image once under its hash, privately, and reads it back", async () => {
    const dir = await folder();
    const store = shownImageStore(dir);
    const data = await png(10, 10);
    const [first, second] = await Promise.all([store.put({ data }), store.put({ data })]);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(second).toBe(first);
    const files = await readdir(join(dir, first.slice(0, 2)));
    expect(files).toEqual([first]);
    const file = join(dir, first.slice(0, 2), first);
    expect(hostPlatform().ownerOnly(file, await lstat(file))).toBe(true);
    // A fresh store, as after a restart, reads the same image.
    expect(await shownImageStore(dir).read(first)).toEqual({
      mimeType: "image/png",
      data: data.toString("base64"),
    });
  });

  it("leaves a shown image for the turn flush, which flushes it once (#1162)", async () => {
    const dir = await folder();
    await flushPrivateWrites();
    const store = shownImageStore(dir);
    const data = await png(12, 10);
    const sha = await store.put({ data });
    await store.put({ data });
    const flushed = await flushPrivateWrites();
    expect(flushed.files).toEqual([join(dir, sha.slice(0, 2), sha)]);
    expect(flushed.failures).toEqual([]);
    expect(await flushPrivateWrites()).toEqual({ files: [], directories: [], failures: [] });
  });

  it("reads nothing for an unknown or invalid hash and refuses a changed copy", async () => {
    const dir = await folder();
    const store = shownImageStore(dir);
    expect(await store.read("f".repeat(64))).toBeUndefined();
    expect(await store.read("../escape")).toBeUndefined();
    const sha = await store.put({ data: await png(10, 10) });
    const file = join(dir, sha.slice(0, 2), sha);
    const other = (await png(11, 10)).toString("base64");
    expect(await readFile(file, "utf8")).not.toBe(other);
    await writeFile(file, other);
    await expect(store.read(sha)).rejects.toThrow("The saved copy has changed.");
  });
});
