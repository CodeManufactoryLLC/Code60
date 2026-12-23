import { useEffect, useState } from "react";
import {
  type ChatImage,
  chatImageSchema,
  decodeImage,
  imageHeader,
  imageType,
  MAX_CHAT_IMAGE_BYTES,
} from "../bridge/index.js";
import type { PickedFile } from "./chat-files.js";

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
  useEffect(() => {
    const bytes = decodeImage(image.data);
    const src = URL.createObjectURL(new Blob([bytes], { type: image.mimeType }));
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [image]);
  return <img src={url} width={48} height={48} alt={`Preview of ${image.name}`} />;
}
