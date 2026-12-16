import { execFileSync } from "node:child_process";
import {
  chmod,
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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CODE60_CLONE_DIRECTORY, CODE60_REPOSITORY_URL } from "../bridge/index.js";
import { USER_ERROR_TEXT_BYTES } from "../platform/index.js";
import { CloneCode60Service } from "./clone-code60.js";

let base: string;
let source: string;
let root: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
const yes = async () => true;
const no = async () => false;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "code60-clone-service-")));
  source = join(base, "source");
  root = join(base, "workspaces");
  await mkdir(source);
  await mkdir(root);
  git(source, "init", "--quiet", "--initial-branch=main");
  git(source, "config", "user.email", "clone@example.invalid");
  git(source, "config", "user.name", "Clone Test");
  git(source, "config", "commit.gpgsign", "false");
  await writeFile(join(source, "package.json"), "{}");
  git(source, "add", ".");
  git(source, "commit", "--quiet", "-m", "initial");
});
afterEach(async () => {
  await chmod(root, 0o755).catch(() => {});
  await rm(base, { recursive: true, force: true });
});

const service = (overrides: Partial<ConstructorParameters<typeof CloneCode60Service>[0]> = {}) =>
  new CloneCode60Service({ available: true, roots: () => [root], url: source, ...overrides });

describe("Clone Code60 service", () => {
  it("is fixed to the public Code60 repository and checkout name by default", async () => {
    expect(CODE60_REPOSITORY_URL).toBe("https://github.com/CodeManufactoryLLC/code60.git");
    const status = await new CloneCode60Service({
      available: true,
      roots: () => [root],
    }).handle({ action: "status" }, yes);
    expect(status).toEqual({
      state: "ready",
      repositoryUrl: CODE60_REPOSITORY_URL,
      destination: join(root, CODE60_CLONE_DIRECTORY),
      message: null,
      detail: null,
    });
  });

  it("reports unavailable outside the container and never clones", async () => {
    const outside = service({ available: false });
    const status = await outside.handle({ action: "clone" }, yes);
    expect(status).toMatchObject({ state: "unavailable", destination: null });
    expect(await readdir(root)).toEqual([]);
  });

  it("reports unavailable when no configured root is a writable directory", async () => {
    await writeFile(join(base, "file"), "x");
    const status = await service({
      roots: () => [join(base, "missing"), join(base, "file")],
    }).read();
    expect(status).toMatchObject({ state: "unavailable", destination: null });
  });

  it("clones into the first writable root after confirmation, then reports cloned", async () => {
    const details: string[] = [];
    const clone = service({ roots: () => [join(base, "missing"), root] });
    const status = await clone.handle({ action: "clone" }, async (presentation, detail) => {
      expect(presentation).toBe("clone-code60");
      details.push(detail);
      return true;
    });
    expect(status).toMatchObject({ state: "cloned", destination: join(root, "code60") });
    expect(details).toHaveLength(1);
    expect(details[0]).toContain(join(root, "code60"));
    expect(await readFile(join(root, "code60", "package.json"), "utf8")).toBe("{}");
    expect(git(join(root, "code60"), "rev-parse", "--is-inside-work-tree").trim()).toBe("true");
    // A repeat request is idempotent and asks nothing.
    const again = await clone.handle({ action: "clone" }, async () => {
      throw new Error("must not confirm again");
    });
    expect(again.state).toBe("cloned");
  });

  it("downloads nothing when the confirmation is declined", async () => {
    const status = await service().handle({ action: "clone" }, no);
    expect(status.state).toBe("ready");
    expect(await readdir(root)).toEqual([]);
  });

  it("never overwrites a non-checkout destination", async () => {
    await mkdir(join(root, "code60"));
    await writeFile(join(root, "code60", "keep.txt"), "mine");
    const status = await service().handle({ action: "clone" }, async () => {
      throw new Error("must not confirm over an existing folder");
    });
    expect(status.state).toBe("blocked");
    expect(await readFile(join(root, "code60", "keep.txt"), "utf8")).toBe("mine");
  });

  it("shows a fixed failure message with Git's own words beside it, then recovers on retry", async () => {
    const broken = service({ url: join(base, "missing-source") });
    const failed = await broken.handle({ action: "clone" }, yes);
    expect(failed.state).toBe("failed");
    expect(failed.message).toBe("Clone failed. Check network access to GitHub and try again.");
    expect(failed.message).not.toContain(base);
    // Git's words reach the page apart from the fixed message (SEC-1.2.11).
    expect(failed.detail).toMatch(/^git clone failed: /);
    expect(failed.detail).toContain("missing-source");
    expect(await readdir(root)).toEqual([]);
    const retried = await service().handle({ action: "clone" }, yes);
    expect(retried.state).toBe("cloned");
    expect(retried.detail).toBeNull();
  });

  it("redacts and bounds Git's words before they reach the page", async () => {
    const token = ["ghp", "Ab9x".repeat(10)].join("_");
    const failed = await service({
      clone: async () => {
        throw new Error(
          `git clone failed: fatal: could not read from https://user:${token}@github.com/x.git ${"y".repeat(5000)}`,
        );
      },
    }).handle({ action: "clone" }, yes);
    expect(failed.state).toBe("failed");
    expect(failed.detail).toContain("fatal: could not read from");
    expect(failed.detail).not.toContain(token);
    expect(Buffer.byteLength(failed.detail ?? "")).toBeLessThanOrEqual(USER_ERROR_TEXT_BYTES);
  });

  it("runs one clone at a time and cancels it on close", async () => {
    let release: () => void = () => {};
    let started: () => void = () => {};
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const clone = service({
      clone: (request) =>
        new Promise<void>((_, reject) => {
          started();
          release = () => reject(request.signal?.reason ?? new Error("released"));
          request.signal?.addEventListener("abort", release, { once: true });
        }),
    });
    const first = clone.handle({ action: "clone" }, yes);
    await running;
    expect((await clone.read()).state).toBe("cloning");
    expect((await clone.handle({ action: "clone" }, yes)).state).toBe("cloning");
    await clone.close();
    const final = await first;
    expect(final.state).toBe("failed");
    expect(final.message).toBe("Clone was cancelled.");
    expect(final.detail).toBeNull();
    expect(await readdir(root)).toEqual([]);
  });
});
