import { execFileSync } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { cloneRepository } from "./clone.js";

let base: string;
let source: string;
let parent: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "code60-clone-")));
  source = join(base, "source");
  parent = join(base, "workspaces");
  await mkdir(source);
  await mkdir(parent);
  git(source, "init", "--quiet", "--initial-branch=main");
  git(source, "config", "user.email", "clone@example.invalid");
  git(source, "config", "user.name", "Clone Test");
  git(source, "config", "commit.gpgsign", "false");
  await writeFile(join(source, "README.md"), "hello");
  git(source, "add", ".");
  git(source, "commit", "--quiet", "-m", "initial");
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

it("clones into the named directory with its origin and leaves no staging folder", async () => {
  await cloneRepository({ url: source, parent, name: "code60" });
  expect(await readFile(join(parent, "code60", "README.md"), "utf8")).toBe("hello");
  expect(git(join(parent, "code60"), "remote", "get-url", "origin").trim()).toBe(source);
  expect(await readdir(parent)).toEqual(["code60"]);
});

it("never overwrites an existing destination of any kind", async () => {
  await writeFile(join(parent, "code60"), "mine");
  await expect(cloneRepository({ url: source, parent, name: "code60" })).rejects.toThrow(
    /already exists/,
  );
  expect(await readFile(join(parent, "code60"), "utf8")).toBe("mine");
  await rm(join(parent, "code60"));
  await mkdir(join(parent, "code60"));
  await expect(cloneRepository({ url: source, parent, name: "code60" })).rejects.toThrow(
    /already exists/,
  );
  expect(await readdir(join(parent, "code60"))).toEqual([]);
  expect(await readdir(parent)).toEqual(["code60"]);
});

it("removes its staging directory and creates no destination when Git fails", async () => {
  await expect(
    cloneRepository({ url: join(base, "missing"), parent, name: "code60" }),
  ).rejects.toThrow(/git clone failed/);
  expect(await readdir(parent)).toEqual([]);
});

it("refuses names that are not a single plain path segment", async () => {
  for (const name of ["", ".", "..", "a/b", "../escape", "-flag", "a\0b", "a\\b"])
    await expect(cloneRepository({ url: source, parent, name })).rejects.toThrow(/path segment/);
  expect(await readdir(parent)).toEqual([]);
  await expect(lstat(join(base, "escape"))).rejects.toThrow();
});

it("stops a cancelled clone and cleans up", async () => {
  const controller = new AbortController();
  controller.abort(new Error("stop"));
  await expect(
    cloneRepository({ url: source, parent, name: "code60", signal: controller.signal }),
  ).rejects.toThrow("stop");
  expect(await readdir(parent)).toEqual([]);
});

it("times out a stalled clone and cleans up", async () => {
  await expect(
    cloneRepository({ url: source, parent, name: "code60", timeoutMs: 1 }),
  ).rejects.toThrow(/timed out|git clone failed/);
  expect(await readdir(parent)).toEqual([]);
});
