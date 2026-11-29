import type * as acp from "@agentclientprotocol/sdk";

/**
 * Size limits for what Code60 sends, so orchestrating clients never have to clip.
 *
 * `session/update` notifications stay under 256 KiB of JSON; this leaves headroom for the
 * JSON-RPC envelope and the session id.
 */
const MAX_UPDATE_BYTES = 240 * 1024;
/** Largest preview kept from a clipped `rawInput` or `rawOutput`. */
const RAW_PREVIEW_CHARS = 16 * 1024;
/** Largest text kept in one clipped content block. */
const TEXT_PREVIEW_CHARS = 32 * 1024;
/** Config option limits: options per select, controls per session, chars per id or value. */
const MAX_SELECT_OPTIONS = 512;
const MAX_CONFIG_OPTIONS = 128;
const MAX_ID_CHARS = 256;

const byteSize = (value: unknown): number => Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");

function clipRaw(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (text === undefined || text.length <= RAW_PREVIEW_CHARS) return value;
  return {
    truncated: true,
    bytes: Buffer.byteLength(text, "utf8"),
    preview: text.slice(0, RAW_PREVIEW_CHARS),
  };
}

function clipText(text: string, max: number): string {
  return text.length <= max
    ? text
    : `${text.slice(0, max)}\n… (truncated ${text.length - max} characters)`;
}

function clipContent(block: acp.ToolCallContent, max: number): acp.ToolCallContent {
  if (block.type === "diff") {
    const size = (block.oldText?.length ?? 0) + block.newText.length;
    if (size <= max) return block;
    return {
      type: "content",
      content: {
        type: "text",
        text: `Diff of ${block.path} omitted: too large to send (${size} characters).`,
      },
    };
  }
  if (
    block.type === "content" &&
    block.content.type === "text" &&
    block.content.text.length > max
  ) {
    return { type: "content", content: { type: "text", text: clipText(block.content.text, max) } };
  }
  return block;
}

/**
 * Return `update` unchanged when its JSON fits in `max` bytes; otherwise a copy with the largest
 * fields clipped step by step (raw output, tool content, raw input, message text).
 */
export function fitUpdate(update: acp.SessionUpdate, max = MAX_UPDATE_BYTES): acp.SessionUpdate {
  if (byteSize(update) <= max) return update;
  const u = { ...update } as Record<string, unknown>;
  const steps: Array<() => void> = [
    () => {
      if ("rawOutput" in u) u.rawOutput = clipRaw(u.rawOutput);
    },
    () => {
      if (Array.isArray(u.content))
        u.content = (u.content as acp.ToolCallContent[]).map((c) =>
          clipContent(c, TEXT_PREVIEW_CHARS),
        );
    },
    () => {
      if ("rawInput" in u) u.rawInput = clipRaw(u.rawInput);
    },
    () => {
      const c = u.content as { type?: string; text?: unknown } | undefined;
      if (c && !Array.isArray(c) && c.type === "text" && typeof c.text === "string") {
        u.content = { ...c, text: clipText(c.text, TEXT_PREVIEW_CHARS) };
      }
    },
    () => {
      if (Array.isArray(u.content))
        u.content = (u.content as acp.ToolCallContent[]).map((c) => clipContent(c, 1024));
      if ("rawOutput" in u) u.rawOutput = { truncated: true };
      if ("rawInput" in u) u.rawInput = { truncated: true };
      if ("locations" in u) delete u.locations;
    },
  ];
  for (const step of steps) {
    step();
    if (byteSize(u) <= max) break;
  }
  return u as acp.SessionUpdate;
}

/** Keep config options inside the client's limits: at most 512 choices per select and 128 controls. */
export function limitConfigOptions(options: acp.SessionConfigOption[]): acp.SessionConfigOption[] {
  return options.slice(0, MAX_CONFIG_OPTIONS).map((option) => {
    if (option.type !== "select" || !Array.isArray(option.options)) return option;
    const choices = (option.options as Array<{ value?: string }>).filter(
      (o) => typeof o.value !== "string" || (o.value.length > 0 && o.value.length <= MAX_ID_CHARS),
    );
    if (choices.length <= MAX_SELECT_OPTIONS)
      return { ...option, options: choices } as acp.SessionConfigOption;
    const current = choices.find((o) => o.value === option.currentValue);
    const rest = choices
      .filter((o) => o !== current)
      .slice(0, MAX_SELECT_OPTIONS - (current ? 1 : 0));
    return { ...option, options: current ? [current, ...rest] : rest } as acp.SessionConfigOption;
  });
}
