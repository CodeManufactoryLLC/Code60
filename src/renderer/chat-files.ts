import type { ChatFile } from "../bridge/index.js";
import { chatFileSchema, MAX_CHAT_ATTACHMENTS, MAX_CHAT_FILE_CHARACTERS } from "../bridge/index.js";

/** The slice of a browser `File` this module reads. It never sees a local path. */
export interface PickedFile {
  name: string;
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}
interface ChatFileRefusal {
  name: string;
  message: string;
}
export interface ReadChatFiles {
  added: ChatFile[];
  refused: ChatFileRefusal[];
}

const limit = MAX_CHAT_FILE_CHARACTERS.toLocaleString("en-US");
// A UTF-8 character is at most 4 bytes, so a larger file cannot fit and is never read.
const MAX_BYTES = MAX_CHAT_FILE_CHARACTERS * 4;

function decode(bytes: ArrayBuffer): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}

/** Reads each picked file once and keeps only text that fits the per-file and per-message limits. */
export async function readChatFiles(
  files: Iterable<PickedFile>,
  room: number,
): Promise<ReadChatFiles> {
  const added: ChatFile[] = [];
  const refused: ChatFileRefusal[] = [];
  let full = false;
  for (const file of files) {
    const name = file.name;
    const refuse = (message: string) => refused.push({ name, message });
    if (file.size === 0) {
      refuse(`${name} is empty and was not attached.`);
      continue;
    }
    if (file.size > MAX_BYTES) {
      refuse(`${name} is longer than ${limit} characters and was not attached.`);
      continue;
    }
    let text: string | null;
    try {
      text = decode(await file.arrayBuffer());
    } catch {
      refuse(`${name} could not be read and was not attached.`);
      continue;
    }
    if (text === null) {
      refuse(`${name} is not a text file and was not attached.`);
      continue;
    }
    if (!text) {
      refuse(`${name} is empty and was not attached.`);
      continue;
    }
    if (text.length > MAX_CHAT_FILE_CHARACTERS) {
      refuse(`${name} is longer than ${limit} characters and was not attached.`);
      continue;
    }
    const parsed = chatFileSchema.safeParse({ name, text });
    if (!parsed.success) {
      refuse(`${name} has a name that cannot be attached.`);
      continue;
    }
    if (added.length >= room) {
      full = true;
      continue;
    }
    added.push(parsed.data);
  }
  if (full)
    refused.push({
      name: "",
      message: `Attachment limit reached (${MAX_CHAT_ATTACHMENTS} max). Some files were not attached.`,
    });
  return { added, refused };
}
