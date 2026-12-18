import { useEffect, useRef, useState } from "react";
import type { WorkflowRecord, WorkflowRequest, WorkflowSpec } from "../../../bridge/index.js";
import { isWorkflowInProgress } from "../../kit.js";
import type { TrajectoryStage } from "../spec-trajectory.js";
import { type LineGroup, lineWaitsForInput } from "./factory-line.js";

/** How the line reads the workflows building its specs. */
export interface LineRuns {
  /** Every workflow, as Mission Control's Workflows list reads them. */
  list(): Promise<readonly WorkflowRecord[]>;
  /** The spec a workflow builds; null when it builds none. */
  specOf(workflowId: string): Promise<WorkflowSpec>;
  /** Answers a question a build's workflow waits on; absent, the line offers no answers. */
  answer?(request: Extract<WorkflowRequest, { action: "answer" }>): Promise<void>;
}

/** The stage whose specs show their workflow's progress: a Factory build or a run by hand. */
const RUN_STAGES: ReadonlySet<TrajectoryStage> = new Set(["factory-building"]);

/** How often the line reads the workflows again while a spec is building or running. */
const LINE_RUNS_REFRESH_MS = 5_000;

const createdMs = (record: WorkflowRecord) => Date.parse(record.createdAt) || 0;

/**
 * Each spec's latest workflow, by spec ID. A Factory build names its spec; any other workflow is
 * matched through `specs`, the specs already looked up by workflow ID.
 */
export function runsBySpec(
  records: readonly WorkflowRecord[],
  specs: ReadonlyMap<string, WorkflowSpec>,
): Map<string, WorkflowRecord> {
  const runs = new Map<string, WorkflowRecord>();
  for (const record of records) {
    const specId =
      record.origin?.kind === "factory" ? record.origin.specId : specs.get(record.id)?.specId;
    if (!specId) continue;
    const known = runs.get(specId);
    if (!known || createdMs(record) > createdMs(known)) runs.set(specId, record);
  }
  return runs;
}

/**
 * The line's groups with each building or running spec's workflow attached to its row. Within a
 * stage, the specs whose workflow waits for a person come first, so a stack never hides one.
 */
export function withRuns(
  groups: readonly LineGroup[],
  runs: ReadonlyMap<string, WorkflowRecord>,
): LineGroup[] {
  return groups.map((group) => {
    if (!RUN_STAGES.has(group.stage)) return group;
    const rows = group.rows.map((row) => {
      const run = runs.get(row.specId);
      return run ? { ...row, run } : row;
    });
    // A spec that needs attention or waits for a person comes first.
    const first = (row: (typeof rows)[number]) => !!row.stalled || lineWaitsForInput(row);
    const waiting = rows.filter(first);
    return {
      ...group,
      rows: waiting.length ? [...waiting, ...rows.filter((row) => !first(row))] : rows,
    };
  });
}

/** Whether any spec on the line is building or running, so its progress is worth reading. */
export const lineHasRuns = (groups: readonly LineGroup[] | undefined): boolean =>
  groups?.some((group) => RUN_STAGES.has(group.stage) && group.rows.length > 0) ?? false;

/**
 * The workflows of the line's building and running specs, read now and every
 * `LINE_RUNS_REFRESH_MS` while `wanted`, for the database `epoch`. A run started by hand names no
 * spec, so each one still in progress is looked up once. A failed read keeps the last progress.
 */
export function useLineRuns(
  runs: LineRuns | undefined,
  wanted: boolean,
  epoch: number | undefined,
): ReadonlyMap<string, WorkflowRecord> {
  const [found, setFound] = useState<ReadonlyMap<string, WorkflowRecord>>(new Map());
  const specs = useRef(new Map<string, WorkflowSpec>());
  // The app makes `runs` anew on each render; the reads follow the latest without restarting.
  const latest = useRef(runs);
  latest.current = runs;
  const available = runs !== undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: epoch starts the reads over for a new database.
  useEffect(() => {
    specs.current = new Map();
    if (!available || !wanted) return;
    let live = true;
    const read = async () => {
      const source = latest.current;
      if (!source) return;
      try {
        const records = await source.list();
        const unknown = records.filter(
          (record) =>
            !record.origin && isWorkflowInProgress(record) && !specs.current.has(record.id),
        );
        await Promise.all(
          unknown.map((record) =>
            source.specOf(record.id).then(
              (spec) => specs.current.set(record.id, spec),
              () => undefined,
            ),
          ),
        );
        if (live) setFound(runsBySpec(records, specs.current));
      } catch {
        // The next read tries again.
      }
    };
    void read();
    const timer = setInterval(() => void read(), LINE_RUNS_REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [available, wanted, epoch]);
  return found;
}
