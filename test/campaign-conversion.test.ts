import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { deliveryStore } from "../src/application/plugins/campaigns/delivery-store.js";
import { CAMPAIGNS_MIGRATIONS, campaignStore } from "../src/application/plugins/campaigns/store.js";
import { wakeStore } from "../src/application/plugins/campaigns/wake-store.js";
import { sqliteStore } from "../src/application/plugins/store.js";
import { openProjectDatabase } from "../src/application/projects.js";

const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
const id = randomUUID();
const at = "2026-12-22T10:00:00.000Z";
const TASK = '{"format":1,"id":"workstream-home","title":"Workstream home","status":"open"}';
let home: string;
let path: string;
let folder: string;

/** A database and folder as the last build with workstreams left them. */
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "code60-convert-")));
  path = join(home, "code60.sqlite");
  openProjectDatabase(path, true).close();
  const db = new (sqlite().DatabaseSync)(path);
  for (const { name } of db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%campaign%'")
    .all())
    db.exec(`DROP TABLE ${String(name)}`);
  for (const script of CAMPAIGNS_MIGRATIONS.scripts.slice(1, 4))
    db.exec(String(script).replaceAll("campaign", "workstream"));
  db.exec(
    "UPDATE code60_meta SET key = 'plugin:workstreams:schema', value = '3' " +
      "WHERE key = 'plugin:campaigns:schema';" +
      "INSERT INTO code60_workstreams (id, project_path, title, folder, created_at, updated_at) " +
      `VALUES ('${id}', '/shop', 'Refunds', 'Refunds 1', '${at}', '${at}');` +
      "INSERT INTO code60_workstream_questions (id, workstream_id, question, path, body, asked_at) " +
      `VALUES ('q', '${id}', 'Agree on this workstream?', 'workstream.md', 'old text', '${at}');` +
      "INSERT INTO code60_workstream_files (workstream_id, path, version) " +
      `VALUES ('${id}', 'workstream.md', 'v1'), ('${id}', 'notes/workstream.md', 'v2');` +
      "INSERT INTO code60_workstream_pulls (workstream_id, repository, number, branch, base, title, " +
      "head, state, opened_outside, merged_outside, task_id, created_at, updated_at) VALUES " +
      `('${id}', 'acme/shop', 4, 'b', 'main', 'T', 'h', 'open', 0, 0, 'workstream-home', '${at}', '${at}')`,
  );
  db.close();
  folder = join(home, ".code60_workspace", "Workstreams", "shop 1", "Refunds 1");
  for (const part of ["prompts", "tasks/workstream-home"])
    await mkdir(join(folder, part), { recursive: true, mode: 0o700 });
  await writeFile(join(folder, "workstream.md"), "# This workstream\nPass workstreamTask.\n");
  await writeFile(join(folder, "prompts", "WORK-OWNER-RULES.md"), "Workstream: read workstream.md");
  await writeFile(join(folder, "prompts", "binary.md"), Buffer.from([0, 1, 2]));
  await writeFile(join(folder, "tasks", "workstream-home", "task.json"), TASK);
});
afterEach(() => rm(home, { recursive: true, force: true }));

const names = (table: string) => {
  const db = new (sqlite().DatabaseSync)(path, { readOnly: true });
  try {
    return db
      .prepare("SELECT name FROM sqlite_master WHERE name LIKE ? AND name NOT LIKE 'sqlite_%'")
      .all(`%${table}%`)
      .map((row) => String(row.name));
  } finally {
    db.close();
  }
};

it("turns a workstream into a campaign once, and keeps what people wrote", async () => {
  openProjectDatabase(path, false).close();
  // Opening again finds nothing left to do.
  openProjectDatabase(path, false).close();
  expect(names("workstream")).toEqual([]);
  expect(names("campaign")).toContain("code60_campaign_questions_owner");
  const db = new (sqlite().DatabaseSync)(path);
  const store = sqliteStore(db);
  expect(campaignStore(store).get(id)).toMatchObject({ title: "Refunds", folder: "Refunds 1" });
  expect(store.get("SELECT question, path, body FROM code60_campaign_questions")).toEqual({
    question: "Agree on this workstream?",
    path: "campaign.md",
    body: "old text",
  });
  expect([...wakeStore(store, id).known()]).toEqual([
    ["campaign.md", "v1"],
    ["notes/workstream.md", "v2"],
  ]);
  expect(deliveryStore(store, id).pulls()).toMatchObject([
    { number: 4, taskId: "workstream-home" },
  ]);
  db.close();

  const now = folder.replace("Workstreams", "Campaigns");
  expect(existsSync(folder)).toBe(false);
  expect((await readdir(now)).sort()).toEqual(["campaign.md", "prompts", "tasks"]);
  expect(await readFile(join(now, "campaign.md"), "utf8")).toBe(
    "# This workstream\nPass campaignTask.\n",
  );
  expect(await readFile(join(now, "prompts", "WORK-OWNER-RULES.md"), "utf8")).toBe(
    "Campaign: read campaign.md",
  );
  expect(await readFile(join(now, "tasks", "workstream-home", "task.json"), "utf8")).toBe(TASK);
});

it("restores the tables and the files when a step fails", async () => {
  const db = new (sqlite().DatabaseSync)(path);
  db.exec(
    "CREATE TRIGGER stop BEFORE INSERT ON code60_meta WHEN NEW.key = 'plugin:campaigns:schema' " +
      "BEGIN SELECT RAISE(ABORT, 'stopped'); END",
  );
  db.close();
  expect(() => openProjectDatabase(path, false)).toThrow("stopped");
  expect(names("campaign")).toEqual([]);
  expect(names("workstream")).toContain("code60_workstreams");
  expect(await readdir(join(home, ".code60_workspace"))).not.toContain("Campaigns");

  expect(await readFile(join(folder, "workstream.md"), "utf8")).toContain("workstreamTask");
  expect(await readFile(join(folder, "prompts", "WORK-OWNER-RULES.md"), "utf8")).toBe(
    "Workstream: read workstream.md",
  );
});

it("changes nothing when both folders exist", async () => {
  await mkdir(join(home, ".code60_workspace", "Campaigns"), { mode: 0o700 });
  expect(() => openProjectDatabase(path, false)).toThrow("Move one of them away");
  expect(names("campaign")).toEqual([]);
  expect(existsSync(join(folder, "workstream.md"))).toBe(true);
});
