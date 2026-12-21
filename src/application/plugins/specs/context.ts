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
import { captureProjectFile } from "./documents.js";

export async function readContextFile(
  ports: PluginHostPorts,
  project: string,
  item: Extract<SpecContextItem, { kind: "file" }>,
  cleanup: DisposableStack,
) {
  const root = ports.storage().capabilityRoot;
  delete item.fileOnly;
  // A UTF-16 code unit takes at most three bytes in UTF-8. SQLite-only
  // stores still need the whole body to fit the inline contract.
  item.text = root
    ? await ports.readProjectText(project, item.path, SPEC_LIMITS.contextItem, (source, size) =>
        captureProjectFile(root, item, source, size, cleanup),
      )
    : await ports.readProjectText(project, item.path, SPEC_LIMITS.contextItem * 3);
  return item;
}

export async function buildContextItem(
  ports: PluginHostPorts,
  project: string,
  item: SpecContextItemInput,
  at: string,
  cleanup: DisposableStack,
): Promise<SpecContextItem> {
  const base = { id: randomUUID(), addedAt: at };
  switch (item.kind) {
    case "note":
      return { ...item, ...base, updatedAt: at };
    case "file":
      return readContextFile(ports, project, { ...item, ...base, copiedAt: at, text: "" }, cleanup);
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
  cleanup: DisposableStack,
): Promise<SpecContextItem[]> {
  const context: SpecContextItem[] = [];
  for (const [index, input] of inputs.entries()) {
    try {
      const item = await buildContextItem(ports, project, input, at, cleanup);
      context.push(item);
      const problem = specContextProblems(
        context,
        ports.storage().capabilityRoot ? "files" : "inline",
      );
      if (problem) throw new Error(problem);
      parseValue(specContextItemSchema, item);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not prepare this item";
      throw new Error(`Context item ${index + 1}: ${message}`);
    }
  }
  return context;
}
