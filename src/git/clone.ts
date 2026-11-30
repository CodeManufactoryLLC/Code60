import { randomUUID } from "node:crypto";
import { lstat, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { spawnOwnedProcess } from "../platform/index.js";
import { GitError } from "./exec.js";

const CLONE_TIMEOUT_MS = 10 * 60_000;
const MAX_CLONE_OUTPUT = 1024 * 1024;

interface CloneRepositoryRequest {
  /** Remote to clone. Callers own the choice of remote; this never reads it from a browser. */
  url: string;
  /** Existing directory that will contain the checkout. */
  parent: string;
  /** Single path segment naming the new checkout inside `parent`. */
  name: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type CloneRepositoryOps = (request: CloneRepositoryRequest) => Promise<void>;

function assertSegment(name: string): void {
  if (
    !name ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("\0") ||
    name.startsWith("-")
  )
    throw new Error("Clone directory must be a single plain path segment.");
}

/**
 * Clones into a private sibling directory and renames it into place, so a failed,
 * timed-out or cancelled clone never leaves a half-written checkout at `name`.
 * Never overwrites: an existing `name` of any kind is refused.
 */
export const cloneRepository: CloneRepositoryOps = async (request) => {
  assertSegment(request.name);
  request.signal?.throwIfAborted();
  const target = join(request.parent, request.name);
  const exists = await lstat(target).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
  if (exists) throw new Error("Clone destination already exists.");
  const staging = `.${request.name}.clone-${randomUUID()}`;
  const stagingPath = join(request.parent, staging);
  const args = ["clone", "--quiet", "--", request.url, staging];
  const child = await spawnOwnedProcess(["git", ...args], request.parent, {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
  });
  let failure: unknown;
  let stderr = "";
  let bytes = 0;
  let stopping: Promise<void> | undefined;
  const stop = (reason: unknown) => {
    failure ??= reason;
    stopping ??= child.stop(0);
    void stopping.catch(() => {});
  };
  const abort = () => stop(request.signal?.reason ?? new Error("Clone cancelled"));
  const timer = setTimeout(
    () => stop(new Error("Clone timed out")),
    request.timeoutMs ?? CLONE_TIMEOUT_MS,
  );
  const drain = [child.stdout, child.stderr].map(
    (stream, index) =>
      new Promise<void>((resolve) => {
        stream.setEncoding("utf8");
        stream.on("data", (chunk: string) => {
          bytes += Buffer.byteLength(chunk);
          if (bytes > MAX_CLONE_OUTPUT) {
            stop(new Error("Clone output limit exceeded"));
            return;
          }
          if (index === 1) stderr += chunk;
        });
        stream.once("end", resolve);
        stream.once("close", resolve);
        stream.once("error", (cause) => {
          stop(cause);
          resolve();
        });
      }),
  );
  request.signal?.addEventListener("abort", abort, { once: true });
  if (request.signal?.aborted) abort();
  child.stdin.end();
  try {
    const [exit] = await Promise.all([child.exited, ...drain]);
    await stopping;
    if (failure) throw failure;
    if (exit.code !== 0)
      throw new GitError(
        `git clone failed: ${stderr.trim() || exit.signal || exit.code}`,
        args,
        stderr,
        exit.code,
      );
    // rename(2) would replace an empty directory; the earlier check plus the
    // single owning service keeps `target` absent, and a late appearance fails below.
    if (
      await lstat(target).then(
        () => true,
        () => false,
      )
    )
      throw new Error("Clone destination already exists.");
    await rename(stagingPath, target);
  } catch (error) {
    await rm(stagingPath, { recursive: true, force: true }).catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
    request.signal?.removeEventListener("abort", abort);
    await child.stop(0);
  }
};
