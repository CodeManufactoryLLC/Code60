import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { CustomAgentStore } from "./custom-agent-store.js";

/** A tool that ships with Windows, by its full path so the search path cannot replace it. */
const windowsTool = (name: string) =>
  `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\${name}.exe`;

/** Lets other accounts read a file: by mode on POSIX, by an access-list entry on Windows. */
async function shareFile(path: string) {
  if (process.platform !== "win32") return chmod(path, 0o644);
  execFileSync(windowsTool("icacls"), [path, "/grant", "*S-1-1-0:R"], {
    stdio: "ignore",
    windowsHide: true,
  });
}

// The 64-definition case performs durable private writes, with native owner/ACL
// verification and atomic replacement for every definition and catalog update.

let root: string;
let stores: CustomAgentStore[];
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-custom-store-"));
  stores = [];
});
afterEach(async () => {
  await Promise.allSettled(stores.map((s) => s.close()));
  await rm(root, { recursive: true, force: true });
});
async function open() {
  // The writer lock verifies the store's parent too. On Windows, mkdtemp roots under an
  // elevated token are owned by Administrators, so use a fresh private child as that parent.
  const store = await CustomAgentStore.open(join(root, "state", "agents"));
  stores.push(store);
  return store;
}
it("shares one lock release across concurrent and repeated closes", async () => {
  const store = await open();
  const closing = store.close();
  expect(store.close()).toBe(closing);
  await closing;
  expect(store.close()).toBe(closing);
  await expect(open()).resolves.toBeInstanceOf(CustomAgentStore);
});
it("persists revision-checked definitions without instruction bodies in summaries", async () => {
  let store = await open();
  const a = await store.save({ name: "Reviewer", instructions: "Inspect changes" });
  expect(a.handle).toBeDefined();
  expect(store.list()).toEqual([
    { id: a.id, revision: 1, name: a.name, archived: false, handle: a.handle },
  ]);
  await expect(store.save({ name: "stale", instructions: "x" }, a.id, 2)).rejects.toThrow(
    "changed",
  );
  await store.archive(a.id, 1, true);
  await store.close();
  store = await open();
  expect(await store.get(a.id)).toMatchObject({
    instructions: "Inspect changes",
    archived: true,
    revision: 2,
  });
  await store.archive(a.id, 2, false);
  expect(await store.get(a.id)).toMatchObject({ archived: false, revision: 3 });
  await expect(store.archive("missing", 1, true)).rejects.toThrow("unavailable");
});
it("caps the catalog at 64 definitions without losing prior agents", async () => {
  const store = await open();
  for (let i = 0; i < 64; i++) await store.save({ name: `Agent ${i}`, instructions: "x" });
  const bytes = await readFile(join(store.root, "agents.json"));
  await expect(store.save({ name: "extra", instructions: "x" })).rejects.toThrow();
  expect(await readFile(join(store.root, "agents.json"))).toEqual(bytes);
});
it("preserves corrupt catalogs and blocks simultaneous writers", async () => {
  const store = await open();
  await expect(open()).rejects.toThrow("already open");
  const path = join(store.root, "agents.json");
  await store.close();
  await writeFile(path, "{bad");
  await expect(open()).rejects.toThrow();
  expect(await readFile(path, "utf8")).toBe("{bad");
});
it("refuses to recreate missing metadata beside preserved evidence", async () => {
  const store = await open();
  await store.close();
  await unlink(join(store.root, "agents.json"));
  await writeFile(join(store.root, "preserved"), "evidence");
  await expect(open()).rejects.toThrow("missing");
});
it("rejects unsafe permissions and outside edits without overwriting them", async () => {
  const store = await open();
  const path = join(store.root, "agents.json");
  await writeFile(path, '{"outside":true}');
  await expect(store.save({ name: "A", instructions: "x" })).rejects.toThrow("changed");
  expect(await readFile(path, "utf8")).toBe('{"outside":true}');
  await shareFile(path);
  await expect(store.save({ name: "A", instructions: "x" })).rejects.toThrow("permissions");
});

