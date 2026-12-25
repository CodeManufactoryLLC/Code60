import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createRecordStore, defaultDeps, privateRecordFs, type RunRecord } from "../core/index.js";
import { workerCleanup } from "./archive-workers.js";

let home: string;
let repo: string;
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "code60-archive-workers-")));
  repo = join(home, "shop");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Test");
  await writeFile(join(repo, "README.md"), "shop\n");
  git("add", "README.md");
  git("commit", "-q", "-m", "start");
});
afterEach(() => rm(home, { recursive: true, force: true }));
/** Where core keeps a Git project's run records: `code60/runs` in its common Git folder. */
const runsDir = (common: string) => join(common, "code60", "runs");
/** A private state home, so a folder outside Git never reads the person's own. */
const env = () => ({ XDG_STATE_HOME: join(home, "state"), HOME: home });

const record = (id: string, over: Partial<RunRecord> = {}): RunRecord => ({
  id,
  agent: "claude",
  status: "finished",
  firstPrompt: "p",
  turns: 1,
  base: git("rev-parse", "HEAD").trim(),
  branch: `code60/${id}`,
  worktree: join(home, "worktrees", id),
  ownerPid: 2_147_483_000,
  startedAt: "2026-12-24T00:00:00.000Z",
  ...over,
});

async function worker(id: string, over: Partial<RunRecord> = {}) {
  const saved = record(id, over);
  git("worktree", "add", "-q", "-b", `code60/${id}`, saved.worktree, "HEAD");
  const common = join(repo, ".git");
  await createRecordStore(privateRecordFs(), runsDir(common)).save(saved);
  return saved;
}

const branches = () =>
  git("branch", "--format=%(refname:short)").split("\n").filter(Boolean).sort();
const runs = () => readdir(runsDir(join(repo, ".git"))).then((names) => names.sort());

it("removes only the owned workers' worktrees, local code60/ branches and records", async () => {
  const mine = await worker("mine", { ownerAddress: "chat:owner-1" });
  await worker("theirs", { ownerAddress: "chat:owner-2" });
  const cleanup = workerCleanup(defaultDeps(), env());
  const left = await cleanup(repo, (run) => run.ownerAddress === "chat:owner-1");
  expect(left).toEqual([]);
  expect(branches()).toEqual(["code60/theirs", "main"]);
  expect(await runs()).toEqual(["theirs"]);
  expect(git("worktree", "list", "--porcelain")).not.toContain(mine.worktree);
  // The project folder itself is untouched.
  expect((await readdir(repo)).sort()).toEqual([".git", "README.md"]);
});

it("hears only of workers whose worktree it removed, not ones already discarded (#1123)", async () => {
  await worker("live", { ownerAddress: "chat:owner-1" });
  const store = createRecordStore(privateRecordFs(), runsDir(join(repo, ".git")));
  await store.save(record("branchless", { ownerAddress: "chat:owner-1", branch: null }));
  await store.save(
    record("discarded", { ownerAddress: "chat:owner-1", discardedAt: "2026-12-24T01:00:00.000Z" }),
  );
  const heard: string[] = [];
  const left = await workerCleanup(defaultDeps(), env())(
    repo,
    (run) => run.ownerAddress === "chat:owner-1",
    (run) => heard.push(run.id),
  );
  expect(left).toEqual([]);
  expect(heard).toEqual(["live"]);
  expect(await runs()).not.toContain("live");
});

it("refuses a worker that is still running and reports it, then removes the rest", async () => {
  await worker("busy", { ownerAddress: "chat:owner-1", status: "running", ownerPid: process.pid });
  await worker("done", { ownerAddress: "chat:owner-1" });
  const left = await workerCleanup(defaultDeps(), env())(
    repo,
    (run) => run.ownerAddress === "chat:owner-1",
  );
  expect(left).toHaveLength(1);
  expect(left[0]).toMatch(/^Worker busy in shop: .*running/);
  expect(branches()).toEqual(["code60/busy", "main"]);
  expect(await runs()).toEqual(["busy"]);
});

it("never deletes a branch that is not a code60/ branch", async () => {
  await worker("odd", { ownerAddress: "chat:owner-1" });
  // A record that names the project's own branch is refused by Git's own-branch guard.
  const common = join(repo, ".git");
  await createRecordStore(privateRecordFs(), runsDir(common)).save(
    record("main-run", { ownerAddress: "chat:owner-1", branch: "main", worktree: repo }),
  );
  const left = await workerCleanup(defaultDeps(), env())(
    repo,
    (run) => run.ownerAddress === "chat:owner-1",
  );
  expect(left.join("\n")).toMatch(/main-run/);
  expect(branches()).toEqual(["main"]);
  expect((await readdir(repo)).sort()).toEqual([".git", "README.md"]);
});

it("finds nothing to remove in a folder without runs, and reads only its own state home", async () => {
  const left = await workerCleanup(defaultDeps(), env())(join(home, "plain"), () => true);
  expect(left).toEqual([]);
});

it("says so when the project's runs cannot be read", async () => {
  await mkdir(join(repo, ".git", "code60"), { recursive: true });
  await writeFile(runsDir(join(repo, ".git")), "not a folder");
  const left = await workerCleanup(defaultDeps(), env())(repo, () => true);
  expect(left).toEqual([
    "The workers in shop could not be read, so their worktrees were left in place.",
  ]);
});
