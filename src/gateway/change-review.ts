import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSpec, Agents } from "../agents/index.js";
import type { McpRuntimePorts } from "../application/index.js";
import {
  CHANGE_REVIEW_DIFF_FILE,
  CHANGE_REVIEW_REPO_FOLDER,
  type ChangeReview,
  type ChangeReviewInput,
} from "../contracts/index.js";
import { reviewChange } from "../core/index.js";
import { PRIVATE_FILE_MODE, privateDirectory, writePrivateFile } from "../platform/index.js";
import { exposeReviewFiles } from "./review-files.js";

/**
 * Writes the reviewed commit's files into `dest`, a folder of the review's own, for the reviewer
 * to read. `signal` aborts it when Code60 closes.
 */
type ReviewFiles = (dest: string, signal: AbortSignal) => Promise<unknown>;

/** One review by the reviewer Code60 runs, over `files`, the reviewed commit's. */
export type ChangeReviewRun = (
  input: ChangeReviewInput,
  files: ReviewFiles,
  /** The conversation the review's agent time and tokens count for. */
  conversationId?: string,
) => Promise<ChangeReview>;

/**
 * The change reviewer: one isolated turn of the default provider, with no connectors, in a
 * private folder of each review's own that holds only the reviewed commit's files and the diff,
 * never the project folder. Only its private file tools may be allowed.
 * The folder is removed when the review ends. `stop` ends reviews in flight and
 * removes their folders.
 */
export function changeReviewer(
  agents: Agents,
  resolve: (provider: string, cwd: string) => AgentSpec,
  defaultProvider: () => string | null,
  expose?: McpRuntimePorts["expose"],
): { review: ChangeReviewRun; stop(): Promise<void> } {
  const roots = new Set<string>();
  const stopped = new AbortController();
  return {
    review: async (input, files, conversationId) => {
      stopped.signal.throwIfAborted();
      const provider = defaultProvider();
      if (!provider) throw new Error("Connect a verified provider first.");
      const root = await mkdtemp(join(tmpdir(), "code60-review-"));
      roots.add(root);
      let access: Awaited<ReturnType<typeof exposeReviewFiles>> | undefined;
      try {
        const cwd = join(root, "review");
        await privateDirectory(cwd);
        const repo = join(cwd, CHANGE_REVIEW_REPO_FOLDER);
        await privateDirectory(repo);
        try {
          await files(repo, stopped.signal);
        } catch (error) {
          stopped.signal.throwIfAborted();
          throw new Error("The reviewed commit's files could not be copied for the reviewer.", {
            cause: error,
          });
        }
        await writePrivateFile(join(cwd, CHANGE_REVIEW_DIFF_FILE), input.diff, {
          mode: PRIVATE_FILE_MODE,
          flag: "wx",
        });
        const spec = resolve(provider, cwd);
        if (expose) access = await exposeReviewFiles(expose, cwd, stopped.signal);
        return await reviewChange(
          agents,
          {
            ...spec,
            usage: {
              ...spec.usage,
              surface: "helper",
              ...(conversationId ? { conversationId } : {}),
            },
          },
          input,
          stopped.signal,
          undefined,
          access?.descriptor,
        );
      } finally {
        try {
          await access?.revoke();
        } finally {
          roots.delete(root);
          await rm(root, { recursive: true, force: true });
        }
      }
    },
    stop: async () => {
      stopped.abort(new Error("Code60 is closing"));
      await Promise.all([...roots].map((root) => rm(root, { recursive: true, force: true })));
    },
  };
}
