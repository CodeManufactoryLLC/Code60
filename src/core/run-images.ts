import { createHash, randomUUID } from "node:crypto";
import * as fsPromises from "node:fs/promises";
import { join } from "node:path";
import { SHOWN_IMAGE_LIMITS, type ShownImageType, shownImageType } from "../contracts/index.js";
import {
  atomicReplace,
  PRIVATE_FILE_MODE,
  privateDirectory,
  writePrivateFile,
} from "../platform/index.js";

/** An image ready to show: checked, decoded once, and within the display limits. */
export interface ShownImage {
  mimeType: ShownImageType;
  data: Buffer;
  width: number;
  height: number;
  resized?: true;
}

/** Why an image is not shown, in words the agent is given. */
export class ShownImageError extends Error {
  override name = "ShownImageError";
}

const NOT_AN_IMAGE = "Could not show the image. Use a PNG, JPEG, GIF or WebP file.";
const TOO_LARGE = `Could not show the image. It is larger than ${SHOWN_IMAGE_LIMITS.sourceBytes / 1024 / 1024} MiB.`;
const UNREADABLE = `Could not show the image. It is damaged or larger than ${SHOWN_IMAGE_LIMITS.pixels / 1_000_000} megapixels.`;

const SHARP_FORMATS: Record<ShownImageType, string> = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/**
 * Checks an image by its signature and by decoding it, never by a name or a declared type, and
 * downscales one that is too large to display. Animated GIF and WebP keep their animation only
 * when they already fit; a downscaled one shows its first frame as WebP.
 */
export async function prepareShownImage(bytes: Uint8Array): Promise<ShownImage> {
  const mimeType = shownImageType(bytes);
  if (!mimeType) throw new ShownImageError(NOT_AN_IMAGE);
  if (bytes.length > SHOWN_IMAGE_LIMITS.sourceBytes) throw new ShownImageError(TOO_LARGE);
  const { default: sharp } = await import("sharp");
  const options = { limitInputPixels: SHOWN_IMAGE_LIMITS.pixels, failOn: "error" as const };
  let width: number;
  let height: number;
  try {
    const decoder = sharp(bytes, options);
    const info = await decoder.metadata();
    if (info.format !== SHARP_FORMATS[mimeType] || !info.width || !info.height) throw new Error();
    width = info.width;
    height = info.pageHeight ?? info.height;
    // Decode every pixel once, so a damaged file is refused here and not in the browser.
    await decoder.resize(1, 1).raw().toBuffer();
  } catch {
    throw new ShownImageError(UNREADABLE);
  }
  const data = Buffer.from(bytes);
  if (
    data.length <= SHOWN_IMAGE_LIMITS.storedBytes &&
    Math.max(width, height) <= SHOWN_IMAGE_LIMITS.side
  )
    return { mimeType, data, width, height };

  const still = mimeType === "image/png" || mimeType === "image/jpeg";
  let scale = Math.min(1, SHOWN_IMAGE_LIMITS.side / Math.max(width, height));
  for (let attempt = 0; attempt < 8; attempt++) {
    const target = {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
    };
    // Past the first tries a PNG becomes WebP too: a large screenshot may not fit as PNG.
    const format = still && attempt < 3 ? mimeType : "image/webp";
    const pipeline = sharp(bytes, options).resize({ ...target, fit: "fill" });
    try {
      const output =
        format === "image/png"
          ? await pipeline.png({ compressionLevel: 9, palette: attempt > 0 }).toBuffer()
          : format === "image/jpeg"
            ? await pipeline.jpeg({ quality: 85, mozjpeg: true }).toBuffer()
            : await pipeline.webp({ quality: 82 }).toBuffer();
      if (output.length <= SHOWN_IMAGE_LIMITS.storedBytes)
        return { mimeType: format, data: output, ...target, resized: true };
      scale *= Math.min(0.8, Math.sqrt(SHOWN_IMAGE_LIMITS.storedBytes / output.length) * 0.95);
    } catch {
      throw new ShownImageError(UNREADABLE);
    }
  }
  throw new ShownImageError(TOO_LARGE);
}

/** A saved image, as the browser reads it. */
interface StoredImage {
  mimeType: ShownImageType;
  /** Base64. */
  data: string;
}

/**
 * The private, content-addressed copies of shown images. Each is written once under the SHA-256
 * of its bytes and never changes, so a read checks the hash and the signature again.
 */
export interface ShownImageStore {
  put(image: Pick<ShownImage, "data">): Promise<string>;
  read(sha256: string): Promise<StoredImage | undefined>;
}

const IMAGE_NAME = /^[a-f0-9]{64}$/;

export function shownImageStore(dir: string): ShownImageStore {
  const path = (sha256: string) => join(dir, sha256.slice(0, 2), sha256);
  const writes = new Map<string, Promise<void>>();
  return {
    async put({ data }) {
      const sha256 = createHash("sha256").update(data).digest("hex");
      const pending = writes.get(sha256);
      if (pending) {
        await pending;
        return sha256;
      }
      const write = (async () => {
        const target = path(sha256);
        // The name is the content, so a file that is already there is already right.
        if (
          await fsPromises.stat(target).then(
            () => true,
            () => false,
          )
        )
          return;
        await privateDirectory(dir);
        await privateDirectory(join(dir, sha256.slice(0, 2)));
        const tmp = join(dir, sha256.slice(0, 2), `${randomUUID()}.tmp`);
        try {
          await writePrivateFile(tmp, data.toString("base64"), {
            mode: PRIVATE_FILE_MODE,
            flag: "wx",
            // An image belongs to its turn, and is flushed with it.
            durable: true,
          });
          await atomicReplace(tmp, target);
        } catch (error) {
          await fsPromises.rm(tmp, { force: true });
          throw error;
        }
      })();
      writes.set(sha256, write);
      try {
        await write;
      } finally {
        writes.delete(sha256);
      }
      return sha256;
    },
    async read(sha256) {
      if (!IMAGE_NAME.test(sha256)) return undefined;
      // A read while the image is still being written waits for it.
      await writes.get(sha256)?.catch(() => {});
      let text: string;
      try {
        text = await fsPromises.readFile(path(sha256), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
      const bytes = Buffer.from(text, "base64");
      const mimeType = shownImageType(bytes);
      if (!mimeType || createHash("sha256").update(bytes).digest("hex") !== sha256)
        throw new Error("Could not read the image. The saved copy has changed.");
      return { mimeType, data: text };
    },
  };
}
