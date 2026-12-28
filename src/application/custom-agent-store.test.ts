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
  const newer = JSON.stringify({ ...JSON.parse(await readFile(path, "utf8")), format: 7 });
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

const CAMPAIGN = "6f0c2a8e-1b3d-4c5e-9f7a-8b6c5d4e3f21";
const HANDLE = { name: "humble-fox", animal: "fox", color: "blue" } as const;

it("writes format 6 once a campaign has a side chat, and reads formats 1 to 5 unchanged", async () => {
  let store = await open();
  const path = join(store.root, "agents.json");
  const format = async () => JSON.parse(await readFile(path, "utf8")).format;
  const assistant = await store.save({
    name: "Tracker",
    instructions: "Track",
    campaign: CAMPAIGN,
  });
  expect(await format()).toBe(3);
  const side = await store.createSide(CAMPAIGN, HANDLE);
  expect(await format()).toBe(6);
  // It has an agent handle and never an assistant handle, and its name is that handle's
  // until it has a title.
  expect(side).toEqual({
    id: side.id,
    revision: 1,
    name: "humble-fox",
    archived: false,
    campaign: CAMPAIGN,
    kind: "side",
    agentHandle: HANDLE,
  });
  // No definition file holds instructions for it.
  expect(await readdir(join(store.root, "definitions"))).toHaveLength(1);
  await store.close();
  store = await open();
  expect(store.list()).toContainEqual(side);
  expect(store.list().find(({ id }) => id === assistant.id)?.handle).toEqual(assistant.handle);
  // Read whole, it carries no special instructions.
  expect(await store.get(side.id)).toEqual({ ...side, instructions: "" });
  // Once the last side chat goes, the catalog is one an earlier Code60 reads again.
  expect(await store.remove(side.id, true)).toEqual([]);
  expect(await format()).toBe(3);
});

it("titles a side chat by the chat title rules: a person's title is never replaced", async () => {
  const store = await open();
  const side = await store.createSide(CAMPAIGN, HANDLE);
  expect(await store.setTitle(side.id, "Fix the flaky test", "agent")).toBe(true);
  expect(store.list()[0]).toMatchObject({
    name: "Fix the flaky test",
    titleSource: "agent",
    // A title Code60 or the agent sets leaves the revision, so the person's next action fits.
    revision: 1,
  });
  expect(await store.setTitle(side.id, "Flaky test", "person", 1)).toBe(true);
  expect(store.list()[0]).toMatchObject({ name: "Flaky test", titleSource: "person", revision: 2 });
  expect(await store.setTitle(side.id, "Another", "agent")).toBe(false);
  expect(await store.setTitle(side.id, "Another", "fallback")).toBe(false);
  expect(store.list()[0]).toMatchObject({ name: "Flaky test", titleSource: "person" });
  await expect(store.setTitle(side.id, "Stale", "person", 1)).rejects.toThrow("changed");
  await expect(store.setTitle(side.id, "two\nlines", "person", 2)).rejects.toThrow();
  const assistant = await store.save({ name: "Tracker", instructions: "Track" });
  await expect(store.setTitle(assistant.id, "Renamed", "person", 1)).rejects.toThrow(
    "Only a side chat is renamed this way.",
  );
});

it("refuses instructions, a pause and a second kind of handle for a side chat", async () => {
  const store = await open();
  const side = await store.createSide(CAMPAIGN, HANDLE);
  await expect(
    store.save({ name: "Promoted", instructions: "Look after releases" }, side.id, 1),
  ).rejects.toThrow("A side chat has no special instructions.");
  await expect(store.setPaused(side.id, 1, { schedules: [] })).rejects.toThrow(
    "A side chat cannot be paused.",
  );
  await store.close();
  // Opening it again gives it no assistant handle.
  const again = await open();
  expect(again.list()[0]).toEqual(side);
  await again.archive(side.id, 1, true);
  expect(again.list()[0]).toMatchObject({ archived: true, kind: "side", agentHandle: HANDLE });
});

it("says why when the catalog is full, for an assistant and for a side chat", async () => {
  const store = await open();
  for (let i = 0; i < 63; i++) await store.save({ name: `Agent ${i}`, instructions: "x" });
  await store.createSide(CAMPAIGN, HANDLE);
  const full = "Code60 holds 64 assistants and side chats, archived ones included.";
  await expect(store.createSide(CAMPAIGN, HANDLE)).rejects.toThrow(full);
  await expect(store.save({ name: "extra", instructions: "x" })).rejects.toThrow(full);
});
