import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { WorkflowTemplateFields } from "../bridge/index.js";
import { lockPrivateState } from "../platform/index.js";
import { WorkflowTemplateStore } from "./workflow-templates.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const fields: WorkflowTemplateFields = {
  name: "Fix {{ticket}}",
  description: "Repair one ticket",
  parameters: [{ key: "ticket", label: "Ticket", type: "text", required: true }],
  tasks: [{ name: "Repair {{ticket}}", instructions: "Fix it", verify: "Check it", checks: [] }],
};

async function fixture() {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "c60-templates-")));
  cleanups.push(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, "workflows");
  cleanups.push(await lockPrivateState(root));
  const file = join(root, "templates.json");
  const open = async () => {
    const store = new WorkflowTemplateStore(file);
    await store.load();
    return store;
  };
  return { file, open, store: await open() };
}

it("creates, revises and reloads templates with revision checks", async () => {
  const f = await fixture();
  expect(f.store.list()).toEqual([]);
  const created = await f.store.save(undefined, 0, fields);
  expect(created).toMatchObject({ name: "Fix {{ticket}}", revision: 1 });
  await expect(f.store.save(undefined, 3, fields)).rejects.toThrow("revision 0");
  await expect(f.store.save(created.id, 7, fields)).rejects.toThrow("This template changed");
  const revised = await f.store.save(created.id, 1, { ...fields, description: "Changed" });
  expect(revised).toMatchObject({ id: created.id, revision: 2, description: "Changed" });
  expect(revised.createdAt).toBe(created.createdAt);
  expect((await f.open()).list()).toEqual([revised]);
});

it("deletes only the named revision and refuses unknown templates", async () => {
  const f = await fixture();
  const created = await f.store.save(undefined, 0, fields);
  expect(() => f.store.named(created.id, 4)).toThrow("This template changed");
  expect(f.store.named(created.id, 1).name).toBe("Fix {{ticket}}");
  await f.store.remove(created.id, 1);
  expect(f.store.list()).toEqual([]);
  await expect(f.store.remove(created.id, 1)).rejects.toThrow("Unknown workflow template");
});

it("remembers the last repository as a label and keeps its identity private", async () => {
  const f = await fixture();
  const created = await f.store.save(undefined, 0, fields);
  const repository = { path: "/work/repo", identity: "1:2", gitIdentity: "3:4" };
  await f.store.remember(created.id, repository);
  await f.store.remember(created.id, repository);
  await f.store.remember("00000000-0000-4000-8000-000000000000", repository);
  expect(f.store.repository(created.id)).toEqual(repository);
  const [listed] = (await f.open()).list();
  expect(listed).toMatchObject({ lastRepositoryLabel: "/work/repo", revision: 1 });
  expect(listed).not.toHaveProperty("lastRepository");
});

it("marks provenance modified unless the stored revision reproduces the tasks", async () => {
  const f = await fixture();
  const created = await f.store.save(undefined, 0, fields);
  const tasks = [{ name: "Repair A-1", instructions: "Fix it", verify: "Check it", checks: [] }];
  const use = {
    templateId: created.id,
    templateName: "claimed",
    templateRevision: 1,
    values: { ticket: "A-1" },
    modified: false,
  };
  expect(f.store.verify(use, tasks)).toEqual({ ...use, templateName: "Fix {{ticket}}" });
  expect(f.store.verify({ ...use, values: { ticket: "B" } }, tasks).modified).toBe(true);
  expect(f.store.verify({ ...use, templateRevision: 2 }, tasks).modified).toBe(true);
  await f.store.remove(created.id, 1);
  expect(f.store.verify(use, tasks)).toEqual({ ...use, modified: true });
});

it("refuses a damaged file instead of replacing it", async () => {
  const f = await fixture();
  await f.store.save(undefined, 0, fields);
  const saved = await readFile(f.file, "utf8");
  await writeFile(f.file, saved.replace('"format":1', '"format":9'));
  await expect(f.open()).rejects.toThrow();
});
