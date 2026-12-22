import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { type HostPlatform, hostPlatform, samePath } from "../platform/index.js";
import { type CodebaseGitOps, codebaseGit } from "./codebase.js";
import { GitError, runGit, runGitBytes, runSetupGit } from "./exec.js";
import { exportTree, type TreeExport } from "./export-tree.js";
import { coordinateMetadata } from "./metadata.js";
import { type GitSetupOps, gitSetup } from "./setup.js";
import { type TaskGit, taskGit } from "./tasks.js";

export type {
  CodebaseFolderState,
  CodebaseGitOps,
  CodebaseMainSnapshot,
} from "./codebase.js";
export type { GitReadiness, GitSetupFile, GitSetupOps } from "./setup.js";
export type { TaskEntry, TaskGit } from "./tasks.js";

/** Where the Factory's push goes and what it signs in with. */
interface FactoryPushTarget {
  /** A github.com repository, already checked against GitHub's owner and name rules. */
  repository: { owner: string; name: string };
  /** The GitHub App sign-in's token. Only this push's Git process receives it. */
  token: string;
}

interface RepoInfo {
  /** Top-level directory of the working tree the command ran in. */
  topLevel: string;
  /** Absolute path of the common Git directory shared by all worktrees. */
  commonDir: string;
}

/**
 * A file Code60 writes itself into a worktree just before it commits, such as the spec of a
 * Factory build. `path` is relative to the worktree's root, with `/` between folders.
 */
export interface OwnFile {
  readonly path: string;
  readonly text: string;
}

export interface WorktreeSpec {
  repoDir: string;
  path: string;
  branch: string;
  base: string;
}

export interface GitWorktree {
  path: string;
  branch: string | null;
  createdAt: string | null;
  sizeBytes: number | null;
}
interface WorktreeReadOptions {
  sizes?: boolean;
  current?(): boolean;
}

type ChangeStatus = "added" | "modified" | "deleted" | "renamed" | "untracked";

export interface ChangedFile {
  path: string;
  status: ChangeStatus;
}

export interface ReviewSnapshotFile {
  path: string;
  oldPath: string;
  status: "added" | "modified" | "deleted" | "renamed";
  fingerprint: string;
  original: string;
  modified: string;
  limitation?: string;
}
interface ReviewSnapshot {
  files: ReviewSnapshotFile[];
  truncated: boolean;
}

