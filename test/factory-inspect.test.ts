import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished, test } from "vitest";
import { code60Paths } from "../src/platform/code60-paths.js";
import { createHermeticEnvironment } from "./support/hermetic-env.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

async function fixture() {
  const { env, cleanup } = await createHermeticEnvironment();
  onTestFinished(cleanup);
  const { workflows, desktopPreferences, state } = code60Paths(env);
  const id = randomUUID();
  const runId = randomUUID();
  const origin = { kind: "factory", specId: randomUUID(), taskId: randomUUID(), specRevision: 2 };
  const record = {
    id,
    name: "Archive",
    repository: join(state, "example"),
    origin,
    createdAt: "2026-01-01",
    snapshot: { runId, status: "paused", budget: { remainingMs: 0 }, eventCursor: 4 },
  };
  const dir = join(workflows, "engine", "runs", runId);
  mkdirSync(dir, { recursive: true });
  const registry = join(workflows, "registry.json");
  writeFileSync(
    registry,
    JSON.stringify({ entries: [record, { ...record, origin: { kind: "chat" } }] }),
  );
  const events = join(dir, "events.jsonl");
  const database = join(state, "factory.sqlite");
  writeFileSync(desktopPreferences, JSON.stringify({ database }));
  const db = new DatabaseSync(database);
  try {
    db.exec(`CREATE TABLE code60_factory_items(project_path, task_id, spec_id, updated_at, build);
      CREATE TABLE code60_project_tasks(project_path, id, spec_id, status);
      CREATE TABLE code60_deliveries(project_path, spec_id, workflow_id, merge_commit, pull, merged_at, checks);`);
    const keys = [record.repository, origin.taskId, origin.specId];
    db.prepare("INSERT INTO code60_factory_items VALUES(?,?,?,'today',?)").run(
      ...keys,
      JSON.stringify({ workflowId: id, note: "paused", detail: "private failure" }),
    );
    db.prepare("INSERT INTO code60_project_tasks VALUES(?,?,?,'factory-building')").run(...keys);
  } finally {
    db.close();
  }
  const event = (seq: number, kind: string, detail: object) =>
    JSON.stringify({ seq, runId, kind, at: "today", detail });
  const inspect = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, ["--import", "tsx", "scripts/factory-inspect.mjs", ...args], {
        env,
        encoding: "utf8",
        stdio: "pipe",
      }),
    );
  return { inspect, record, state, events, event, registry, database };
}

test("reads milestones and the selected verdict without changing state or disclosing private details", async () => {
  const { inspect, record, state, events, event, database, registry } = await fixture();
  const secret = syntheticSecret("private", "sample");
  writeFileSync(
    events,
    [
      event(1, "submitted", {
        session: "worker",
        revision: "candidate",
        summary: "implementation",
      }),
      event(2, "tool", { detail: "private tool input" }),
      event(3, "verdict", {
        revision: "candidate",
        worker: "worker",
        verifier: "reviewer",
        decision: "reject",
        findings: [{ issue: "race", reason: `password=${secret}` }],
        checks: [{ passed: true }],
        ran: [{ exitCode: 1 }],
        ownerDecision: { decision: "repair" },
        private: "private payload",
      }),
      event(4, "turn_started", { role: "worker", session: "worker" }),
    ].join("\n"),
  );
  const files = () => [
    readdirSync(state, { recursive: true }),
    ...[database, registry, events].map((p) => readFileSync(p)),
  ];
  const before = files();
  expect(inspect().runs.map((r: { id: string }) => r.id)).toEqual([record.id]);
  const report = inspect("arch");
  expect(report).toMatchObject({
    status: "paused",
    budget: { remainingMs: 0 },
    factory: { current: { status: "factory-building", note: "paused" }, deliveries: [] },
    cursor: 4,
    warnings: [],
  });
  expect(report.events).toMatchObject([
    { seq: 1, revision: "candidate" },
    { seq: 3, findingCount: 1, ownerDecision: "repair" },
    { seq: 4, session: "worker" },
  ]);
  const evidence = inspect(record.id, "--event", "3");
  expect(evidence.events).toMatchObject([
    {
      revision: "candidate",
      worker: "worker",
      verifier: "reviewer",
      decision: "reject",
      findings: [{ issue: "race", reason: "password=[REDACTED]" }],
      checks: [{ passed: true }],
      ran: [{ exitCode: 1 }],
    },
  ]);
  expect(JSON.stringify([report, evidence])).not.toContain("private");
  expect(files()).toEqual(before);
});

test("keeps a historical delivery separate from the current build and disambiguates names", async () => {
  const { inspect, record, events, event, registry, database } = await fixture();
  const old = {
    ...record,
    id: randomUUID(),
    snapshot: { ...record.snapshot, status: "cancelled" },
  };
  writeFileSync(registry, JSON.stringify({ entries: [old, record] }));
  writeFileSync(events, event(4, "cancelled", {}));
  const db = new DatabaseSync(database);
  try {
    db.prepare("INSERT INTO code60_deliveries VALUES(?,?,?,'merged',12,'today','passed')").run(
      old.repository,
      old.origin.specId,
      old.id,
    );
  } finally {
    db.close();
  }
  expect(inspect("Archive").runs).toHaveLength(2);
  expect(inspect(old.id)).toMatchObject({
    status: "cancelled",
    factory: { current: null, deliveries: [{ mergeCommit: "merged", pull: 12 }] },
  });
});

test("keeps readable evidence when the DB is missing or a live event is incomplete", async () => {
  const { inspect, record, events, event, database } = await fixture();
  rmSync(database);
  writeFileSync(
    events,
    [event(1, "submitted", {}), event(2, "verdict", {}), '{"seq":3'].join("\n"),
  );
  const result = inspect(record.id, "--after", "1");
  expect(result.events).toMatchObject([{ seq: 2, kind: "verdict" }]);
  expect(result.cursor).toBe(2);
  expect(result.warnings).toEqual([
    expect.stringContaining("database"),
    expect.stringContaining("Skipped 1"),
    expect.stringContaining("cursors"),
  ]);
  expect(existsSync(database)).toBe(false);
  rmSync(events);
  expect(inspect(record.id).warnings).toContain("Event history unavailable or incomplete.");
  expect(existsSync(events)).toBe(false);
});
