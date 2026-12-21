import { randomUUID } from "node:crypto";
import {
  parseValue,
  SPEC_LIMITS,
  type SpecContextItem,
  type SpecContextItemInput,
  specContextItemSchema,
  specContextProblems,
} from "../../../bridge/index.js";
import { CAPABILITY_FILE_BYTES } from "../../../platform/index.js";
import type { PluginHostPorts } from "../ports.js";

/** Keep the complete bodies for the disk write. Reserve preview space for new
 * notes first, then existing notes and finally project copies. A file-backed
 * preview can always be omitted without losing its original. */
export function inlineContext(items: SpecContextItem[]): SpecContextItem[] {
  let room = SPEC_LIMITS.contextTotal;
  const preview = new Set<string>();
  for (const item of items) if (item.kind === "note" && !item.attachment) room -= item.text.length;
  for (const item of items)
    if (item.kind === "note" && item.attachment && item.text.length <= room) {
      preview.add(item.id);
      room -= item.text.length;
    }
  return items.map((item) => {
    if (item.kind === "link") return item;
    if (item.kind === "note") {
      if (!item.attachment || preview.has(item.id)) return item;
    } else if (item.text.length <= Math.min(SPEC_LIMITS.contextItem, room)) {
      room -= item.text.length;
      return item;
    }
    return {
      ...item,
      text: "",
      ...(item.attachment ? { attachment: { ...item.attachment, fileOnly: true as const } } : {}),
    };
  });
}

// Without a capability folder the only copy is inline (up to three UTF-8 bytes per code unit).
export function readContextFile(ports: PluginHostPorts, project: string, path: string) {
  return ports.readProjectText(
    project,
    path,
    ports.storage().capabilityRoot ? CAPABILITY_FILE_BYTES : SPEC_LIMITS.contextItem * 3,
  );
}

export async function buildContextItem(
  ports: PluginHostPorts,
  project: string,
  item: SpecContextItemInput,
  at: string,
): Promise<SpecContextItem> {
  const base = { id: randomUUID(), addedAt: at };
  switch (item.kind) {
    case "note":
      return { ...item, ...base, updatedAt: at };
    case "file":
      return {
        ...item,
        ...base,
        copiedAt: at,
        text: await readContextFile(ports, project, item.path),
      };
    case "link":
      return { ...item, ...base };
  }
}

/** The bridge validated the inputs. Check the limits again as file text becomes available. */
export async function prepareContext(
  ports: PluginHostPorts,
  project: string,
  inputs: SpecContextItemInput[],
  at: string,
): Promise<SpecContextItem[]> {
  const context: SpecContextItem[] = [];
  for (const [index, input] of inputs.entries()) {
    try {
      const item = await buildContextItem(ports, project, input, at);
      context.push(item);
      const preview = ports.storage().capabilityRoot ? inlineContext(context) : context;
      const problem = specContextProblems(preview);
      if (problem) throw new Error(problem);
      parseValue(specContextItemSchema, preview[index]);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not prepare this item";
      throw new Error(`Context item ${index + 1}: ${message}`);
    }
  }
  return context;
}
