/**
 * Images an agent shows in its own chat turn: an ACP `image` content block it sent, or a file it
 * named with `code60_show_image`. The bytes are kept privately beside the chat under their
 * SHA-256; the run's event names only that hash, so titles, memory, briefs, reviews, telemetry
 * and exports never see them.
 *
 * This file must not construct Zod schemas; `index.ts` enables jitless mode before it builds them.
 */

export const SHOWN_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type ShownImageType = (typeof SHOWN_IMAGE_TYPES)[number];

export const SHOWN_IMAGE_LIMITS = {
  /** The largest file or decoded image block Code60 reads. */
  sourceBytes: 5 * 1024 * 1024,
  /** A larger image is downscaled and re-encoded until it fits, for display. */
  storedBytes: 1024 * 1024,
  /** The longest side of a displayed image, in pixels. */
  side: 2560,
  /** The most pixels Code60 decodes from one image. */
  pixels: 32_000_000,
  /** Images one turn may show; later ones are refused. */
  perTurn: 8,
  /** Characters of a caption. */
  caption: 200,
  /** Characters of a path given to `code60_show_image`. */
  path: 4096,
} as const;

/** The format the bytes are, by signature only. A file's name or a declared MIME type is ignored. */
export function shownImageType(bytes: Uint8Array): ShownImageType | undefined {
  const at = (offset: number, ...values: number[]) =>
    values.every((value, index) => bytes[offset + index] === value);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  // "GIF87a" or "GIF89a".
  if (at(0, 0x47, 0x49, 0x46, 0x38) && (at(4, 0x37, 0x61) || at(4, 0x39, 0x61))) return "image/gif";
  // "RIFF" <size> "WEBP".
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return undefined;
}

/** A caption as shown: one line of plain text, trimmed and shortened. Empty means none. */
export function shownImageCaption(caption: unknown): string | undefined {
  if (typeof caption !== "string") return undefined;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: A caption is one line of plain text.
  const line = caption.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (!line) return undefined;
  return [...line].slice(0, SHOWN_IMAGE_LIMITS.caption).join("");
}

export const SHOW_IMAGE_SERVER_NAME = "code60-images";
export const SHOW_IMAGE_TOOL_NAME = "code60_show_image";

export const SHOW_IMAGE_TOOL = {
  name: SHOW_IMAGE_TOOL_NAME,
  title: "Show an image in the chat",
  description: `Shows an image file inline in your current turn of this chat, so the person sees it without opening the file, for example a screenshot you took. The file must be inside your working folder (or, in a project chat, its project folder): give a path relative to your working folder, or an absolute path. PNG, JPEG, GIF and WebP up to ${SHOWN_IMAGE_LIMITS.sourceBytes / 1024 / 1024} MiB; at most ${SHOWN_IMAGE_LIMITS.perTurn} images a turn. Returns only whether it was shown, never the image.`,
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      path: {
        type: "string",
        minLength: 1,
        maxLength: SHOWN_IMAGE_LIMITS.path,
        description:
          "The image file, relative to your working folder or absolute inside it. No URLs.",
      },
      caption: {
        type: "string",
        maxLength: SHOWN_IMAGE_LIMITS.caption,
        description: "A short line saying what the image shows. Optional.",
      },
    },
    required: ["path"],
  },
} as const;

/** What `code60_show_image` returns once the image is in the chat. */
export const SHOWN_IMAGE_RESULT = "Shown in the chat.";

/** The catalog text of the image tool, one tool per line as `name: description`. */
export const renderShowImageToolText = (): string =>
  `${SHOW_IMAGE_TOOL.name}: ${SHOW_IMAGE_TOOL.description}`;
