import { constants } from "node:fs";
import type { RunEvent } from "../core/index.js";
import { hostPlatform } from "../platform/index.js";

/** Bounds on how much saved session history Search reads in one pass. */
export const HISTORY_READ_LIMITS = {
  /** Bytes of saved history read across every conversation. */
  sourceBytes: 128 * 1_048_576,
  /** Conversations read per project. */
  conversations: 2000,
};

/** Bounded same-handle reads, refusing links, special files and concurrent growth. */
export async function readHistoryFile(path: string, limit: number): Promise<string> {
  // Validate the opened handle, not the path, so a swapped file cannot pass the checks.
  const file = await hostPlatform().openNoFollow(path, constants.O_RDONLY);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit)
      throw new Error("Saved history file is unsafe or too large");
    const data = Buffer.alloc(info.size + 1);
    let count = 0;
    while (count < data.length) {
      const part = await file.read(data, count, data.length - count, count);
      if (!part.bytesRead) break;
      count += part.bytesRead;
    }
    if (count !== info.size) throw new Error("Saved history file changed while reading");
    return data.subarray(0, count).toString("utf8");
  } finally {
    await file.close();
  }
}

const eventKey = (event: RunEvent) =>
  JSON.stringify(event, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );

/**
 * Saved events plus the live events not yet saved. Copies are matched by content and count, so an
 * event that really happened twice is kept twice.
 */
export function mergeHistoryEvents(
  disk: readonly RunEvent[],
  live: readonly RunEvent[],
): RunEvent[] {
  const result = [...disk];
  const counts = new Map<string, number>();
  for (const event of disk) {
    const key = eventKey(event);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const event of live) {
    const key = eventKey(event);
    const count = counts.get(key) ?? 0;
    if (count) counts.set(key, count - 1);
    else result.push(event);
  }
  return result;
}