export interface Git {
  setup?: GitSetupOps;
  tasks?: TaskGit;
  codebase?: CodebaseGitOps;
  repoInfo(cwd: string): Promise<RepoInfo>;
  /** URL of the `origin` remote, or null when there is none. Read-only: never fetches or pushes. */
  originUrl?(cwd: string, signal?: AbortSignal): Promise<string | null>;
  listWorktrees(repoDir: string, options?: WorktreeReadOptions): Promise<GitWorktree[]>;
  /** Resolves a revision to a full commit hash. */
  resolveCommit(repoDir: string, rev: string): Promise<string>;
  /**
   * Every path that differs between two commits. A rename gives both its old and its new path,
   * so a rule about a path cannot be passed by moving the file.
   */
  changedPaths?(repoDir: string, base: string, head: string): Promise<string[]>;
  addWorktree(spec: WorktreeSpec, signal?: AbortSignal): Promise<void>;
  /** Removes the worktree, then deletes its branch. */
  removeWorktree(repoDir: string, path: string, branch: string): Promise<void>;
  /** Prunes stale worktree administrative metadata whose working tree directory is gone. */
  pruneWorktrees?(repoDir: string, expire: string, signal?: AbortSignal): Promise<void>;
  /**
   * Staged workflows: commits every change in a worktree to the `code60/*` branch
   * checked out there. Resolves with the branch tip, which is unchanged when nothing differed.
   */
  commitWorktree?(
    worktree: string,
    branch: string,
    message: string,
    file?: OwnFile,
  ): Promise<string>;
  /** Whether Git's ignore rules keep `path`, relative to `repoDir`, out of `git add -A`. */
  ignored?(repoDir: string, path: string): Promise<boolean>;
  /**
   * The Factory's and a workstream's push: sends `commit`, which must be the tip of the local branch
   * `branch`, to the branch `target` of the GitHub repository `to` (the same name unless a repair
   * is sent to its task's branch). Both are `code60/*` branches Code60 made; never a
   * deletion or a tag. `force` replaces the target's history, which only a workstream asks for. Git signs in with the GitHub App sign-in's token and never prompts.
   */
  pushFactoryBranch?(
    repoDir: string,
    branch: string,
    commit: string,
    target: string,
    to: FactoryPushTarget,
    signal?: AbortSignal,
    force?: boolean,
  ): Promise<void>;
  /**
   * The Factory's fetch: reads the tip of the branch `base` of the GitHub repository
   * `to` into the project's own objects and returns that commit. It signs in as the push does,
   * from an empty repository of its own, and changes no branch and no working tree.
   */
  fetchFactoryBase?(
    repoDir: string,
    base: string,
    to: FactoryPushTarget,
    signal?: AbortSignal,
  ): Promise<string>;
  /**
   * A base update: merges the commit `base` into the `code60/*`
   * branch checked out in `worktree`. Where Git cannot combine a file, the merge is committed as
   * Git left it, with conflict markers, and those files are listed for a repair to resolve.
   */
  mergeFactoryBase?(worktree: string, branch: string, base: string): Promise<FactoryBaseMerge>;
  /**
   * Moves the `code60/factory-*` branch checked out in `worktree` to `commit`, the head its pull
   * request has on GitHub, both already fetched. Files Git does not track, and changes the move
   * does not touch, stay. Returns the commit of `base` that `commit` holds.
   */
  takeFactoryHead?(worktree: string, branch: string, commit: string, base: string): Promise<string>;
  /**
   * Staged workflows: merges the `code60/*` branch `from` into the `code60/*` branch `into`
   * checked out in `worktree`. On a conflict the merge is left in place, with conflict markers
   * in the listed files, until it is committed or aborted.
   */
  mergeBranch?(worktree: string, into: string, from: string, message: string): Promise<BranchMerge>;
  /** Staged workflows: abandons a merge left in place in a `code60/*` worktree, if there is one. */
  abortMerge?(worktree: string, branch: string): Promise<void>;
  /**
   * Diff of the worktree against `base`, including untracked files and agent commits, leaving out
   * the paths in `exclude`, each relative to the worktree's root. `context` is how many unchanged
   * lines to show around each change, where Git's own three are too few.
   */
  diff(
    worktree: string,
    base: string,
    signal?: AbortSignal,
    exclude?: readonly string[],
    context?: number,
  ): Promise<string>;
  reviewSnapshot?(
    worktree: string,
    base: string,
    signal?: AbortSignal,
    captured?: string,
  ): Promise<ReviewSnapshot>;
  changedFiles(worktree: string, base: string): Promise<ChangedFile[]>;
  /** What `commit` changes since it left `base`, both full commits, without any working tree. */
  commitDiff?(repoDir: string, base: string, commit: string, signal?: AbortSignal): Promise<string>;
  /**
   * Writes the committed text files of `commit` under `dest`, read as raw blobs, for the Factory's
   * reviewer to read. Leaves the repository, its index and its worktrees unchanged.
   */
  exportTree?(
    repoDir: string,
    commit: string,
    dest: string,
    signal?: AbortSignal,
  ): Promise<TreeExport>;
}

/** The new tip of the branch merged into, or the files left in conflict. */
type BranchMerge = { commit: string } | { conflicts: string[] };

const BRANCH_RE = /^code60\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * How merging the base branch into a Factory branch went: the tip of the branch afterwards, and
 * the files that were committed with conflicts left to resolve (none for a clean merge).
 * `merged` is false when the branch already held that commit and nothing changed.
 */
interface FactoryBaseMerge {
  commit: string;
  merged: boolean;
  conflicts: string[];
}

/** A branch the Factory may fetch: a plain branch name, never an option or another kind of ref. */
const FACTORY_BASE_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
/** The first line of a base merge that was committed with conflicts; its body lists the files. */
const FACTORY_CONFLICT_SUBJECT = "Merge the base branch, with conflicts left to resolve";
const FACTORY_MERGE_SUBJECT = "Merge the base branch";

/** The branches a Factory created, the only ones whose tip Code60 moves to GitHub's. */
const FACTORY_BRANCH_RE = /^code60\/factory-[a-f0-9-]{36}$/;
const COMMIT_RE = /^[0-9a-f]{40,64}$/;
const PUSH_TIMEOUT_MS = 120_000;
const GITHUB_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const GITHUB_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;
const PUSH_TOKEN_RE = /^[\x21-\x7e]{1,255}$/;
/** The only place the Factory pushes to: the project's repository on github.com, over HTTPS. */
const githubPushUrl = ({ owner, name }: FactoryPushTarget["repository"]): string =>
  `https://github.com/${owner}/${name}.git`;

/**
 * The environment of the Factory's push. Git fails instead of asking. It
 * reads no system or global configuration: `global` is an empty file of the push's own. The token
 * reaches Git only as an `Authorization` header for `https://github.com/`, so a URL rewrite sends
 * it nowhere else, and Git follows no redirect with it.
 */
