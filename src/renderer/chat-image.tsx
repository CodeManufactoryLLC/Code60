import { useEffect, useLayoutEffect, useState } from "react";
import {
  type ChatImage,
  chatImageSchema,
  decodeImage,
  imageHeader,
  imageType,
  MAX_CHAT_IMAGE_BYTES,
  type ShownImageRead,
} from "../bridge/index.js";
import type { PickedFile } from "./chat-files.js";
import { Modal } from "./modal.js";
import type { ShownImageBlock } from "./transcript.js";

const MAX_SOURCE_BYTES = 24 * 1024 * 1024;
const invalid = "Choose a valid PNG or JPEG up to 24 MiB and 32 megapixels.";

function encode(bytes: Uint8Array) {
  let text = "";
  for (let start = 0; start < bytes.length; start += 8192)
    text += String.fromCharCode(...bytes.subarray(start, start + 8192));
  return btoa(text);
}

async function resize(bitmap: ImageBitmap, mimeType: string) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new Error();
  let scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
  for (let attempt = 0; attempt < 6; attempt++) {
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, mimeType, 0.88),
    );
    if (!blob || blob.type !== mimeType) throw new Error();
    if (blob.size <= MAX_CHAT_IMAGE_BYTES) return new Uint8Array(await blob.arrayBuffer());
    scale *= Math.min(0.8, Math.sqrt(MAX_CHAT_IMAGE_BYTES / blob.size) * 0.95);
  }
  throw new Error();
}

export async function readChatImage(file: PickedFile): Promise<ChatImage> {
  const mimeType = imageType(file.name, file.type ?? "");
  if (!mimeType || file.size > MAX_SOURCE_BYTES || !file.size) throw new Error(invalid);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length !== file.size || !imageHeader(bytes, mimeType)) throw new Error(invalid);
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mimeType }));
  try {
    const resized = bytes.length > MAX_CHAT_IMAGE_BYTES;
    const data = encode(resized ? await resize(bitmap, mimeType) : bytes);
    return chatImageSchema.parse({
      name: file.name,
      mimeType,
      data,
      ...(resized ? { resized: true } : {}),
    });
  } finally {
    bitmap.close();
  }
}

export function ImagePreview({ image }: { image: ChatImage }) {
  const [url, setUrl] = useState<string>();
  useLayoutEffect(() => {
    const bytes = decodeImage(image.data);
    const src = URL.createObjectURL(new Blob([bytes], { type: image.mimeType }));
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [image]);
  return <img src={url} width={48} height={48} alt={`Preview of ${image.name}`} />;
}

/** Reads a shown image's bytes by its hash. */
export type ReadShownImage = (sha256: string) => Promise<ShownImageRead | null>;

/** How a shown image reads before and instead of its pixels. */
export function shownImageLabel(image: Pick<ShownImageBlock, "caption">): string {
  return image.caption ?? "Image from the agent";
}

/** Loads one shown image into an object URL for as long as it is shown. */
function useShownImage(sha256: string, read: ReadShownImage | undefined) {
  const [state, setState] = useState<{ url?: string; error?: string }>({});
  useEffect(() => {
    if (!read) {
      setState({ error: "Image unavailable here." });
      return;
    }
    let live = true;
    let url: string | undefined;
    setState({});
    read(sha256)
      .then((result) => {
        if (!live) return;
        if (!result) {
          setState({ error: "This image is no longer saved." });
          return;
        }
        url = URL.createObjectURL(new Blob([decodeImage(result.data)], { type: result.mimeType }));
        setState({ url });
      })
      .catch(() => {
        if (live) setState({ error: "Could not load this image." });
      });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [sha256, read]);
  return state;
}

/**
 * An image an agent showed, inline in its turn. The caption is untrusted agent text: it is the
 * alt text and the visible caption, rendered only as text. Activating the image opens it larger.
 */
export function ShownImage({
  image,
  read,
  eventIndex,
}: {
  image: ShownImageBlock;
  read: ReadShownImage | undefined;
  eventIndex?: number | undefined;
}) {
  const { url, error } = useShownImage(image.sha256, read);
  const [open, setOpen] = useState(false);
  const label = shownImageLabel(image);
  return (
    <figure className="chat-shown-image" data-event-index={eventIndex}>
      {url ? (
        <button
          type="button"
          className="chat-shown-image-open"
          aria-label={`Open larger: ${label}`}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          <img src={url} alt={label} width={image.width} height={image.height} />
        </button>
      ) : (
        <div className="chat-shown-image-placeholder" role="img" aria-label={label}>
          {error ?? "Loading image"}
        </div>
      )}
      {image.caption && <figcaption>{image.caption}</figcaption>}
      {open && url && (
        <Modal
          title={image.caption ?? "Image"}
          busy={false}
          size="lg"
          passive
          className="chat-shown-image-dialog"
          closeLabel="Close image"
          onClose={() => setOpen(false)}
        >
          <img src={url} alt={label} width={image.width} height={image.height} />
        </Modal>
      )}
    </figure>
  );
}
