import { access, constants, lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  type CloneCode60Request,
  type CloneCode60Status,
  CODE60_CLONE_DIRECTORY,
  CODE60_REPOSITORY_URL,
  type ConfirmationId,
} from "../bridge/index.js";
import { type CloneRepositoryOps, cloneRepository } from "../core/index.js";
import { userErrorMessage } from "../platform/index.js";

export interface CloneCode60Options {
  /** True only for the Code60 container runtimes; elsewhere the tool reports unavailable. */
  available: boolean;
  /** Current workspace roots. The first writable directory receives the checkout. */
  roots: () => readonly string[];
  /** Test seams; production uses the fixed repository, directory name and real Git. */
  url?: string;
  directory?: string;
  clone?: CloneRepositoryOps;
}

type Confirm = (presentation: ConfirmationId, detail: string) => Promise<boolean>;

const UNAVAILABLE = "Clone Code60 is only available when Code60 runs in its container.";
const NO_ROOT = "No writable workspace root is configured for the container.";
const BLOCKED =
  "A file or folder named code60 already exists in the workspace root and is not a Git checkout. Code60 will not overwrite it.";

/**
 * Contributor tool: clones the Code60 source into the container's workspace root so it can
 * be opened as a project. The remote, directory name and root are fixed or derived by the
 * backend, never supplied by a browser, and an existing destination is never overwritten.
 */
export class CloneCode60Service {
  private readonly url: string;
  private readonly directory: string;
  private readonly cloneOps: CloneRepositoryOps;
  private active: { abort: AbortController; done: Promise<void> } | undefined;
  private working = false;
  private failure: string | null = null;
  /** Git's words for the last failure, redacted and bounded, for the page only (SEC-1.2.11). */
  private failureDetail: string | null = null;

  constructor(private readonly options: CloneCode60Options) {
    this.url = options.url ?? CODE60_REPOSITORY_URL;
    this.directory = options.directory ?? CODE60_CLONE_DIRECTORY;
    this.cloneOps = options.clone ?? cloneRepository;
  }

  private status(
    state: CloneCode60Status["state"],
    destination: string | null,
    message: string | null,
    detail: string | null = null,
  ): CloneCode60Status {
    return { state, repositoryUrl: this.url, destination, message, detail };
  }

  private async root(): Promise<string | undefined> {
    for (const candidate of this.options.roots()) {
      try {
        const canonical = await realpath(candidate);
        if (!(await lstat(canonical)).isDirectory()) continue;
        await access(canonical, constants.W_OK);
        return canonical;
      } catch {
        // Try the next configured root.
      }
    }
    return undefined;
  }

  async read(): Promise<CloneCode60Status> {
    if (!this.options.available) return this.status("unavailable", null, UNAVAILABLE);
    const root = await this.root();
    if (!root) return this.status("unavailable", null, NO_ROOT);
    const destination = join(root, this.directory);
    if (this.working) return this.status("cloning", destination, null);
    const entry = await lstat(destination).catch(() => undefined);
    if (entry) {
      const checkout = await lstat(join(destination, ".git")).catch(() => undefined);
      if (entry.isDirectory() && checkout) {
        this.failure = null;
        this.failureDetail = null;
        return this.status("cloned", destination, null);
      }
      return this.status("blocked", destination, BLOCKED);
    }
    return this.failure
      ? this.status("failed", destination, this.failure, this.failureDetail)
      : this.status("ready", destination, null);
  }

  async handle(request: CloneCode60Request, confirm: Confirm): Promise<CloneCode60Status> {
    if (request.action === "status") return this.read();
    const current = await this.read();
    if (current.state !== "ready" && current.state !== "failed") return current;
    const destination = current.destination;
    if (!destination || this.working) return this.read();
    this.working = true;
    const abort = new AbortController();
    const done = (async () => {
      try {
        const confirmed = await confirm(
          "clone-code60",
          `Clone ${this.url} into ${destination}? This downloads the Code60 source from the network and writes only that new folder.`,
        );
        if (!confirmed) return;
        this.failure = null;
        this.failureDetail = null;
        abort.signal.throwIfAborted();
        const root = await this.root();
        if (!root) throw new Error("Workspace root is unavailable.");
        await this.cloneOps({
          url: this.url,
          parent: root,
          name: this.directory,
          signal: abort.signal,
        });
      } catch (error) {
        const text = error instanceof Error ? error.message : "";
        this.failure = abort.signal.aborted
          ? "Clone was cancelled."
          : /timed out/i.test(text)
            ? "Clone timed out. Check network access and try again."
            : /already exists/i.test(text)
              ? null
              : "Clone failed. Check network access to GitHub and try again.";
        // Git's own words help the person see why; they reach only this page (SEC-1.2.11).
        this.failureDetail =
          this.failure && !abort.signal.aborted ? (userErrorMessage(error) ?? null) : null;
      }
    })();
    this.active = { abort, done };
    try {
      await done;
    } finally {
      this.working = false;
      if (this.active?.done === done) this.active = undefined;
    }
    return this.read();
  }

  /** Stop an in-flight clone; its staging directory is removed by the Git layer. */
  async close(): Promise<void> {
    const active = this.active;
    active?.abort.abort(new Error("Clone cancelled"));
    await active?.done.catch(() => {});
  }
}