it("reads instruction bodies lazily and preserves a damaged definition without blocking siblings", async () => {
  let store = await open();
  const a = await store.save({ name: "A", instructions: "\u0001".repeat(31_999) + "x" });
  const b = await store.save({ name: "B", instructions: "Only B" });
  const catalog = JSON.parse(await readFile(join(store.root, "agents.json"), "utf8"));
  expect(JSON.stringify(catalog)).not.toContain("instructions");
  expect((await store.get(a.id)).instructions).toHaveLength(32_000);
  const entry = catalog.agents.find((value: { id: string }) => value.id === a.id);
  const definition = join(store.root, "definitions", `${entry.definition}.json`);
  await store.close();
  await writeFile(definition, "{bad");
  store = await open();
  expect(store.list()).toHaveLength(2);
  await expect(store.get(a.id)).rejects.toThrow();
  expect((await store.get(b.id)).instructions).toBe("Only B");
  expect(await readFile(definition, "utf8")).toBe("{bad");
});

it("keeps format 1 until an assistant has a campaign, then writes format 3", async () => {
  let store = await open();
  const path = join(store.root, "agents.json");
  const format = async () => JSON.parse(await readFile(path, "utf8")).format;
  const plain = await store.save({ name: "Reviewer", instructions: "Review" });
  expect(await format()).toBe(1);
  await store.close();
  // A catalog an earlier Code60 wrote opens unchanged.
  store = await open();
  expect(await store.get(plain.id)).toEqual(plain);
  const campaign = "6f0c2a8e-1b3d-4c5e-9f7a-8b6c5d4e3f21";
  const own = await store.save({ name: "Tracker", instructions: "Track", campaign });
  expect(await format()).toBe(3);
  const edited = await store.save({ name: "Bugs", instructions: "Track" }, own.id, 1);
  expect(edited).toMatchObject({ name: "Bugs", campaign, handle: own.handle });
  await store.close();
  store = await open();
  expect(store.list()).toContainEqual({
    ...{ id: own.id, revision: 2, name: "Bugs", archived: false, handle: own.handle },
    campaign,
  });
  await store.close();
  const newer = JSON.stringify({ ...JSON.parse(await readFile(path, "utf8")), format: 6 });
  await writeFile(path, newer);
  await expect(open()).rejects.toThrow(/newer/i);
  expect(await readFile(path, "utf8")).toBe(newer);
});

it("writes format 5 once one is paused or has its own model, and keeps both across edits", async () => {
  let store = await open();
  const path = join(store.root, "agents.json");
  const format = async () => JSON.parse(await readFile(path, "utf8")).format;
  const plain = await store.save({ name: "Reviewer", instructions: "Review" });
  expect(await format()).toBe(1);
  const modelled = await store.save({ name: "Writer", instructions: "Write", model: "opus" });
  expect(modelled.model).toBe("opus");
  expect(await format()).toBe(5);
  const paused = await store.setPaused(plain.id, 1, { schedules: ["sched-0123abcd"] });
  expect(paused).toMatchObject({ revision: 2, paused: { schedules: ["sched-0123abcd"] } });
  // An edit keeps the pause; a model left out of the form is the default again.
  const edited = await store.save({ name: "Reviewer 2", instructions: "Review" }, plain.id, 2);
  expect(edited).toMatchObject({ revision: 3, paused: { schedules: ["sched-0123abcd"] } });
  expect((await store.save({ name: "Writer", instructions: "Write" }, modelled.id, 1)).model).toBe(
    undefined,
  );
  await expect(store.setPaused(plain.id, 2, undefined)).rejects.toThrow(/changed/);
  const resumed = await store.setPaused(plain.id, 3, undefined);
  expect(resumed.paused).toBeUndefined();
  await store.close();
  store = await open();
  expect(store.list().map(({ name, paused }) => [name, paused])).toEqual([
    ["Reviewer 2", undefined],
    ["Writer", undefined],
  ]);
  // Nothing needs format 5 now, so it went back to the lowest format that holds them.
  expect(await format()).toBe(1);
  await store.setPaused(modelled.id, 2, { schedules: [] });
  expect(await format()).toBe(5);
  // The person may delete one that is not archived.
  expect(await store.remove(plain.id, true)).toEqual([]);
  expect(store.list().map(({ name }) => name)).toEqual(["Writer"]);
});

