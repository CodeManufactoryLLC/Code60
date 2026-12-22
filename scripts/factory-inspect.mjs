// Contributor diagnostic. Read saved records directly, without starting Code60 or a provider.
import { createReadStream, readFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { z } from "zod";
import { code60Paths } from "../src/platform/code60-paths.ts";
import { diagnosticText } from "../src/platform/diagnostics.ts";

const { workflows, desktopPreferences } = code60Paths(process.env);
const usage = "npm run -s factory:inspect -- [run ID or name] [--after N | --event N]";
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const fields = (source, keys) => Object.fromEntries(keys.map((key) => [key, source[key]]));

function summary(record) {
  return {
    id: record.id,
    name: record.name,
    project: basename(record.repository),
    specId: record.origin.specId,
    specRevision: record.origin.specRevision,
    status: record.snapshot?.status ?? record.state,
    updatedAt: record.updatedAt ?? record.createdAt,
  };
}

// A capability may have been removed or rebuilt since the selected run.
function factoryState(record, warnings) {
  let db;
  try {
    const { database } = readJson(desktopPreferences);
    if (!database || !isAbsolute(database)) throw new Error();
    db = new DatabaseSync(database, { readOnly: true });
    const { specId, taskId } = record.origin;
    const row = db
      .prepare(`SELECT t.status, i.updated_at AS updatedAt, i.build
      FROM code60_factory_items i JOIN code60_project_tasks t
        ON t.id = i.task_id AND t.project_path = i.project_path AND t.spec_id = i.spec_id
      WHERE i.project_path = ? AND i.spec_id = ? AND i.task_id = ?`)
      .get(record.repository, specId, taskId);
    const build = JSON.parse(row?.build ?? "null");
    const current =
      build?.workflowId === record.id
        ? {
            status: row.status,
            updatedAt: row.updatedAt,
            ...fields(build, [
              "stage",
              "stoppedAt",
              "heldFor",
              "note",
              "findings",
              "builtRevision",
              "commit",
              "pull",
              "pullState",
              "mergeCommit",
              "mergedAt",
              "sent",
            ]),
          }
        : null;
    const deliveries = db
      .prepare(`SELECT merge_commit AS mergeCommit, pull, merged_at AS mergedAt, checks
      FROM code60_deliveries WHERE project_path = ? AND spec_id = ? AND workflow_id = ?
      ORDER BY merged_at`)
      .all(record.repository, specId, record.id);
    return { current, deliveries };
  } catch {
    warnings.push("Factory database unavailable or unreadable. Showing saved run records only.");
    return null;
  } finally {
    db?.close();
  }
}

// Print milestones by default. Expand only the selected event, never the whole event payload.
function milestone({ seq, at, kind, detail }, expand) {
  const item = {
    seq,
    at,
    kind,
    ...fields(detail, [
      "task",
      "role",
      "session",
      "worker",
      "verifier",
      "restored",
      "revision",
      "decision",
      "proposedDecision",
      "stage",
      "commit",
      "next",
      "retriesUsed",
    ]),
    findingCount: Array.isArray(detail.findings) ? detail.findings.length : undefined,
    ownerDecision: detail.ownerDecision?.decision,
  };
  if (expand) {
    if (kind === "submitted") item.summary = detail.summary;
    if (kind === "verdict" || kind === "verification_skipped") {
      Object.assign(
        item,
        fields(detail, [
          "reason",
          "verifierReason",
          "findings",
          "currentFindings",
          "ownerDecision",
          "checks",
          "ran",
        ]),
      );
    }
    if (kind === "repair_requested" || kind === "attempt_ended") item.reason = detail.reason;
    if (kind === "needs_input") item.question = detail.text;
    if (kind === "delivery") item.note = detail.note;
  }
  return item;
}

async function history(snapshot, options, warnings) {
  const { runId } = snapshot;
  if (!z.uuid().safeParse(runId).success) throw new Error("Invalid saved run ID.");
  const path = join(workflows, "engine", "runs", runId, "events.jsonl");
  const events = [];
  let cursor = 0;
  let lastActivityAt;
  let skipped = 0;
  try {
    const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
    for await (const line of lines) {
      try {
        const e = JSON.parse(line);
        if (
          e.runId !== runId ||
          !Number.isSafeInteger(e.seq) ||
          e.seq <= cursor ||
          typeof e.kind !== "string" ||
          !e.detail
        ) {
          skipped++;
          continue;
        }
        cursor = e.seq;
        lastActivityAt = e.at;
        if (e.kind === "tool" || e.seq <= options.after) continue;
        if (options.event === undefined || e.seq === options.event)
          events.push(milestone(e, options.event !== undefined));
      } catch {
        skipped++;
      }
    }
  } catch {
    warnings.push("Event history unavailable or incomplete.");
  }
  if (skipped) warnings.push(`Skipped ${skipped} unreadable or out-of-order event(s).`);
  if (snapshot.eventCursor !== cursor)
    warnings.push("Saved state and event history have different cursors.");
  if (options.event !== undefined && !events.length)
    warnings.push("No such milestone in the available history.");
  return { cursor, lastActivityAt, events };
}

async function inspect() {
  const { values, positionals } = parseArgs({
    options: { after: { type: "string" }, event: { type: "string" }, help: { type: "boolean" } },
    allowPositionals: true,
  });
  if (values.help) return { usage };
  const [query] = positionals;
  const after = Number(values.after ?? 0);
  const event = values.event === undefined ? undefined : Number(values.event);
  if (
    positionals.length > 1 ||
    (!query && Object.keys(values).length) ||
    !Number.isSafeInteger(after) ||
    after < 0 ||
    (event !== undefined &&
      (values.after !== undefined || !Number.isSafeInteger(event) || event < 1))
  )
    throw new Error(usage);
  const records = readJson(join(workflows, "registry.json")).entries.filter(
    (r) => r.origin?.kind === "factory",
  );
  const exact = records.find((r) => r.id === query);
  const matches = exact
    ? [exact]
    : records.filter((r) => !query || r.name.toLowerCase().includes(query.toLowerCase()));
  if (!matches.length && query) throw new Error("No matching Factory run.");
  if (!query || matches.length !== 1)
    return { runs: matches.map(summary).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) };
  const [record] = matches;
  const { snapshot } = record;
  const warnings = [];
  return {
    ...summary(record),
    configuredModelSettings: record.modelSettings,
    ...fields(snapshot ?? {}, ["provider", "phase", "task", "tasks", "budget", "eventCursor"]),
    decisions: snapshot?.decisions?.map((d) => fields(d, ["kind", "taskIndex", "text"])),
    factory: factoryState(record, warnings),
    ...(snapshot ? await history(snapshot, { after, event }, warnings) : {}),
    warnings,
  };
}

try {
  const report = await inspect();
  console.log(
    JSON.stringify(
      report,
      (_, value) => (typeof value === "string" ? diagnosticText(value, 65_536) : value),
      2,
    ),
  );
} catch (error) {
  console.error(
    error instanceof SyntaxError ? "Unreadable Factory registry." : diagnosticText(error.message),
  );
  process.exitCode = 1;
}
