import { randomUUID } from "node:crypto";
import { open, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import {
  SHOW_IMAGE_SERVER_NAME,
  SHOW_IMAGE_TOOL,
  SHOWN_IMAGE_LIMITS,
  SHOWN_IMAGE_RESULT,
  shownImageCaption,
} from "../contracts/index.js";
import { type SessionResourceFactory, ShownImageError } from "../core/index.js";
import type { McpRuntimePorts } from "./mcp-runtime.js";

const refuse = (reason: string): never => {
  throw new ShownImageError(`Could not show the image. ${reason}`);
};

/**
 * Reads the file `code60_show_image` names, refusing anything outside `folder` and `also` (a
 * project chat's project folder): a URL or data URL, a `..` step, an absolute path elsewhere, and
 * a symlink that resolves outside. A relative path is read from `folder`. The format is checked
 * later by the file's signature, never its name.
 */
export async function readShowImageFile(
  args: unknown,
  folder: string,
  also?: string,
): Promise<{ bytes: Buffer; caption?: string }> {
  if (args === null || typeof args !== "object" || Array.isArray(args))
    refuse("Give the file as path.");
  const { path, caption, ...rest } = args as Record<string, unknown>;
  if (Object.keys(rest).length) refuse("Give only path and caption.");
  if (typeof path !== "string" || !path.trim() || path.length > SHOWN_IMAGE_LIMITS.path)
    refuse("Give the file as path.");
  if (caption !== undefined && typeof caption !== "string") refuse("Give the caption as text.");
  const given = path as string;
  // A scheme of two or more letters is a URL, including data: URLs; "C:" is a Windows drive.
  if (/^[a-z][a-z0-9+.-]+:/i.test(given)) refuse("Give a file path, not a URL.");
  if (given.includes("\u0000")) refuse("The path is not valid.");
  if (given.split(/[\\/]/).includes("..")) refuse("The path cannot contain '..'.");
  const root = await realpath(folder).catch(() => refuse("Your working folder is unavailable."));
  const roots = [root];
  if (also) roots.push(await realpath(also).catch(() => root));
  const target = isAbsolute(given) ? given : resolve(root, given);
  const real = await realpath(target).catch(() => refuse("There is no file at that path."));
  const within = (base: string) => {
    const inside = relative(base, real);
    return !!inside && !inside.startsWith("..") && !isAbsolute(inside);
  };
  if (!roots.some(within)) refuse("The file must be inside your working folder.");
  const info = await stat(real).catch(() => refuse("There is no file at that path."));
  if (!info.isFile()) refuse("The path is not a file.");
  if (info.size > SHOWN_IMAGE_LIMITS.sourceBytes)
    refuse(`It is larger than ${SHOWN_IMAGE_LIMITS.sourceBytes / 1024 / 1024} MiB.`);
  // Read at most one byte past the limit, so a file that grew since is still refused.
  const handle = await open(real, "r");
  let bytes: Buffer;
  try {
    const buffer = Buffer.alloc(SHOWN_IMAGE_LIMITS.sourceBytes + 1);
    let length = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
      if (length === buffer.length) break;
    }
    bytes = buffer.subarray(0, length);
  } finally {
    await handle.close();
  }
  if (bytes.length > SHOWN_IMAGE_LIMITS.sourceBytes)
    refuse(`It is larger than ${SHOWN_IMAGE_LIMITS.sourceBytes / 1024 / 1024} MiB.`);
  if (!bytes.length) refuse("The file is empty.");
  const text = shownImageCaption(caption);
  return { bytes, ...(text === undefined ? {} : { caption: text }) };
}

/** Calls `code60_show_image` for one session: reads the file and shows it in the run's turn. */
export async function callShowImage(
  name: string,
  args: unknown,
  context: Parameters<SessionResourceFactory>[0],
  project?: string,
): Promise<{ content: { type: "text"; text: string }[]; isError: boolean }> {
  try {
    if (name !== SHOW_IMAGE_TOOL.name) throw new ShownImageError(`Unknown tool ${name}.`);
    const show = context.controls.showImage;
    if (!show)
      throw new ShownImageError("Could not show the image. Images cannot be shown in this chat.");
    const file = await readShowImageFile(args, context.cwd, project);
    await show(file.bytes, file.caption);
    return { content: [{ type: "text", text: SHOWN_IMAGE_RESULT }], isError: false };
  } catch (error) {
    return {
      content: [
        {
          type: "text",
          text: error instanceof ShownImageError ? error.message : "Could not show the image.",
        },
      ],
      isError: true,
    };
  }
}

/**
 * The `code60_show_image` server every chat, Work Owner, Relay, assistant and worker session gets.
 * Its folder is the session's own working folder, plus `project` for a project chat or Work Owner,
 * whose own folder is private to the chat. It shows the image in that session's run.
 */
export function showImageResources(
  expose: McpRuntimePorts["expose"] | undefined,
  project?: string,
): SessionResourceFactory | undefined {
  if (!expose) return undefined;
  const tools = [
    {
      ...SHOW_IMAGE_TOOL,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
  ];
  return async (context) => {
    const exposed = await expose({
      id: SHOW_IMAGE_SERVER_NAME,
      owner: randomUUID(),
      tools,
      call: (name, args) => callShowImage(name, args, context, project),
    });
    return {
      servers: [exposed.descriptor],
      beginTurn() {},
      endTurn() {},
      close: () => exposed.revoke(),
    };
  };
}