it("loads every assistant when some belong to an unreleased workstream", async () => {
  let store = await open();
  const path = join(store.root, "agents.json");
  const plain = await store.save({ name: "Reviewer", instructions: "Review" });
  const campaign = "6f0c2a8e-1b3d-4c5e-9f7a-8b6c5d4e3f21";
  const own = await store.save({ name: "Tracker", instructions: "Track", campaign });
  await store.close();
  const saved = (await readFile(path, "utf8"))
    .replace('"campaign"', '"workstream"')
    .replace(/"format":\s*3/, '"format":2');
  expect(saved).toContain('"workstream"');
  await writeFile(path, saved);
  store = await open();
  expect(await store.get(plain.id)).toEqual(plain);
  // It belongs to the campaign its workstream became, and never turns into a general assistant.
  expect(await store.get(own.id)).toEqual(own);
  await store.save({ name: "Reviewer", instructions: "Review more" }, plain.id, 1);
  expect(JSON.parse(await readFile(path, "utf8")).format).toBe(3);
});

it("keeps an archived assistant's archive time at format 4, and drops it on restore", async () => {
  let store = await open();
  const path = join(store.root, "agents.json");
  const format = async () => JSON.parse(await readFile(path, "utf8")).format;
  const agent = await store.save({ name: "Reviewer", instructions: "Review" });
  await store.archive(agent.id, 1, true, "2026-12-24T10:00:00.000Z");
  expect(await format()).toBe(4);
  await store.close();
  store = await open();
  expect(store.list()[0]).toMatchObject({ archived: true, archivedAt: "2026-12-24T10:00:00.000Z" });
  // An edit keeps it; a restore drops it and writes the lowest format again.
  await store.save({ name: "Reviewer", instructions: "Review more" }, agent.id, 2);
  expect(store.list()[0]?.archivedAt).toBe("2026-12-24T10:00:00.000Z");
  await store.archive(agent.id, 3, false);
  expect(store.list()[0]).not.toHaveProperty("archivedAt");
  expect(await format()).toBe(1);
});

it("deletes only an archived assistant, with its definition and conversation folder", async () => {
  const store = await open();
  const gone = await store.save({ name: "Gone", instructions: "x" });
  const kept = await store.save({ name: "Kept", instructions: "y" });
  await mkdir(join(store.root, gone.id), { recursive: true });
  await mkdir(join(store.root, kept.id), { recursive: true });
  await expect(store.remove(gone.id)).rejects.toThrow("Archive this assistant before deleting it.");
  await store.archive(gone.id, 1, true);
  expect(await store.remove(gone.id)).toEqual([]);
  expect(store.list().map((agent) => agent.name)).toEqual(["Kept"]);
  const names = await readdir(store.root);
  expect(names).not.toContain(gone.id);
  expect(names).toContain(kept.id);
  expect(await readdir(join(store.root, "definitions"))).toHaveLength(1);
  await expect(store.get(kept.id)).resolves.toMatchObject({ instructions: "y" });
});

it("lets a campaign's delete take its own assistant that is not archived, and no other", async () => {
  const store = await open();
  const campaign = "6f0c2a8e-1b3d-4c5e-9f7a-8b6c5d4e3f21";
  const own = await store.save({ name: "Own", instructions: "x", campaign });
  const free = await store.save({ name: "Free", instructions: "y" });
  await expect(store.remove(free.id, campaign)).rejects.toThrow("Archive this assistant");
  expect(await store.remove(own.id, campaign)).toEqual([]);
  expect(store.list().map((agent) => agent.name)).toEqual(["Free"]);
});
