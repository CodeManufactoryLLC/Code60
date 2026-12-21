import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { hostPlatform, PRIVATE_DIRECTORY_MODE } from "../platform/index.js";

/** Clear caller Git env vars so nested worktree or hook invocations cannot redirect snapshots. */
function gitEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of [
    "GIT_DIR",
    "GIT_COMMON_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_PREFIX",
  ]) {
    delete env[key];
  }
  return env;
}

function runGit(root: string, args: readonly string[], env = gitEnvironment()): string {
  return execFileSync(
    "git",
    [
      "-C",
      root,
      "-c",
      `core.hooksPath=${hostPlatform().nullDevice}`,
      "-c",
      "core.fsmonitor=false",
      ...args,
    ],
    {
      env,
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  ).trimEnd();
}

export function resolveWorkflowRepository(path: string): string {
  if (!isAbsolute(path)) {
    throw new Error("Supply the absolute path of the existing project.");
  }
  return realpathSync(runGit(path, ["rev-parse", "--show-toplevel"]));
}

function projectObjects(root: string): string {
  return runGit(root, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]);
}

function privateObjectEnv(root: string, dir: string): NodeJS.ProcessEnv {
  const objects = join(dir, "objects");
  mkdirSync(objects, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  return {
    ...gitEnvironment(),
    GIT_OBJECT_DIRECTORY: objects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(projectObjects(root)),
  };
}

/**
 * Captures the working tree (tracked + non-ignored untracked files) using a disposable index
 * and private Git objects, leaving HEAD, branches, and staging untouched.
 */
export function snapshotWorkflowTree(root: string, dir: string): string {
  const indexFile = join(dir, `${randomUUID()}.index`);
  const env = { ...privateObjectEnv(root, dir), GIT_INDEX_FILE: indexFile };
  const currentIndex = runGit(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
  try {
    if (existsSync(currentIndex)) copyFileSync(currentIndex, indexFile);
    runGit(root, ["add", "-A", "--", "."], env);
    return runGit(root, ["write-tree"], env);
  } finally {
    rmSync(indexFile, { force: true });
  }
}

export function writeWorkflowPatch(
  root: string,
  dir: string,
  baseline: string,
  revision: string,
  fd: number,
): void {
  execFileSync(
    "git",
    ["-C", root, "diff", "--no-ext-diff", "--no-textconv", "--binary", baseline, revision],
    {
      env: privateObjectEnv(root, dir),
      stdio: ["ignore", fd, "pipe"],
      timeout: 120_000,
    },
  );
}

/**
 * A bare repository in workflow scratch lets the verifier read either tree with --git-dir.
 * Snapshots may reuse unchanged blobs from the project. Borrow both stores without adding
 * private objects, refs or alternates to the checkout, or changing Git for the task's checks.
 */
export function workflowReviewRepository(root: string, dir: string, scratch: string): string {
  const gitDir = mkdtempSync(join(scratch, "review-"));
  const format = runGit(root, ["rev-parse", "--show-object-format"]);
  runGit(gitDir, ["init", "--quiet", "--bare", "--template=", "--object-format=" + format]);
  const stores = [realpathSync(join(dir, "objects")), projectObjects(root)];
  if (stores.some((path) => /[\r\n]/.test(path))) throw new Error("Invalid Git object store path.");
  const info = join(gitDir, "objects", "info");
  mkdirSync(info, { recursive: true });
  writeFileSync(join(info, "alternates"), stores.join("\n") + "\n");
  return gitDir;
}

/** Paths that differ between two captured trees of the same repository. */
export function workflowChangedFiles(
  root: string,
  dir: string,
  from: string,
  to: string,
): string[] {
  if (from === to) return [];
  return runGit(
    root,
    ["diff", "--no-ext-diff", "--no-textconv", "--name-only", "-z", from, to],
    privateObjectEnv(root, dir),
  )
    .split("\0")
    .filter((path) => path !== "");
}
