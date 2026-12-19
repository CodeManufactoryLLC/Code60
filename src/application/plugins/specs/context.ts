import { randomUUID } from "node:crypto";
import {
  parseValue,
  SPEC_LIMITS,
  type SpecContextItem,
  type SpecContextItemInput,
  specContextItemSchema,
  specContextProblems,
} from "../../../bridge/index.js";
import type { PluginHostPorts } from "../ports.js";

// A UTF-16 code unit takes at most three bytes in UTF-8.
export function readContextFile(ports: PluginHostPorts, project: string, path: string) {
  return ports.readProjectText(project, path, SPEC_LIMITS.contextItem * 3);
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
      const problem = specContextProblems(context);
      if (problem) throw new Error(problem);
      parseValue(specContextItemSchema, item);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not prepare this item";
      throw new Error(`Context item ${index + 1}: ${message}`);
    }
  }
  return context;
}