function pushEnvironment(gitDir: string, global: string, token?: string): Record<string, string> {
  const own = {
    GIT_DIR: gitDir,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: global,
    GIT_CONFIG_PARAMETERS: "",
    GIT_CONFIG_COUNT: "0",
  };
  if (token === undefined) return own;
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  return {
    ...own,
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraHeader",
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
    GIT_CONFIG_KEY_1: "http.followRedirects",
    GIT_CONFIG_VALUE_1: "false",
  };
}

function assertOwnBranch(branch: string): void {
  if (!BRANCH_RE.test(branch)) throw new Error(`refusing to touch branch '${branch}'`);
}

/** Internal commits run without the repository's hooks and without signing. */
const ownCommit = (): string[] => [
  "-c",
  `core.hooksPath=${hostPlatform().nullDevice}`,
  "-c",
  "commit.gpgsign=false",
];

/** Refuses to act unless `branch` is a `code60/*` branch and is the one checked out. */
async function assertCheckedOut(worktree: string, branch: string): Promise<void> {
  assertOwnBranch(branch);
  const head = (await runGit(["symbolic-ref", "--quiet", "--short", "HEAD"], worktree)).trim();
  if (head !== branch) throw new Error(`refusing to touch branch '${head}'`);
}

const missingEntry = (error: unknown): null => {
  if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return null;
  throw error;
};

/**
 * Writes `file` into `worktree` as a regular file, in place of whatever was at its path. Missing
 * folders are created; a symbolic link or a file where a folder belongs is refused, so the write
 * never leaves the worktree. The text goes to a new file that then takes the path's place.
 */
async function writeOwnFile(worktree: string, file: OwnFile): Promise<void> {
  const segments = file.path.split("/");
  const name = segments.pop();
  const cannot = (why: string) =>
    new Error(`Code60 cannot write ${file.path.slice(0, 200)}: ${why}.`);
  if (
    !name ||
    segments[0] === ".git" ||
    [...segments, name].some((part) => ["", ".", ".."].includes(part) || /[\\\0]/.test(part))
  )
    throw cannot("it is not a plain path inside the repository");
  let directory = worktree;
  for (const segment of segments) {
    directory = join(directory, segment);
    const info = await lstat(directory).catch(missingEntry);
    if (!info) await mkdir(directory);
    else if (!info.isDirectory()) throw cannot(`${segment} is not a folder`);
  }
  const target = join(directory, name);
  if ((await lstat(target).catch(missingEntry))?.isDirectory())
    throw cannot("a folder is in its place");
  const temporary = join(directory, `.code60-${randomUUID()}.tmp`);
  const handle = await hostPlatform().openNoFollow(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
  );
  try {
    await handle.writeFile(file.text);
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** Whether Git's ignore rules keep `path` out of `git add -A`; a tracked file never is. */
async function ignoredByGit(worktree: string, path: string): Promise<boolean> {
  try {
    await runGit(["check-ignore", "--quiet", "--", path], worktree);
    return true;
  } catch (error) {
    if (error instanceof GitError && error.exitCode === 1) return false;
    throw error;
  }
}

async function mergeInProgress(worktree: string): Promise<boolean> {
  try {
    await runGit(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], worktree);
    return true;
  } catch {
    return false;
  }
}

/** The repository's own author when it has one; otherwise a Code60 identity for this commit. */
async function ownIdentity(worktree: string): Promise<Record<string, string>> {
  const configured = async (key: string) => {
    try {
      return (await runGit(["config", "--get", key], worktree)).trim() !== "";
    } catch {
      return false;
    }
  };
  if ((await configured("user.name")) && (await configured("user.email"))) return {};
  return {
    GIT_AUTHOR_NAME: "Code60",
    GIT_AUTHOR_EMAIL: "workflow@code60.invalid",
    GIT_COMMITTER_NAME: "Code60",
    GIT_COMMITTER_EMAIL: "workflow@code60.invalid",
  };
}

export function parseWorktrees(output: string): { path: string; branch: string | null }[] {
  const worktrees: { path: string; branch: string | null }[] = [];
  let current: { path: string; branch: string | null; bare: boolean } | undefined;
  const save = () => {
    if (current && !current.bare) worktrees.push({ path: current.path, branch: current.branch });
  };
  for (const field of output.split("\0")) {
    if (field.startsWith("worktree ")) {
      save();
      current = { path: field.slice("worktree ".length), branch: null, bare: false };
    } else if (current && field.startsWith("branch refs/heads/")) {
      current.branch = field.slice("branch refs/heads/".length);
    } else if (current && field === "bare") {
      current.bare = true;
    }
  }
  save();
  return worktrees;
}

async function logicalSize(root: string, current: () => boolean): Promise<number | null> {
  const pending = [root];
  let bytes = 0;
  while (pending.length > 0) {
    if (!current()) return null;
    const directory = pending.pop();
    if (!directory) continue;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!current()) return null;
      if (directory === root && entry.name === ".git") continue;
      const path = join(directory, entry.name);
      const info = await lstat(path);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) pending.push(path);
      else if (info.isFile()) bytes += info.size;
    }
  }
  return current() ? bytes : null;
}

