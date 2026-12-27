import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HeldMail, type HeldPost } from "./held-mail.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-held-mail-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

const post = (key: string): HeldPost => ({ route: "worker.updates", key, text: key });
const keys = (held: HeldMail) => held.waiting("relay").map((entry) => entry.key);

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

it("keeps an unreadable file aside instead of replacing it", async () => {
  const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  const path = join(root, "held-mail.json");
  await writeFile(path, "not json", { mode: 0o600 });
  const held = new HeldMail(path);
  held.hold("relay", post("worker.a:1"));
  await held.saved();
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining("could not be read and were kept at"),
    expect.anything(),
  );
  expect((await readdir(root)).filter((name) => name.includes(".unreadable-"))).toHaveLength(1);
  const again = new HeldMail(path);
  await again.load();
  expect(keys(again)).toEqual(["worker.a:1"]);
});
