import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFakeHost, type FakeHostOptions } from "../platform/index.js";
import { commonApps, OpenWithService } from "./open-with.js";
import { treeRoot } from "./tree-item.js";

const app = (id: string, name = id) => ({ id, name });
const zed = app("/Zed.app", "Zed");
const edit = app("/TextEdit.app", "TextEdit");
const finder = app("/Finder.app", "Finder");

let root: string;
let outside: string;
beforeEach(async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "code60-open-with-")));
  root = join(base, "project");
  outside = join(base, "outside");
  await mkdir(join(root, "notes"), { recursive: true });
  await mkdir(outside);
  await writeFile(join(root, "a.txt"), "a");
  await writeFile(join(root, "notes", "b.md"), "b");
  await writeFile(join(outside, "secret.txt"), "s");
});
afterEach(async () => {
  await rm(join(root, ".."), { recursive: true, force: true });
});

function service(options: FakeHostOptions = {}) {
  const host = createFakeHost({ os: "darwin", ...options });
  return { host, open: new OpenWithService(() => host) };
}

describe("commonApps", () => {
  it("lists only the apps every item shares, in the first item's order", () => {
    expect(
      commonApps([
        { apps: [edit, zed, finder], defaultApp: edit.id },
        { apps: [finder, zed], defaultApp: zed.id },
      ]),
    ).toEqual({ apps: [zed, finder], defaultApp: null });
  });

  it("puts a default all items share first", () => {
    expect(
      commonApps([
        { apps: [edit, zed], defaultApp: zed.id },
        { apps: [zed, edit], defaultApp: zed.id },
      ]),
    ).toEqual({ apps: [zed, edit], defaultApp: zed.id });
    expect(commonApps([])).toEqual({ apps: [], defaultApp: null });
    // A default no item lists is never offered.
    expect(commonApps([{ apps: [edit], defaultApp: zed.id }])).toEqual({
      apps: [edit],
      defaultApp: null,
    });
  });
});