async function summarizeWorktree(
  worktree: {
    path: string;
    branch: string | null;
  },
  options: WorktreeReadOptions,
): Promise<GitWorktree | undefined> {
  let root: Awaited<ReturnType<typeof lstat>>;
  try {
    root = await lstat(worktree.path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    return { ...worktree, createdAt: null, sizeBytes: null };
  }
  if (!root.isDirectory()) return undefined;
  const createdAt =
    Number.isFinite(root.birthtimeMs) && root.birthtimeMs > 0
      ? new Date(root.birthtimeMs).toISOString()
      : null;
  let sizeBytes: number | null = null;
  try {
    if (options.sizes !== false)
      sizeBytes = await logicalSize(worktree.path, options.current ?? (() => true));
  } catch {
    // An unreadable file or directory makes the total unknown, not a misleading partial size.
  }
  return { ...worktree, createdAt, sizeBytes };
}

/**
 * Runs `op` with a temporary index that mirrors the worktree's files, so diffs
 * include untracked files without changing the worktree's own index.
 */
async function withSnapshotIndex<T>(
  worktree: string,
  op: (env: Record<string, string>) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), "code60-index-"));
  try {
    const index = join(dir, "index");
    const env = { GIT_INDEX_FILE: index };
    // Seed a fresh index from HEAD instead of copying the worktree's index so stale stat-cache
    // entries cannot mask same-second, same-byte-length edits (racy git).
    await runGit(["read-tree", "HEAD"], worktree, { env, signal }).catch((error) => {
      if (signal?.aborted || !(error instanceof GitError)) throw error;
    });
    signal?.throwIfAborted();
    await runGit(["add", "-A", "--", "."], worktree, { env, signal });
    signal?.throwIfAborted();
    return await op(env);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The UTF-8 text of `bytes`, or undefined when they are not valid UTF-8. */
function strictUtf8(bytes: Uint8Array): string | undefined {
  try {
    // ignoreBOM keeps a leading byte order mark, as Buffer#toString did, so content is unchanged.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function statusFromLetter(letter: string): ChangeStatus {
  switch (letter[0]) {
    case "A":
    case "C":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    default:
      return "modified";
  }
}

export function parseNameStatus(output: string, untracked: ReadonlySet<string>): ChangedFile[] {
  const fields = output.split("\0");
  const files: ChangedFile[] = [];
  for (let i = 0; i < fields.length; ) {
    const letter = fields[i++];
    if (letter === undefined || letter === "") continue;
    if (letter[0] === "R" || letter[0] === "C") {
      i++; // source path
    }
    const path = fields[i++];
    if (path === undefined) break;
    let status = statusFromLetter(letter);
    if (status === "added" && untracked.has(path)) status = "untracked";
    files.push({ path, status });
  }
  return files;
}

/**
 * Repository configuration Code60 writes before creating a worktree, so an agent's own `git`
 * commands inside it behave like Code60's. On Windows that is `core.longpaths`, in the shared
 * local configuration (never `extensions.worktreeConfig`); line endings stay with the
 * repository's `.gitattributes`.
 */
export function worktreeConfigCommands(host: HostPlatform = hostPlatform()): string[][] {
  return host.os === "win32" ? [["config", "--local", "core.longpaths", "true"]] : [];
}

export interface CreateGitOptions {
  /** The URL the Factory's push sends to; tests point it at a local repository. */
  pushUrl?: (repository: FactoryPushTarget["repository"]) => string;
}

export function createGit(options: CreateGitOptions = {}): Git {
  const pushUrl = options.pushUrl ?? githubPushUrl;
  return {
    setup: gitSetup,
    tasks: taskGit,
    codebase: codebaseGit,
    exportTree,
    async reviewSnapshot(worktree, base, signal, captured) {
      const read = async (env: Record<string, string>) => {
        const tree = captured ?? (await runGit(["write-tree"], worktree, { env, signal })).trim();
        const raw = await runGit(
          ["diff", "--raw", "--no-abbrev", "-z", "-M", base, tree, "--"],
          worktree,
          { env, signal },
        );
        const fields = raw.split("\0");
        const files: ReviewSnapshotFile[] = [];
        let bytes = 0;
        let truncated = false;
        for (let index = 0; index < fields.length && fields[index]; ) {
          signal?.throwIfAborted();
          const header = fields[index++]?.match(
            /^:(\d+) (\d+) ([a-f0-9]+) ([a-f0-9]+) ([A-Z])\d*$/,
          );
          if (!header) throw new Error("Invalid Git review file listing");
          const [, beforeMode, afterMode, before, after, letter] = header;
          const oldPath = fields[index++];
          const path = letter === "R" || letter === "C" ? fields[index++] : oldPath;
          if (!path || !oldPath || !before || !after) throw new Error("Invalid Git review path");
          if (files.length >= 1_000) {
            truncated = true;
            continue;
          }
          let limitation: string | undefined;
          const content = async (oid: string, mode: string | undefined) => {
            if (/^0+$/.test(oid)) return "";
            if (mode !== "100644" && mode !== "100755") {
              limitation =
                mode === "120000" ? "Symbolic link" : "Submodule or unsupported file type";
              return "";
            }
            const size = Number(
              (await runGit(["cat-file", "-s", oid], worktree, { signal })).trim(),
            );
            if (!Number.isFinite(size) || size > 1_048_576 || bytes + size > 8_388_608) {
              limitation =
                size > 1_048_576 ? "File exceeds 1 MiB" : "Revision content limit reached";
              return "";
            }
            bytes += size;
            const blob = await runGitBytes(["cat-file", "blob", oid], worktree, { signal });
            // Decode strictly: a lossy decode turns invalid bytes into U+FFFD, which a valid
            // UTF-8 file may also contain, so that character cannot be the binary test.
            const text = strictUtf8(blob);
            if (text === undefined || text.includes("\0")) {
              limitation = "Binary or non-UTF-8 file";
              return "";
            }
            return text;
          };
          const original = await content(before, beforeMode);
          const modified = await content(after, afterMode);
          files.push({
            path,
            oldPath,
            status:
              letter === "R"
                ? "renamed"
                : letter === "A"
                  ? "added"
                  : letter === "D"
                    ? "deleted"
                    : "modified",
            fingerprint: `${beforeMode}:${before}:${afterMode}:${after}`,
            original: limitation ? "" : original,
            modified: limitation ? "" : modified,
            ...(limitation ? { limitation } : {}),
          });
        }
        return { files, truncated };
      };
      return captured ? read({}) : withSnapshotIndex(worktree, read, signal);
    },
    async originUrl(cwd, signal) {
      try {
        return (await runGit(["remote", "get-url", "origin"], cwd, { signal })).trim() || null;
      } catch (error) {
        if (signal?.aborted || !(error instanceof GitError)) throw error;
        return null;
      }
    },
    async repoInfo(cwd) {
      let out: string;
      try {
        out = await runGit(
          ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"],
          cwd,
        );
      } catch (error) {
        if (error instanceof GitError) throw new Error("not inside a Git working tree");
        throw error;
      }
      const [topLevel, commonDir] = out.trim().split("\n");
      if (topLevel === undefined || commonDir === undefined) {
        throw new Error("could not determine the Git repository");
      }
      return { topLevel: normalize(topLevel), commonDir: normalize(commonDir) };
    },

    async listWorktrees(repoDir, options = {}) {
      const output = await runGit(["worktree", "list", "--porcelain", "-z"], repoDir);
      const worktrees = parseWorktrees(output).map((item) => ({
        ...item,
        path: normalize(item.path),
      }));
      const summaries = await Promise.all(
        worktrees.map((worktree) => summarizeWorktree(worktree, options)),
      );
      return summaries.filter((worktree): worktree is GitWorktree => worktree !== undefined);
    },

    async changedPaths(repoDir, base, head) {
      for (const commit of [base, head])
        if (!COMMIT_RE.test(commit)) throw new Error("A full commit hash is required");
      const out = await runGit(
        ["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", base, head, "--"],
        repoDir,
      );
      return out.split("\0").filter((path) => path !== "");
    },

    async resolveCommit(repoDir, rev) {
      if (rev === "" || rev.startsWith("-")) throw new Error(`invalid revision '${rev}'`);
      try {
        const out = await runGit(["rev-parse", "--verify", "--quiet", `${rev}^{commit}`], repoDir);
        return out.trim();
      } catch {
        throw new Error(`unknown revision '${rev}'`);
      }
    },

    async addWorktree({ repoDir, path, branch, base }, signal) {
      assertOwnBranch(branch);
      await coordinateMetadata(
        repoDir,
        async () => {
          const run = (args: readonly string[]) =>
            signal ? runSetupGit(args, repoDir, signal) : runGit(args, repoDir);
          for (const config of worktreeConfigCommands()) await run(config);
          await run(["worktree", "add", "--quiet", "-b", branch, path, base]);
        },
        signal,
      );
    },

    async removeWorktree(repoDir, path, branch) {
      assertOwnBranch(branch);
      return coordinateMetadata(repoDir, async () => {
        const list = await runGit(["worktree", "list", "--porcelain", "-z"], repoDir);
        const inventory = parseWorktrees(list);
        let registered: (typeof inventory)[number] | undefined;
        for (const worktree of inventory) {
          if (await samePath(worktree.path, path)) {
            registered = worktree;
            break;
          }
        }
        if (registered) {
          if (registered.branch !== branch)
            throw new Error("refusing to remove a worktree whose branch does not match the run");
          // A removal failure must never fall through to branch deletion.
          await runGit(["worktree", "remove", "--force", registered.path], repoDir);
        }
        for (const worktree of parseWorktrees(
          await runGit(["worktree", "list", "--porcelain", "-z"], repoDir),
        )) {
          if (worktree.branch === branch)
            throw new Error("refusing to delete a branch still registered to a worktree");
        }
        try {
          await runGit(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repoDir);
        } catch {
          return;
        }
        await runGit(["branch", "-D", branch], repoDir);
      });
    },

    ignored: ignoredByGit,

    async commitWorktree(worktree, branch, message, file) {
      await assertCheckedOut(worktree, branch);
      if (file) {
        await writeOwnFile(worktree, file);
        if (await ignoredByGit(worktree, file.path))
          throw new Error(
            `Git ignores ${file.path.slice(0, 200)}, so it cannot be committed. Stop ignoring .code60/specs in the repository, or keep specs in Code60 only.`,
          );
      }
      await runGit(["add", "-A", "--", "."], worktree);
      const merging = await mergeInProgress(worktree);
      const staged = await runGit(["status", "--porcelain", "-z"], worktree);
      if (staged !== "" || merging)
        await runGit(
          [...ownCommit(), "commit", "--quiet", "--no-verify", "-m", message],
          worktree,
          {
            env: await ownIdentity(worktree),
          },
        );
      const head = (await runGit(["rev-parse", "HEAD"], worktree)).trim();
      if (file) {
        const listed = await runGit(["ls-tree", "--name-only", head, "--", file.path], worktree);
        if (listed.trim() !== file.path)
          throw new Error(`${file.path.slice(0, 200)} was written but is not in the commit.`);
      }
      return head;
    },

    async pushFactoryBranch(repoDir, branch, commit, target, to, signal, force = false) {
      for (const name of [branch, target])
        if (!BRANCH_RE.test(name)) throw new Error(`refusing to push branch '${name}'`);
      if (!COMMIT_RE.test(commit)) throw new Error("refusing to push: not a full commit hash");
      const { owner, name } = to.repository;
      if (!GITHUB_OWNER_RE.test(owner) || !GITHUB_NAME_RE.test(name) || /^\.\.?$/.test(name))
        throw new Error("refusing to push: not a GitHub repository");
      if (!PUSH_TOKEN_RE.test(to.token)) throw new Error("refusing to push: not a GitHub token");
      const tip = (
        await runGit(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`], repoDir)
      ).trim();
      if (tip !== commit) throw new Error(`refusing to push: '${branch}' is not at that commit`);
      const common = (
        await runGit(["rev-parse", "--path-format=absolute", "--git-common-dir"], repoDir)
      ).trim();
      // The push runs from an empty repository of its own that borrows the project's objects, so
      // the project's configuration and hooks, which its agents can write, never see the token.
      const temporary = await mkdtemp(join(tmpdir(), "code60-factory-push-"));
      try {
        const global = join(temporary, "config");
        const gitDir = join(temporary, "push.git");
        await writeFile(global, "");
        await runGit(["init", "--quiet", "--bare", "--template="], temporary, {
          env: pushEnvironment(gitDir, global),
          signal,
        });
        await mkdir(join(gitDir, "objects", "info"), { recursive: true });
        await writeFile(
          join(gitDir, "objects", "info", "alternates"),
          `${join(normalize(common), "objects")}\n`,
        );
        // Without force, Git refuses it unless the remote branch is new or an ancestor.
        await runGit(
          [
            "-c",
            `core.hooksPath=${hostPlatform().nullDevice}`,
            "push",
            "--quiet",
            "--no-verify",
            "--no-follow-tags",
            ...(force ? ["--force"] : []),
            pushUrl(to.repository),
            `${commit}:refs/heads/${target}`,
          ],
          temporary,
          { env: pushEnvironment(gitDir, global, to.token), timeoutMs: PUSH_TIMEOUT_MS, signal },
        );
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    },

    async fetchFactoryBase(repoDir, base, to, signal) {
      if (!FACTORY_BASE_RE.test(base) || /\.\.|\/\/|\/$|\.lock$|\/\./.test(base))
        throw new Error("refusing to fetch: not a branch name");
      const { owner, name } = to.repository;
      if (!GITHUB_OWNER_RE.test(owner) || !GITHUB_NAME_RE.test(name) || /^\.\.?$/.test(name))
        throw new Error("refusing to fetch: not a GitHub repository");
      if (!PUSH_TOKEN_RE.test(to.token)) throw new Error("refusing to fetch: not a GitHub token");
      const common = (
        await runGit(["rev-parse", "--path-format=absolute", "--git-common-dir"], repoDir)
      ).trim();
      const objects = join(normalize(common), "objects");
      // As the push: an empty repository of its own, so nothing a project's agents can write
      // (configuration, hooks) sees the token. It borrows the project's objects, and names the
      // project's own commits so that GitHub sends only what is missing.
      const temporary = await mkdtemp(join(tmpdir(), "code60-factory-fetch-"));
      try {
        const global = join(temporary, "config");
        const gitDir = join(temporary, "fetch.git");
        await writeFile(global, "");
        const quiet = pushEnvironment(gitDir, global);
        await runGit(["init", "--quiet", "--bare", "--template="], temporary, {
          env: quiet,
          signal,
        });
        await mkdir(join(gitDir, "objects", "info"), { recursive: true });
        await writeFile(join(gitDir, "objects", "info", "alternates"), `${objects}\n`);
        const known = (
          await runGit(
            ["for-each-ref", "--count=64", "--sort=-committerdate", "--format=%(objectname)"],
            repoDir,
          )
        )
          .split("\n")
          .filter((line) => COMMIT_RE.test(line));
        for (const [index, commit] of [...new Set(known)].entries())
          await runGit(["update-ref", `refs/known/${index}`, commit], temporary, { env: quiet });
        await runGit(
          [
            "-c",
            `core.hooksPath=${hostPlatform().nullDevice}`,
            "fetch",
            "--quiet",
            "--no-tags",
            "--no-recurse-submodules",
            "--no-write-fetch-head",
            pushUrl(to.repository),
            `+refs/heads/${base}:refs/heads/fetched`,
          ],
          temporary,
          { env: pushEnvironment(gitDir, global, to.token), timeoutMs: PUSH_TIMEOUT_MS, signal },
        );
        const commit = (
          await runGit(
            ["rev-parse", "--verify", "--quiet", "refs/heads/fetched^{commit}"],
            temporary,
            {
              env: quiet,
            },
          )
        ).trim();
        if (!COMMIT_RE.test(commit)) throw new Error("the fetch returned no commit");
        // No token from here on: a local copy into the project's objects, kept alive by a ref
        // of Code60's own until the merge holds it.
        await runGit(
          [
            "-c",
            `core.hooksPath=${hostPlatform().nullDevice}`,
            "fetch",
            "--quiet",
            "--no-tags",
            "--no-recurse-submodules",
            "--no-write-fetch-head",
            gitDir,
            "+refs/heads/fetched:refs/code60/factory-base",
          ],
          repoDir,
          { timeoutMs: PUSH_TIMEOUT_MS, signal },
        );
        return commit;
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    },

    async mergeFactoryBase(worktree, branch, base) {
      if (!BRANCH_RE.test(branch)) throw new Error(`refusing to merge into '${branch}'`);
      if (!COMMIT_RE.test(base)) throw new Error("refusing to merge: not a full commit hash");
      await assertCheckedOut(worktree, branch);
      // A merge that a restart cut short is started again from the branch as it was.
      if (await mergeInProgress(worktree)) await runGit(["merge", "--abort"], worktree);
      const head = async () => (await runGit(["rev-parse", "HEAD"], worktree)).trim();
      const held = await runGit(["merge-base", "--is-ancestor", base, "HEAD"], worktree).then(
        () => true,
        () => false,
      );
      if (held) {
        // Merged before. A tip that is still the commit with conflicts says which files are open.
        const [subject, ...body] = (
          await runGit(["log", "-1", "--format=%B", "HEAD"], worktree)
        ).split("\n");
        const conflicts =
          subject === FACTORY_CONFLICT_SUBJECT ? body.filter((line) => line !== "") : [];
        return { commit: await head(), merged: false, conflicts };
      }
      const env = await ownIdentity(worktree);
      try {
        await runGit(
          [
            ...ownCommit(),
            "-c",
            "merge.conflictStyle=diff3",
            "merge",
            "--quiet",
            "--no-ff",
            "--no-verify",
            "-m",
            FACTORY_MERGE_SUBJECT,
            base,
          ],
          worktree,
          { env },
        );
      } catch (error) {
        const conflicts = (await runGit(["diff", "--name-only", "--diff-filter=U", "-z"], worktree))
          .split("\0")
          .filter(Boolean);
        // Anything but a conflict left nothing to resolve: report it as it is.
        if (conflicts.length === 0) throw error;
        if (conflicts.some((file) => file.includes("\n"))) {
          await runGit(["merge", "--abort"], worktree);
          throw new Error("a file in conflict has a line break in its name");
        }
        // Committed as Git left it, so that a repair task can resolve the files like any others.
        await runGit(["add", "-A", "--", "."], worktree);
        await runGit(
          [
            ...ownCommit(),
            "commit",
            "--quiet",
            "--no-verify",
            "-m",
            `${FACTORY_CONFLICT_SUBJECT}\n\n${conflicts.join("\n")}`,
          ],
          worktree,
          { env },
        );
        return { commit: await head(), merged: true, conflicts };
      }
      return { commit: await head(), merged: true, conflicts: [] };
    },

    async takeFactoryHead(worktree, branch, commit, base) {
      if (!FACTORY_BRANCH_RE.test(branch)) throw new Error(`refusing to move '${branch}'`);
      if (!COMMIT_RE.test(commit) || !COMMIT_RE.test(base))
        throw new Error("refusing to move a branch: not a full commit hash");
      await assertCheckedOut(worktree, branch);
      const held = (await runGit(["merge-base", commit, base], worktree)).trim();
      if (!COMMIT_RE.test(held)) throw new Error("the commit shares no history with its base");
      // `--keep` refuses, and changes nothing, where uncommitted work would be overwritten.
      await runGit(["reset", "--quiet", "--keep", commit], worktree);
      return held;
    },

    async mergeBranch(worktree, into, from, message) {
      assertOwnBranch(from);
      await assertCheckedOut(worktree, into);
      try {
        await runGit(
          [...ownCommit(), "merge", "--quiet", "--no-ff", "--no-verify", "-m", message, from],
          worktree,
          { env: await ownIdentity(worktree) },
        );
      } catch (error) {
        const conflicts = (await runGit(["diff", "--name-only", "--diff-filter=U", "-z"], worktree))
          .split("\0")
          .filter(Boolean);
        // Anything but a conflict left nothing to resolve: report it as it is.
        if (conflicts.length === 0) throw error;
        return { conflicts };
      }
      return { commit: (await runGit(["rev-parse", "HEAD"], worktree)).trim() };
    },

    async abortMerge(worktree, branch) {
      await assertCheckedOut(worktree, branch);
      if (await mergeInProgress(worktree)) await runGit(["merge", "--abort"], worktree);
    },

    async pruneWorktrees(repoDir, expire, signal) {
      if (!/^\d+\.(?:seconds?|minutes?|hours?|days?)\.ago$/.test(expire)) {
        throw new Error(`invalid worktree prune expiry '${expire}'`);
      }
      await coordinateMetadata(
        repoDir,
        async () => {
          await runGit(["worktree", "prune", `--expire=${expire}`], repoDir, { signal });
        },
        signal,
      );
    },

    async diff(worktree, base, signal, exclude = [], context) {
      const left = exclude.map((path) => `:(top,literal,exclude)${path}`);
      return withSnapshotIndex(
        worktree,
        (env) =>
          runGit(
            [
              "diff",
              "--cached",
              "--no-color",
              "--no-ext-diff",
              ...(context === undefined ? [] : [`--unified=${Math.max(0, Math.trunc(context))}`]),
              base,
              "--",
              ...left,
            ],
            worktree,
            {
              env,
              timeoutMs: 120_000,
              signal,
            },
          ),
        signal,
      );
    },

    async commitDiff(repoDir, base, commit, signal) {
      if (!COMMIT_RE.test(base) || !COMMIT_RE.test(commit))
        throw new Error("A full commit hash is required");
      return runGit(
        ["diff", "--no-color", "--no-ext-diff", "--no-textconv", `${base}...${commit}`, "--"],
        repoDir,
        { timeoutMs: 120_000, signal },
      );
    },

    async changedFiles(worktree, base) {
      const untrackedOut = await runGit(
        ["ls-files", "-z", "--others", "--exclude-standard"],
        worktree,
      );
      const untracked = new Set(untrackedOut.split("\0").filter((p) => p !== ""));
      const out = await withSnapshotIndex(worktree, (env) =>
        runGit(["diff", "--cached", "--name-status", "-z", "-M", base, "--"], worktree, { env }),
      );
      return parseNameStatus(out, untracked);
    },
  };
}
