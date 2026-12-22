import { z } from "zod";

z.config({ jitless: true });

// Leave room for base64, names, text files and saved references in the 1 MiB draft.
export const MAX_CHAT_IMAGE_BYTES = 480 * 1024;
const MAX_CHAT_IMAGES_BYTES = 672 * 1024;
export const MAX_IMAGE_PIXELS = 32_000_000;
export const MAX_CHAT_ATTACHMENTS = 8;
export const attachmentName = z
  .string()
  .min(1)
  .max(255)
  .refine(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Names must be single-line labels.
    (name) => !/[/\\\u0000-\u001f\u007f]/.test(name),
    "File names cannot contain path separators or control characters",
  );

export function imageType(name: string, type: string) {
  const inferred = /\.png$/i.test(name)
    ? "image/png"
    : /\.jpe?g$/i.test(name)
      ? "image/jpeg"
      : undefined;
  if (type && inferred && type !== inferred) return undefined;
  if (type && !inferred && name.includes(".")) return undefined;
  return type === "image/png" || type === "image/jpeg" ? type : inferred;
}

/** Check the container and dimensions before asking a browser decoder to allocate pixels. */
export function imageHeader(bytes: Uint8Array, mimeType: string): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const fits = (w: number, h: number) =>
    w > 0 && h > 0 && w <= 16384 && h <= 16384 && w * h <= MAX_IMAGE_PIXELS;
  if (mimeType === "image/png")
    return (
      bytes.length >= 57 &&
      view.getUint32(0) === 0x89504e47 &&
      view.getUint32(4) === 0x0d0a1a0a &&
      view.getUint32(8) === 13 &&
      view.getUint32(12) === 0x49484452 &&
      view.getUint32(bytes.length - 8) === 0x49454e44 &&
      view.getUint32(bytes.length - 4) === 0xae426082 &&
      fits(view.getUint32(16), view.getUint32(20))
    );
  if (
    bytes.length < 32 ||
    view.getUint16(0) !== 0xffd8 ||
    view.getUint16(bytes.length - 2) !== 0xffd9
  )
    return false;
  for (let i = 2; i + 9 < bytes.length; ) {
    if (bytes[i++] !== 0xff) return false;
    while (bytes[i] === 0xff) i++;
    if (i + 8 >= bytes.length) return false;
    const marker = view.getUint8(i++);
    const length = view.getUint16(i);
    if (length < 2 || i + length > bytes.length) return false;
    if (marker >= 0xc0 && marker <= 0xc2)
      return length >= 8 && fits(view.getUint16(i + 5), view.getUint16(i + 3));
    i += length;
  }
  return false;
}

export function decodeImage(data: string) {
  const raw = atob(data);
  if (btoa(raw) !== data) throw new Error("Invalid base64");
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

export const chatImageSchema = z
  .strictObject({
    name: attachmentName,
    mimeType: z.enum(["image/png", "image/jpeg"]),
    data: z
      .string()
      .min(1)
      .max((MAX_CHAT_IMAGE_BYTES * 4) / 3),
    resized: z.literal(true).optional(),
  })
  .refine(({ name, mimeType, data }) => {
    if (!imageType(name, mimeType) || data.length > (MAX_CHAT_IMAGE_BYTES * 4) / 3) return false;
    try {
      const bytes = decodeImage(data);
      return bytes.length <= MAX_CHAT_IMAGE_BYTES && imageHeader(bytes, mimeType);
    } catch {
      return false;
    }
  }, "Could not attach image. Choose a valid PNG or JPEG up to 32 megapixels.");
export type ChatImage = z.infer<typeof chatImageSchema>;
export function imagesFit(images: readonly ChatImage[]) {
  return (
    images.reduce(
      (size, { data }) =>
        size + (data.length * 3) / 4 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0),
      0,
    ) <= MAX_CHAT_IMAGES_BYTES
  );
}
export const chatImagesSchema = z
  .array(chatImageSchema)
  .max(MAX_CHAT_ATTACHMENTS)
  .refine(imagesFit, "Could not attach images. Keep the combined size within 672 KiB.");
export function withinAttachmentLimit(message: {
  files?: unknown[] | undefined;
  references?: unknown[] | undefined;
  images?: unknown[] | undefined;
}) {
  return (
    (message.files?.length ?? 0) +
      (message.references?.length ?? 0) +
      (message.images?.length ?? 0) <=
    MAX_CHAT_ATTACHMENTS
  );
}