describe("OpenWithService", () => {
  it("lists the apps for items inside the root", async () => {
    const a = join(root, "a.txt");
    const b = join(root, "notes", "b.md");
    const { open } = service({
      apps: {
        [a]: { apps: [edit, zed], defaultApp: edit.id },
        [b]: { apps: [zed, edit], defaultApp: edit.id },
      },
    });
    expect(await open.apps(root, ["a.txt", "notes/b.md"])).toEqual({
      apps: [edit, zed],
      defaultApp: edit.id,
      other: true,
    });
    expect((await open.apps(root, ["a.txt", "notes"])).other).toBe(true);
    await expect(open.apps(root, ["gone.txt"])).rejects.toThrow("“gone.txt” was moved or deleted.");
  });

  it("never reaches outside the root, through a link or a parent", async () => {
    await symlink(outside, join(root, "escape"));
    await symlink(join(outside, "secret.txt"), join(root, "secret.txt"));
    const { host, open } = service();
    await expect(open.apps(root, ["escape/secret.txt"])).rejects.toThrow("Symbolic links");
    await expect(open.open(root, ["secret.txt"], { kind: "default" })).rejects.toThrow(
      "Symbolic links",
    );
    await expect(open.open(root, ["../outside/secret.txt"], { kind: "default" })).rejects.toThrow();
    await expect(open.open(root, ["/etc/passwd"], { kind: "default" })).rejects.toThrow();
    expect(host.opened).toEqual([]);
  });

  it("refuses a root that is a link", async () => {
    const link = join(root, "..", "linked");
    await symlink(root, link);
    await expect(treeRoot(link)).rejects.toThrow("symbolic link");
    expect(await treeRoot(root)).toBe(root);
  });

  it("opens each item in its default app and reports each failure once", async () => {
    const a = join(root, "a.txt");
    const { host, open } = service({ openFailures: { [join(root, "notes")]: "no app" } });
    expect(await open.open(root, ["gone", "a.txt", "notes"], { kind: "default" })).toEqual({
      cancelled: false,
      app: null,
      runnable: [],
      failures: [
        { path: "gone", reason: "missing" },
        { path: "notes", reason: "failed" },
      ],
    });
    expect(host.opened).toEqual([{ path: a, app: null }]);
  });

  it("checks each item again just before it opens, so one replaced by a link is refused", async () => {
    const a = join(root, "a.txt");
    const host = createFakeHost({ os: "darwin" });
    const open = new OpenWithService(() => ({
      ...host,
      // Opening the first item swaps the second for a link out of the root, then removes a third.
      openPath: async (path) => {
        await host.openPath(path);
        if (path !== a) return;
        await rm(join(root, "notes", "b.md"));
        await symlink(join(outside, "secret.txt"), join(root, "notes", "b.md"));
      },
    }));
    await expect(open.open(root, ["a.txt", "notes/b.md"], { kind: "default" })).rejects.toThrow(
      "Symbolic links",
    );
    expect(host.opened).toEqual([{ path: a, app: null }]);
    const again = new OpenWithService(() => ({
      ...host,
      openPath: async (path) => {
        await host.openPath(path);
        await rm(join(root, "notes"), { recursive: true });
      },
    }));
    expect(await again.open(root, ["a.txt", "notes"], { kind: "default" })).toMatchObject({
      failures: [{ path: "notes", reason: "missing" }],
    });
  });

  it("opens nothing that runs as a program until the person confirms", async () => {
    await writeFile(join(root, "run.sh"), "echo hi");
    await writeFile(join(root, "build"), "#!/bin/sh");
    await chmod(join(root, "build"), 0o755);
    await mkdir(join(root, "Tool.app"));
    const tool = join(root, "Tool.app");
    const { host, open } = service({
      apps: {
        [join(root, "run.sh")]: { apps: [zed], defaultApp: zed.id },
        [tool]: { apps: [{ id: tool, name: "Tool" }], defaultApp: tool },
      },
    });
    const paths = ["a.txt", "run.sh", "build", "notes"];
    expect(await open.open(root, paths, { kind: "default" })).toEqual({
      cancelled: false,
      app: null,
      failures: [],
      runnable: ["run.sh", "build"],
    });
    expect(host.opened).toEqual([]);
    expect(await open.open(root, paths, { kind: "default" }, true)).toMatchObject({
      failures: [],
      runnable: [],
    });
    expect(host.opened.map((entry) => entry.path)).toEqual(paths.map((path) => join(root, path)));
    // A plain file opens without a question; so does a script in an app the person chose.
    host.opened.length = 0;
    expect((await open.open(root, ["a.txt"], { kind: "default" })).runnable).toEqual([]);
    expect((await open.open(root, ["run.sh"], { kind: "app", id: zed.id })).runnable).toEqual([]);
    expect(host.opened).toEqual([
      { path: join(root, "a.txt"), app: null },
      { path: join(root, "run.sh"), app: zed.id },
    ]);
    // Opening an app in itself runs it.
    expect((await open.open(root, ["Tool.app"], { kind: "app", id: `${tool}/` })).runnable).toEqual(
      ["Tool.app"],
    );
  });

  it("opens in an offered app, never one the system did not offer", async () => {
    const a = join(root, "a.txt");
    const b = join(root, "notes", "b.md");
    const { host, open } = service({
      apps: {
        [a]: { apps: [edit, zed], defaultApp: edit.id },
        [b]: { apps: [zed], defaultApp: zed.id },
      },
      openFailures: { [b]: "Zed crashed" },
    });
    expect(await open.open(root, ["a.txt", "notes/b.md"], { kind: "app", id: zed.id })).toEqual({
      cancelled: false,
      app: "Zed",
      runnable: [],
      failures: [{ path: "notes/b.md", reason: "failed" }],
    });
    expect(host.opened).toEqual([{ path: a, app: zed.id }]);
    await expect(
      open.open(root, ["a.txt", "notes/b.md"], { kind: "app", id: edit.id }),
    ).rejects.toThrow("can no longer open");
    await expect(open.open(root, ["a.txt"], { kind: "app", id: "/bin/sh" })).rejects.toThrow(
      "can no longer open",
    );
    expect(await open.open(root, ["gone"], { kind: "app", id: zed.id })).toEqual({
      cancelled: false,
      app: null,
      runnable: [],
      failures: [{ path: "gone", reason: "missing" }],
    });
  });

  it("opens every item in the app the person picked, or nothing when they cancel", async () => {
    const a = join(root, "a.txt");
    const picked = service({ otherApp: { kind: "app", app: zed } });
    expect(await picked.open.open(root, ["a.txt", "notes"], { kind: "other" })).toEqual({
      cancelled: false,
      app: "Zed",
      runnable: [],
      failures: [],
    });
    expect(picked.host.opened).toEqual([
      { path: a, app: zed.id },
      { path: join(root, "notes"), app: zed.id },
    ]);
    const cancelled = service();
    expect(await cancelled.open.open(root, ["a.txt"], { kind: "other" })).toEqual({
      cancelled: true,
      app: null,
      failures: [],
      runnable: [],
    });
    expect(cancelled.host.opened).toEqual([]);
  });

  it("asks before an app picked in Other… runs from inside the tree, and never asks twice", async () => {
    const tool = join(root, "Tool.app");
    await mkdir(tool);
    let clock = 0;
    const host = createFakeHost({
      os: "darwin",
      otherApp: { kind: "app", app: { id: tool, name: "Tool" } },
    });
    const openWith = host.openWith;
    if (!openWith) throw new Error("expected Open with");
    let chooser = 0;
    const open = new OpenWithService(
      () => ({
        ...host,
        openWith: {
          ...openWith,
          other: (path) => {
            chooser++;
            return openWith.other(path);
          },
        },
      }),
      () => clock,
    );
    const ask = async (paths: string[]) => {
      const answer = await open.open(root, paths, { kind: "other" });
      expect(answer).toMatchObject({ app: null, failures: [], runnable: ["Tool.app"] });
      return { kind: "other" as const, pick: answer.pick as string };
    };
    // The item itself: nothing opens until Run, and Run does not show the chooser again.
    const itself = await ask(["Tool.app"]);
    expect(host.opened).toEqual([]);
    expect(await open.open(root, ["Tool.app"], itself, true)).toMatchObject({
      app: "Tool",
      runnable: [],
    });
    expect(host.opened).toEqual([{ path: tool, app: tool }]);
    expect(chooser).toBe(1);
    await expect(open.open(root, ["Tool.app"], itself, true)).rejects.toThrow("no longer waiting");
    // Any app inside the root, picked to open other items: only the same items, confirmed, in time.
    const others = await ask(["a.txt", "notes"]);
    await expect(open.open(root, ["a.txt"], others, true)).rejects.toThrow("no longer waiting");
    await expect(
      open.open(root, ["a.txt", "notes"], await ask(["a.txt", "notes"])),
    ).rejects.toThrow("no longer waiting");
    const late = await ask(["a.txt", "notes"]);
    clock += 11 * 60_000;
    await expect(open.open(root, ["a.txt", "notes"], late, true)).rejects.toThrow(
      "no longer waiting",
    );
    await open.open(root, ["a.txt", "notes"], await ask(["a.txt", "notes"]), true);
    expect(host.opened.slice(1)).toEqual([
      { path: join(root, "a.txt"), app: tool },
      { path: join(root, "notes"), app: tool },
    ]);
  });

  it("opens in an app picked outside the tree without a question", async () => {
    const app = join(outside, "Editor.app");
    await mkdir(app);
    const { host, open } = service({ otherApp: { kind: "app", app: { id: app, name: "Editor" } } });
    expect(await open.open(root, ["a.txt"], { kind: "other" })).toEqual({
      cancelled: false,
      app: "Editor",
      failures: [],
      runnable: [],
    });
    expect(host.opened).toEqual([{ path: join(root, "a.txt"), app }]);
  });

  it("asks again for each item where the system's dialog opens it (Windows)", async () => {
    const host = createFakeHost({ os: "win32" });
    const asked: string[] = [];
    const openWith = host.openWith;
    if (!openWith) throw new Error("expected Open with");
    const open = new OpenWithService(() => ({
      ...host,
      openWith: {
        ...openWith,
        other: async (path) => {
          asked.push(path);
          if (asked.length === 2) throw new Error("failed");
          return { kind: "opened" };
        },
      },
    }));
    expect(await open.open(root, ["a.txt", "notes/b.md", "notes"], { kind: "other" })).toEqual({
      cancelled: false,
      app: null,
      runnable: [],
      failures: [{ path: "notes/b.md", reason: "failed" }],
    });
    expect(asked).toHaveLength(3);
    const failing = new OpenWithService(() => ({
      ...host,
      openWith: { ...openWith, other: () => Promise.reject(new Error("no")) },
    }));
    expect(await failing.open(root, ["a.txt"], { kind: "other" })).toEqual({
      cancelled: false,
      app: null,
      runnable: [],
      failures: [{ path: "a.txt", reason: "failed" }],
    });
  });

  it("offers Other… on Windows only when no item is a folder", async () => {
    const host = createFakeHost({ os: "win32" });
    const open = new OpenWithService(() => host);
    expect((await open.apps(root, ["a.txt"])).other).toBe(true);
    expect((await open.apps(root, ["a.txt", "notes"])).other).toBe(false);
  });

  it("offers only Open on Linux", async () => {
    const host = createFakeHost({ os: "linux" });
    const open = new OpenWithService(() => host);
    await expect(open.apps(root, ["a.txt"])).rejects.toThrow("not available");
    await expect(open.open(root, ["a.txt"], { kind: "other" })).rejects.toThrow("not available");
    expect(await open.open(root, ["a.txt"], { kind: "default" })).toMatchObject({ failures: [] });
    expect(host.opened).toEqual([{ path: join(root, "a.txt"), app: null }]);
  });
});
