import type { ChatImage } from "../bridge/index.js";
import { MAX_IMAGE_PIXELS } from "../bridge/index.js";
import type { RunView } from "../core/index.js";

/** Never trust browser decoding or MIME headers. Decode sequentially and discard the pixels. */
export async function validateImages(images: readonly ChatImage[] | undefined, run?: RunView) {
  if (!images?.length) return;
  if (run && !run.imageSupported)
    throw new Error(
      run.turns === 0 && (run.status === "queued" || run.status === "running")
        ? "Could not send images. Wait for the provider to connect and try again."
        : "Could not send images. Choose a provider and model that accept images.",
    );

  try {
    const { default: sharp } = await import("sharp");
    for (const image of images) {
      const decoder = sharp(Buffer.from(image.data, "base64"), {
        limitInputPixels: MAX_IMAGE_PIXELS,
        failOn: "warning",
      });
      const info = await decoder.metadata();
      if (image.mimeType !== `image/${info.format}` || (info.pages ?? 1) !== 1) throw new Error();
      await decoder.resize(1, 1).raw().toBuffer();
    }
  } catch {
    throw new Error("Could not read image. Choose a valid PNG or JPEG up to 32 megapixels.");
  }
}
