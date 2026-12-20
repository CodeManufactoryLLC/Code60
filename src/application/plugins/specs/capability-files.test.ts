import { randomUUID } from "node:crypto";
import { link, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type CapabilityFileAction,
  type CapabilityFilesResult,
  outcomeTasks,
  type SpecToolResult,
} from "../../../bridge/index.js";
import type { FactoryBuilds } from "../factory/builds.js";
import { factoryStore } from "../factory/store.js";
import {
  HostPlugins,
  migratePlugins,
  PLUGIN_MIGRATIONS,
  readProjectText,
  sqliteStore,
} from "../index.js";
import { projectTaskStore } from "../tasks/store.js";
import { folderFor } from "./documents.js";
import { specStore } from "./store.js";

describe("project capability files", () => {
  const identity = { projectId: randomUUID(), databaseEpoch: 1 };
  let base: string;
  function open() {
    const { DatabaseSync } = process.getBuiltinModule(
      "node:sqlite",
    ) as typeof import("node:sqlite");
    const db = new DatabaseSync(join(base, "code60.db"));
    db.exec("CREATE TABLE IF NOT EXISTS code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const store = sqliteStore(db, join(base, "Capabilities"));
    migratePlugins(store, PLUGIN_MIGRATIONS);
    const project = join(base, "checkout");
    const plugins = new HostPlugins({
      project: () => project,
      knownProjects: () => [{ id: identity.projectId, path: project }],
      assertDatabase: () => undefined,
      write: (_epoch, operation) => operation(),
      storage: () => store,
      confirm: async () => true,
      now: () => new Date().toISOString(),
      changed: () => {},
      readProjectText,
    });
    const create = async (title: string, scope = project) =>
      (
        (await plugins.specTool(
          "code60_create_spec",
          { title, intent: "Send a receipt." },
          { project: scope, epoch: 1 },
        )) as SpecToolResult
      ).spec;
    const files = async (op: CapabilityFileAction, signal?: AbortSignal) =>
      (await plugins.specTool("code60_capability_files", op, {
        project,
        epoch: 1,
        signal,
        author: "Worker",
      })) as CapabilityFilesResult;
    const approve = (id: string, revision: number) =>
      plugins.invoke("specs", "approve", { ...identity, id, revision });
    const get = (id: string) => plugins.invoke("specs", "get", { ...identity, id });
    return { db, store, project, create, files, approve, get, plugins };
  }
  let ctx: ReturnType<typeof open>;
  beforeEach(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "capabilities-")));
    ctx = open();
  });
  afterEach(async () => {
    ctx.db.close();
    await rm(base, { recursive: true, force: true });
  });
  it("holds a build across restart and binds consent to the exact Markdown still on disk", async () => {
    const { project, store } = ctx;
    const { id } = await ctx.create("Receipts");
    const path = join(folderFor(store, project, id), "requirements.md");
    await writeFile(path, "Email every receipt.");
    const approved = await ctx.approve(id, (await ctx.get(id)).revision);
    const factory = factoryStore(store);
    const now = new Date().toISOString();
    const { settings, revision } = factory.state(project);
    factory.save(project, { enabled: true, settings }, revision, now);
    const tasks = projectTaskStore(store);
    const task = tasks.projectTaskOfSpec(project, id);
    if (!task) throw new Error("No task");
    tasks.placeProjectTask(
      project,
      { id: task.id, revision: task.revision, status: "factory-building", index: 0 },
      now,
    );
    const workflowId = randomUUID();
    factory.saveItem(
      project,
      {
        specId: id,
        taskId: task.id,
        workflowId,
        building: true,
        builtRevision: approved.revision,
        approvedRevision: approved.revision,
      },
      now,
    );
    const decisions: string[] = [];
    const builds: Partial<FactoryBuilds> = {
      state: async () => "waiting",
      amend: async ({ choice }) => {
        decisions.push(choice);
      },
    };
    ctx.plugins.attachFactoryBuilds(builds as FactoryBuilds);
    const propose = async () => {
      const draft = await ctx.get(id);
      await ctx.plugins.proposeAmendment(project, 1, id, draft.revision);
      const pending = factoryStore(ctx.store).itemOfSpec(project, id)?.amendment;
      if (!pending) throw new Error("No proposal");
      return {
        ...identity,
        id,
        proposal: pending.id,
        revision: draft.revision,
        choice: "approved" as const,
      };
    };
    await writeFile(path, "Email paid receipts.");
    const first = await propose();
    ctx.db.close();
    ctx = open();
    ctx.plugins.attachFactoryBuilds(builds as FactoryBuilds);
    expect(
      (await ctx.plugins.invoke("specs", "task", { ...identity, id })).lastApproved?.requirements,
    ).toBe("Email every receipt.");
    const text = "## Paid receipts\r\nInclude tax.\r\n";
    await writeFile(path, text);
    await expect(ctx.plugins.invoke("specs", "decideAmendment", first)).rejects.toThrow(/changed/);
    const fresh = await propose();
    await expect(ctx.plugins.invoke("specs", "decideAmendment", first)).rejects.toThrow(
      /no longer pending/,
    );
    await ctx.plugins.invoke("specs", "decideAmendment", fresh);
    const actual = specStore(ctx.store).approved(project, id, fresh.revision + 1);
    expect(actual?.requirementsMarkdown).toBe(text);
    expect(decisions).toEqual(["pending", "pending", "approved"]);
    expect(factoryStore(ctx.store).itemOfSpec(project, id)).toMatchObject({
      workflowId,
      builtRevision: fresh.revision + 1,
    });
  });

  it("compares reviewed Markdown, captures it without a plan and dispatches the same outcome after restart", async () => {
    const { id } = await ctx.create("Receipts");
    const folder = folderFor(ctx.store, ctx.project, id);
    const path = join(folder, "requirements.md");
    expect(await readFile(join(folder, "intent.md"), "utf8")).toBe("Send a receipt.");
    await writeFile(path, "First draft");
    const draft = await ctx.get(id);
    const text = "## After payment\r\n\r\n- Include tax\r\n- Email the customer.\r\n";
    await writeFile(path, text);
    await expect(ctx.approve(id, draft.revision)).rejects.toThrow("changed");
    const reviewed = await ctx.get(id);
    expect(reviewed.requirementsMarkdown).toBe(text);
    const metadata = JSON.parse(
      String(ctx.store.get("SELECT content FROM code60_specs WHERE id=?", id)?.content),
    );
    for (const key of ["intent", "requirements", "requirementsMarkdown", "design", "plan"])
      expect(metadata).not.toHaveProperty(key);
    expect((await ctx.get(id)).requirementsMarkdown).toBe(text);
    const approval = await ctx.approve(id, reviewed.revision);
    expect(approval.steps.plan.status).toBe("empty");
    expect(approval.steps.requirements.approvedBy).toEqual({ kind: "person" });
    const task = await ctx.plugins.invoke("specs", "task", { ...identity, id });
    const queue = (approvedRevision: number) =>
      ctx.plugins.invoke("factory", "queue", {
        ...identity,
        taskId: task.id,
        revision: task.revision,
        approvedRevision,
      });
    await expect(queue(approval.revision - 1)).rejects.toThrow("approved target changed");
    await queue(approval.revision);
    await writeFile(path, "New draft");
    ctx.db.close();
    ctx = open();
    expect((await ctx.get(id)).steps.requirements.status).toBe("draft");
    expect((await ctx.plugins.invoke("specs", "task", { ...identity, id })).status).toBe(
      "factory-queued",
    );
    expect(factoryStore(ctx.store).itemOfSpec(ctx.project, id)?.approvedRevision).toBe(
      approval.revision,
    );
    const snapshot = specStore(ctx.store).approved(ctx.project, id, approval.revision);
    expect(snapshot?.requirementsMarkdown).toBe(text);
    expect((await ctx.plugins.invoke("specs", "task", { ...identity, id })).lastApproved).toEqual({
      intent: "Send a receipt.",
      requirements: text,
    });
    expect(snapshot && outcomeTasks(snapshot)).toEqual([
      expect.objectContaining({ verify: "Send a receipt.\n" + text }),
    ]);
    expect(await readFile(path, "utf8")).toBe("New draft");
  });
  it("reopens all four Markdown documents without rewriting user formatting during approval", async () => {
    const { id } = await ctx.create("Receipts");
    const folder = folderFor(ctx.store, ctx.project, id);
    const docs = {
      intent: "Email invoices.\n",
      requirements: "## REQ-1 — Send email\n\nSection: Billing\n\nSend once.\n",
      design: "A notification service.\n",
      plan: "- [ ] Try two email providers.\n",
    };
    for (const [name, body] of Object.entries(docs))
      await writeFile(join(folder, name + ".md"), body);
    const read = await ctx.get(id);
    expect(read.requirements[0]).toMatchObject({
      id: "REQ-1",
      section: "Billing",
      text: "Send once.",
    });
    await ctx.approve(id, read.revision);
    ctx.db.close();
    ctx = open();
    const reopened = await ctx.get(id);
    expect(reopened).toMatchObject({
      intent: docs.intent,
      requirementsMarkdown: docs.requirements,
      designMarkdown: docs.design,
      planMarkdown: docs.plan,
    });
    expect(reopened.steps.requirements.status).toBe("approved");
    for (const [name, body] of Object.entries(docs))
      expect(await readFile(join(folder, name + ".md"), "utf8")).toBe(body);
    await writeFile(join(folder, "plan.md"), "Try a third provider.");
    expect((await ctx.get(id)).steps.requirements.status).toBe("approved");
  });

  it("discovers sibling notes across the project and rejects stale and cancelled edits", async () => {
    await ctx.create("Receipts");
    const { id: specId } = await ctx.create("Invoices");
    const foreign = await ctx.create("Hidden", join(base, "other"));
    const path = "notes/research.md";
    await ctx.files({ action: "folder", specId, path: "notes" });
    const file = { path, specId };
    const write = {
      action: "write",
      ...file,
      expected: null,
      text: "Keep the tax reference",
    } as const;
    const { file: created } = await ctx.files(write);
    expect((await ctx.files({ action: "search", query: "TAX REFERENCE" })).entries).toMatchObject([
      file,
    ]);
    await expect(ctx.files({ ...write, specId: foreign.id, path: "other.md" })).rejects.toThrow(
      "unavailable",
    );
    await expect(ctx.files({ action: "list", specId: foreign.id, path: "" })).rejects.toThrow();
    if (!created) throw new Error("Missing saved file");
    const edit = { ...write, expected: created.digest, text: "Update" };
    await expect(ctx.files(edit, AbortSignal.abort())).rejects.toThrow();
    await writeFile(join(folderFor(ctx.store, ctx.project, specId), path), "From Finder");
    await expect(ctx.files(edit)).rejects.toThrow("changed on disk");
    const read = await ctx.files({ ...file, action: "read" });
    expect(read.file?.text).toBe("From Finder");
    if (!read.file) throw new Error("Missing file");
    await ctx.files({ ...edit, expected: read.file.digest });
    expect(
      (await ctx.files({ ...file, action: "history" })).history?.map((entry) => entry.text),
    ).toEqual(["Update", "From Finder", write.text]);
  });
  it.each(["factory-attention", "done"] as const)(
    "reading an unchanged file never moves a %s card to Draft",
    async (status) => {
      const { id } = await ctx.create("Receipt");
      const tasks = projectTaskStore(ctx.store);
      const item = tasks.projectTaskOfSpec(ctx.project, id);
      if (!item) throw new Error("Missing task");
      tasks.placeProjectTask(
        ctx.project,
        { id: item.id, revision: item.revision, status, index: 0 },
        new Date().toISOString(),
      );
      await ctx.get(id);
      expect(tasks.projectTaskOfSpec(ctx.project, id)?.status).toBe(status);
    },
  );
  it("lets an active build edit sibling files and revokes the grant on reassignment", async () => {
    const { id: specId } = await ctx.create("Billing");
    const { id: sibling } = await ctx.create("Invoicing");
    const { project, store, plugins } = ctx;
    const tasks = projectTaskStore(store);
    const task = tasks.projectTaskOfSpec(project, specId);
    if (!task) throw new Error("No task");
    const factory = factoryStore(store);
    const now = new Date().toISOString();
    const { revision, settings } = factory.state(project);
    factory.save(project, { enabled: true, settings }, revision, now);
    tasks.placeProjectTask(
      project,
      { id: task.id, revision: task.revision, status: "factory-building", index: 0 },
      now,
    );
    const build = { specId, workflowId: randomUUID() };
    const item = { ...build, taskId: task.id, building: true };
    factory.saveItem(project, item, now);
    const write = (path: string) =>
      plugins.specTool(
        "code60_capability_files",
        { action: "write", specId: sibling, path, text: "Tax is included.", expected: null },
        { project, epoch: 1, build },
      );
    await expect(write("research.md")).resolves.toMatchObject({
      file: { text: "Tax is included." },
    });
    factory.saveItem(project, { ...item, workflowId: randomUUID() }, now);
    await expect(write("stale.md")).rejects.toThrow("no longer has file access");
    expect(
      (await ctx.files({ action: "list", specId: sibling, path: "" })).entries.map((f) => f.path),
    ).not.toContain("stale.md");
  });
  it("rejects absolute paths, traversal, linked files and stale destinations", async () => {
    const { id: specId } = await ctx.create("Payments");
    const folder = folderFor(ctx.store, ctx.project, specId);
    const external = join(base, "external.md");
    await writeFile(external, "Outside");
    await link(external, join(folder, "hard"));
    await symlink(external, join(folder, "soft"));
    for (const path of ["/intent.md", "../external.md", "a//b", "hard", "soft", "C:\\file"]) {
      await expect(ctx.files({ action: "read", specId, path })).rejects.toThrow();
    }
    const read = await ctx.files({ action: "read", specId, path: "intent.md" });
    if (!read.file) throw new Error("Missing intent");
    await ctx.files({
      action: "write",
      specId,
      path: "taken.md",
      expected: null,
      text: "Existing",
    });
    await expect(
      ctx.files({
        action: "move",
        specId,
        path: "intent.md",
        expected: read.file.digest,
        destination: specId,
        to: "taken.md",
      }),
    ).rejects.toThrow();
    expect(await readFile(join(folder, "taken.md"), "utf8")).toBe("Existing");
    expect(await readFile(external, "utf8")).toBe("Outside");
  });
});
