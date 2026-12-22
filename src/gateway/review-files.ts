import { randomUUID } from "node:crypto";
import { openAsBlob } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { z } from "zod";
import type { McpRuntimePorts } from "../application/index.js";
import { FACTORY_REVIEW_TOOLS } from "../contracts/index.js";

const offset = z.number().int().nonnegative().default(0);
const read = z.strictObject({ path: z.string(), offset });
const search = z.strictObject({ query: z.string().default(""), offset });
const PAGE = 32_000;

/** Bind only exported regular files before starting the provider. Never resolve a
 * caller-supplied filesystem path. File-backed blobs check for changes on read. */
export async function exposeReviewFiles(
  expose: McpRuntimePorts["expose"],
  cwd: string,
  stopped: AbortSignal,
) {
  const files = new Map<string, Blob>();
  const entries = await readdir(cwd, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    stopped.throwIfAborted();
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(relative(cwd, path).split(sep).join("/"), await openAsBlob(path));
  }
  const paths = [...files.keys()].sort();
  const result = (value: unknown, isError = false) => ({
    content: [{ type: "text", text: JSON.stringify(value) }],
    isError,
  });
  return expose({
    id: "review-files-" + randomUUID().slice(0, 12),
    owner: randomUUID(),
    tools: FACTORY_REVIEW_TOOLS,
    async call(name, args, signal) {
      try {
        stopped.throwIfAborted();
        signal.throwIfAborted();
        if (name === "read_file") {
          const { path, offset } = read.parse(args);
          const file = files.get(path);
          if (!file) return result("Unknown review file", true);
          // The diff can be arbitrarily long. Read one page, stopping before a
          // split UTF-8 character so callers can concatenate every page exactly.
          const bytes = await file.slice(offset, offset + PAGE).bytes();
          const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
          const text = decoder.decode(bytes, { stream: offset + bytes.length < file.size });
          const end = offset + Buffer.byteLength(text);
          return result({ text, nextOffset: end < file.size ? end : null });
        }
        if (name === "search_files") {
          const { query, offset } = search.parse(args);
          const matches: string[] = [];
          let i = offset;
          for (; i < paths.length && matches.length < 100; i++) {
            stopped.throwIfAborted();
            signal.throwIfAborted();
            const path = paths[i]!;
            if (path.includes(query) || (await files.get(path)!.text()).includes(query))
              matches.push(path);
          }
          return result({ matches, nextOffset: i < paths.length ? i : null });
        }
      } catch {
        return result("Invalid request or unavailable review file", true);
      }
      return result("Unknown review tool", true);
    },
  });
}
