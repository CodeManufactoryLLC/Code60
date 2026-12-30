import type { SessionUpdate } from "@agentclientprotocol/sdk";
import { TOOL_DETAIL_LIMITS as limits, type ToolDetails } from "../contracts/index.js";

type Call = Extract<SessionUpdate, { sessionUpdate: "tool_call" | "tool_call_update" }>;
const validPath = (path: unknown): path is string =>
  typeof path === "string" && path.length > 0 && path.length <= limits.path;

// Bound the temporary allocation too. encodeInto stops before a partial code point.
function clip(value: string, budget: number) {
  if (value.length <= budget && Buffer.byteLength(value) <= budget)
    return { text: value, bytes: Buffer.byteLength(value), truncated: false };
  const { read, written } = new TextEncoder().encodeInto(value, new Uint8Array(budget));
  return { text: value.slice(0, read), bytes: written, truncated: true };
}

function diffs(content: NonNullable<Call["content"]>) {
  const result: NonNullable<ToolDetails["diffs"]> = [];
  let left: number = limits.total;
  for (const item of content) {
    if (item.type !== "diff" || !validPath(item.path) || typeof item.newText !== "string") continue;
    const old =
      typeof item.oldText === "string"
        ? clip(item.oldText, Math.min(left, limits.side))
        : undefined;
    left -= old?.bytes ?? 0;
    const next = clip(item.newText, Math.min(left, limits.side));
    left -= next.bytes;
    result.push({
      path: item.path,
      ...(old ? { oldText: old.text } : {}),
      newText: next.text,
      ...(old?.truncated || next.truncated ? { truncated: true } : {}),
    });
    if (!left || result.length === limits.diffs) break;
  }
  return result;
}

function output(update: Call): ToolDetails["output"] {
  let text: string | undefined;
  let left: number = limits.output;
  for (const item of update.content ?? []) {
    if (
      item.type !== "content" ||
      item.content.type !== "text" ||
      typeof item.content.text !== "string"
    )
      continue;
    if (text !== undefined) {
      if (!left) return { text, truncated: true };
      text += "\n";
      left--;
    }
    const value = clip(item.content.text, left);
    text = (text ?? "") + value.text;
    left -= value.bytes;
    if (value.truncated) return { text, truncated: true };
  }
  if (text !== undefined) return { text };
  const raw = update.rawOutput;
  let fallback: unknown = raw;
  if (raw && typeof raw === "object") {
    if ("output" in raw && typeof raw.output === "string") fallback = raw.output;
    else if ("stdout" in raw) fallback = raw.stdout;
  }
  if (typeof fallback !== "string") return undefined;
  const value = clip(fallback, limits.output);
  return { text: value.text, ...(value.truncated ? { truncated: true } : {}) };
}

/** Read only redacted display fields, never rawInput or attribution metadata. */
export function toolDetails(
  update: Call,
  previous: ToolDetails | undefined,
  script: boolean,
): ToolDetails {
  const result: ToolDetails = {};
  if (update.locations !== undefined) {
    const locations: NonNullable<ToolDetails["locations"]> = [];
    for (const { path, line } of update.locations ?? []) {
      if (!validPath(path)) continue;
      locations.push({
        path,
        ...(typeof line === "number" && Number.isSafeInteger(line) && line > 0 ? { line } : {}),
      });
      if (locations.length === limits.locations) break;
    }
    if (locations.length) result.locations = locations;
  } else if (previous?.locations) result.locations = previous.locations;
  if (script) return result;
  // A text-only patch does not replace edits (and vice versa). Explicitly empty
  // content clears both, even if the caller does not send a separate rawOutput.
  const content = update.content;
  const clear = content !== undefined && !content?.length;
  const edits = clear
    ? undefined
    : content?.some((item) => item.type === "diff")
      ? diffs(content)
      : previous?.diffs;
  if (edits?.length) result.diffs = edits;
  const display =
    !clear &&
    !content?.some((item) => item.type === "content" && item.content.type === "text") &&
    update.rawOutput === undefined
      ? previous?.output
      : output(update);
  if (display) result.output = display;
  return result;
}
