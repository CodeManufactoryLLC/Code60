import { chmod, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flushPrivateWrites } from "../../platform/index.js";
import { HeldMail, type HeldPost } from "./held-mail.js";

// The platform's replace, so one test can make moving a bad file aside fail.
const replace = vi.hoisted(() => ({ refuseAside: false }));
vi.mock("../../platform/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../platform/index.js")>();
  return {
    ...actual,
    atomicReplace: vi.fn(async (from: string, to: string) => {
      if (replace.refuseAside && to.includes(".unreadable-")) throw new Error("EACCES");
      return actual.atomicReplace(from, to);
    }),
  };
});

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "code60-held-mail-"));
  replace.refuseAside = false;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

const post = (key: string): HeldPost => ({ route: "worker.updates", key, text: key });
const keys = (held: HeldMail) => held.waiting("relay").map((entry) => entry.key);
const file = (held: readonly { key: string }[]) =>
  `${JSON.stringify({ version: 1, held: held.map((entry) => ({ to: "relay", ...post(entry.key) })) })}\n`;

it("reads what an earlier process held ahead of what was held since, and keeps it all", async () => {
  const path = join(root, "held-mail.json");
  const earlier = new HeldMail(path);
  for (let index = 0; index < 300; index += 1) earlier.hold("relay", post(`worker.a:${index}`));
  await earlier.saved();
  const next = new HeldMail(path);
  next.hold("relay", post("worker.b:new"));
  await next.load();
  expect(keys(next)).toHaveLength(301);
  expect(keys(next)[0]).toBe("worker.a:0");
  expect(keys(next).at(-1)).toBe("worker.b:new");
  // A post that is refused stops the flush; the rest keeps its order.
  next.flush("relay", (entry) => entry.key !== "worker.a:2");
  expect(keys(next).slice(0, 2)).toEqual(["worker.a:2", "worker.a:3"]);
  next.drop("relay", (entry) => entry.key.startsWith("worker.a"));
  expect(keys(next)).toEqual(["worker.b:new"]);
  await next.saved();
  const third = new HeldMail(path);
  await third.load();
  expect(keys(third)).toEqual(["worker.b:new"]);
});

it("reports something held and posts nothing until the file was read (#1159)", async () => {
  const path = join(root, "held-mail.json");
  await writeFile(path, file([{ key: "worker.a:old" }]), { mode: 0o600 });
  const held = new HeldMail(path);
  const loading = held.load();
  // Not read yet: a new result must wait behind what the file may hold.
  expect(held.has("relay", "worker.")).toBe(true);
  const taken: string[] = [];
  held.flush("relay", (entry) => taken.push(entry.key) > 0);
  expect(taken).toEqual([]);
  // A withdrawal made meanwhile applies to what the file held too.
  held.drop("relay", (entry) => entry.key === "worker.a:old");
  await loading;
  expect(held.has("relay", "worker.")).toBe(false);
  expect(keys(held)).toEqual([]);
  await held.saved();
});

it("moves a file that does not parse aside instead of replacing it", async () => {
  const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  const path = join(root, "held-mail.json");
  await writeFile(path, "not json", { mode: 0o600 });
  const held = new HeldMail(path);
  held.hold("relay", post("worker.a:1"));
  await held.saved();
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("were moved to"), expect.anything());
  const aside = (await readdir(root)).filter((name) => name.includes(".unreadable-"));
  expect(aside).toHaveLength(1);
  expect(await readFile(join(root, aside[0] ?? ""), "utf8")).toBe("not json");
  const again = new HeldMail(path);
  await again.load();
  expect(keys(again)).toEqual(["worker.a:1"]);
});

it("leaves a file it could not read where it is, and never replaces it (#1159)", async () => {
  const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  const path = join(root, "held-mail.json");
  const saved = file([{ key: "worker.a:old" }]);
  await writeFile(path, saved, { mode: 0o600 });
  // Readable to others: the private read refuses it, which says nothing about its content.
  await chmod(path, 0o644);
  const held = new HeldMail(path);
  held.hold("relay", post("worker.a:new"));
  await held.saved();
  expect(warn).toHaveBeenCalledWith(
    expect.stringMatching(/were left there.*last only until Code60 stops/),
    expect.anything(),
  );
  expect(await readFile(path, "utf8")).toBe(saved);
  expect((await readdir(root)).filter((name) => name.includes(".unreadable-"))).toEqual([]);
  expect(keys(held)).toEqual(["worker.a:new"]);
});

it("says so truthfully when a bad file cannot be moved aside, and leaves it (#1159)", async () => {
  const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  replace.refuseAside = true;
  const path = join(root, "held-mail.json");
  await writeFile(path, "not json", { mode: 0o600 });
  const held = new HeldMail(path);
  held.hold("relay", post("worker.a:1"));
  await held.saved();
  expect(warn).toHaveBeenCalledWith(
    expect.stringMatching(/could not be moved aside.*last only until Code60 stops/),
    expect.anything(),
  );
  expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("moved to"), expect.anything());
  expect(await readFile(path, "utf8")).toBe("not json");
});

it("leaves the held-mail file for the turn flush, which flushes it once (#1162)", async () => {
  const path = join(root, "held-mail.json");
  await flushPrivateWrites();
  const held = new HeldMail(path);
  held.hold("relay", post("first"));
  await held.saved();
  held.hold("relay", post("second"));
  await held.saved();
  const flushed = await flushPrivateWrites();
  expect(flushed.files).toEqual([path]);
  expect(flushed.directories).toContain(root);
  expect(flushed.failures).toEqual([]);
  expect(await flushPrivateWrites()).toEqual({ files: [], directories: [], failures: [] });
});
